import { useEffect, useMemo, useState } from 'react';
import { api } from '../utils/api';
import { SSO_LAUNCH_TIMEOUT_MS, SSO_RESPONSE_GRACE_MS } from '../constants/ssoTiming.js';

const RECENT_CHECK_MS = 5 * 60_000;
const methods = new Set(['java', 'net', 'marketing', 'commerce', 'managementAccounting',
    'crossBorderCommerce', 'enterpriseManagement']);

function active(rule, now) {
    return !(rule?.unlockTime && now < Date.parse(rule.unlockTime))
        && !(rule?.lockTime && now > Date.parse(rule.lockTime));
}

function bindingOf(card) {
    return JSON.stringify([card.url, card.ssoMethod, card.ssoConfigId, card.classType]);
}

function createQueue(token, publish, setLinks, setAccounts) {
    const jobs = new Map();
    const running = new Map();
    const valid = () => token && localStorage.getItem('authToken') === token;
    const key = (id, role, index) => [id, role, index || 1].join(':');

    function update() {
        const states = {};
        for (const job of jobs.values()) {
            const id = job.target.competitionId;
            if (states[id] === 'loading') continue;
            if (job.status === 'pending') states[id] = 'loading';
            else if (job.status === 'failed') states[id] = 'failed';
            else states[id] ??= 'ready';
        }
        publish({ token, states });
    }

    function pump() {
        if (!valid()) return;
        for (const job of jobs.values()) {
            if (running.size >= 2) break;
            if (job.status === 'pending' && !running.has(job.target.competitionId)) start(job);
        }
    }

    function start(job) {
        const { competitionId: id, loginRole, studentIndex } = job.target;
        running.set(id, job);
        job.promise = api.post('/sso/prepare', job.target, {
            signal: job.controller.signal, retry: 0,
            timeoutMs: SSO_LAUNCH_TIMEOUT_MS + SSO_RESPONSE_GRACE_MS
        }).then(data => {
            if (!data?.success) throw new Error('账号检查未完成');
            if (!valid() || job.controller.signal.aborted) return;
            job.status = 'ready';
            job.checkedAt = Date.now();
            if (studentIndex > 1) {
                setAccounts(previous => !previous[id] ? previous : { ...previous,
                    [id]: previous[id].map(account => Number(account.studentIndex) === studentIndex
                        ? { ...account, platformReady: 1 } : account) });
            } else {
                const field = loginRole === 'teacher' ? 'teacherReady' : 'studentReady';
                setLinks(previous => previous.map(card => card.id === id && !card[field]
                    ? { ...card, [field]: 1 } : card));
            }
        }).catch(() => { job.status = 'failed'; }).finally(() => {
            running.delete(id);
            if (valid()) {
                update();
                pump();
            }
        });
        return job.promise;
    }

    return {
        reconcile(links, opened, role, accounts, now) {
            const wanted = new Map();
            for (const card of links) {
                const id = card.id;
                if (Number(card.classRemoved) || !methods.has(card.ssoMethod)
                    || !active(card, now) || !active(card._overrideTime, now)) continue;
                const binding = bindingOf(card);
                const visited = opened.has(id) && Number(card.has_executed) === 1;
                const add = (loginRole, studentIndex = 1) => {
                    const k = key(id, loginRole, studentIndex);
                    // Keep the outcome of a first click without scheduling its other roles.
                    if (visited || jobs.get(k)?.binding === binding) {
                        wanted.set(k, { binding, target: { competitionId: id, loginRole, studentIndex } });
                    }
                };
                const student = role === 'student' || role === 'user';
                if (!student) add('teacher');
                add('student');
                if (!student) for (const account of accounts[id] || []) {
                    if (Number(account.studentIndex) > 1) add('student', Number(account.studentIndex));
                }
            }
            let changed = false;
            for (const [k, job] of jobs) {
                if (wanted.get(k)?.binding === job.binding) continue;
                job.controller.abort();
                jobs.delete(k);
                changed = true;
            }
            for (const [k, spec] of wanted) {
                if (jobs.has(k)) continue;
                jobs.set(k, { ...spec, status: 'pending', controller: new AbortController() });
                changed = true;
            }
            if (changed) update();
            pump();
        },
        async beforeLaunch(card, role, index) {
            if (!methods.has(card.ssoMethod)) return {};
            const id = card.id;
            const job = jobs.get(key(id, role, index));
            if (!job) return { recheckAccount: true };
            // Give the clicked card priority and join any in-flight check.
            if (job.status === 'pending') {
                while (!job.promise && running.has(id)) {
                    await running.get(id).promise;
                }
                if (!valid() || job.controller.signal.aborted) throw new Error('入口已更新，请重试');
                await (job.promise || start(job));
            }
            if (!valid() || job.controller.signal.aborted) throw new Error('入口已更新，请重试');
            if (job.status === 'failed') return { recheckAccount: true };
            // A Java student still needs a fresh login ticket on every click.
            // After five minutes, also refresh the remote account as before.
            return Date.now() - job.checkedAt < RECENT_CHECK_MS ? { prepared: true } : {};
        },
        record(card, role, index, success) {
            if (!methods.has(card.ssoMethod) || !valid()) return;
            const k = key(card.id, role, index);
            const job = jobs.get(k) || {
                binding: bindingOf(card), controller: new AbortController(),
                target: { competitionId: card.id, loginRole: role, studentIndex: index || 1 }
            };
            jobs.set(k, job);
            job.status = success ? 'ready' : 'failed';
            if (success && (!job.checkedAt || Date.now() - job.checkedAt >= RECENT_CHECK_MS)) job.checkedAt = Date.now();
            update();
        },
        stop() {
            for (const job of jobs.values()) job.controller.abort();
            jobs.clear();
        }
    };
}

export function useAccountPreparation({ token, role, opened, links, accounts, now, setLinks, setAccounts }) {
    const [snapshot, publish] = useState(null);
    const queue = useMemo(() => createQueue(token, publish, setLinks, setAccounts), [token, setLinks, setAccounts]);
    useEffect(() => () => queue.stop(), [queue]);
    useEffect(() => {
        if (token && opened) queue.reconcile(links, opened, role, accounts, now);
    }, [token, opened, queue, links, role, accounts, now]);
    return { queue, states: token && snapshot?.token === token ? snapshot.states : {} };
}
