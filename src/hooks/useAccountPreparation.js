import { useEffect, useMemo, useState } from 'react';
import { isItmcOfficial } from '../utils/cardPreparation';
import { api } from '../utils/api';
import { SSO_LAUNCH_TIMEOUT_MS, SSO_RESPONSE_GRACE_MS } from '../constants/ssoTiming.js';

const RECENT_CHECK_MS = 5 * 60_000;
const recentlyPrepared = job => job?.status === 'ready' && Date.now() - job.checkedAt < RECENT_CHECK_MS;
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
    const running = new Set();
    const valid = () => token && localStorage.getItem('authToken') === token;
    const key = (id, role, index) => [id, role, index || 1].join(':');

    function update() {
        const states = {};
        for (const job of jobs.values()) {
            const id = job.target.competitionId;
            if (running.has(id) || job.status === 'pending') states[id] = 'loading';
            else if (job.status === 'failed' && states[id] !== 'loading') states[id] = 'failed';
            else states[id] ??= 'ready';
        }
        publish({ token, states });
    }

    function pump() {
        if (!valid()) return;
        // Launch every eligible card now. Serialize roles sharing a class,
        // giving a clicked account the next turn on its own card.
        const next = new Map();
        for (const job of jobs.values()) {
            const id = job.target.competitionId;
            if (job.status !== 'pending' || job.parent || running.has(id)) continue;
            if (!next.has(id) || job.waiters.size > next.get(id).waiters.size) next.set(id, job);
        }
        for (const job of next.values()) start(job);
        update();
    }

    function settleStudent(job, parent) {
        job.status = parent.indexes?.has(job.target.studentIndex) ? 'ready' : 'failed';
        job.checkedAt = parent.checkedAt;
    }

    function start(job) {
        const { competitionId: id, loginRole, studentIndex, includeStudents } = job.target;
        running.add(id);
        job.status = 'running';
        api.post('/sso/prepare', job.target, {
            signal: job.controller.signal, retry: 0,
            timeoutMs: SSO_LAUNCH_TIMEOUT_MS + SSO_RESPONSE_GRACE_MS
        }).then(data => {
            if (!data?.success || (includeStudents && !data.studentIndexes?.includes(1))) {
                throw new Error('账号检查未完成');
            }
            if (!valid() || job.controller.signal.aborted) return;
            job.status = 'ready';
            job.checkedAt = Date.now();
            if (includeStudents) job.indexes = new Set(data.studentIndexes);
            if (studentIndex > 1 || includeStudents) {
                const indexes = job.indexes || new Set([studentIndex]);
                setAccounts(previous => {
                    const needsUpdate = account => !Number(account.platformReady) && indexes.has(Number(account.studentIndex));
                    if (!previous[id]?.some(needsUpdate)) return previous;
                    return { ...previous, [id]: previous[id].map(account =>
                        needsUpdate(account) ? { ...account, platformReady: 1 } : account) };
                });
            }
            if (studentIndex === 1) {
                const field = loginRole === 'teacher' ? 'teacherReady' : 'studentReady';
                setLinks(previous => {
                    const card = previous.find(item => item.id === id);
                    if (!card || (Number(card[field]) && (!includeStudents || Number(card.studentReady)))) return previous;
                    return previous.map(item => item === card
                        ? { ...item, [field]: 1, ...(includeStudents ? { studentReady: 1 } : {}) } : item);
                });
            }
        }).catch(() => { job.status = 'failed'; }).finally(() => {
            running.delete(id);
            if (includeStudents) {
                for (const child of jobs.values()) if (child.parent === job) settleStudent(child, job);
            }
            for (const resolve of job.waiters) resolve();
            job.waiters.clear();
            pump();
        });
    }

    function cancel(job) {
        job.controller.abort();
        for (const resolve of job.waiters) resolve();
        job.waiters.clear();
    }

    return {
        reconcile(links, opened, role, accounts, now) {
            const wanted = new Map();
            for (const card of links) {
                const id = card.id;
                if (isItmcOfficial(card) || Number(card.classRemoved) || !methods.has(card.ssoMethod)
                    || !active(card, now) || !active(card._overrideTime, now)) continue;
                const binding = bindingOf(card);
                const student = role === 'student' || role === 'user';
                const batch = !student && card.ssoMethod !== 'java';
                const visited = opened.has(id) && Number(card.has_executed) === 1;
                const add = (loginRole, studentIndex = 1) => {
                    const k = key(id, loginRole, studentIndex);
                    // Keep the outcome of a first click without scheduling its other roles.
                    if (visited || jobs.get(k)?.binding === binding) {
                        const target = { competitionId: id, loginRole, studentIndex };
                        if (batch && loginRole === 'teacher') target.includeStudents = true;
                        wanted.set(k, { binding, target,
                            parentKey: batch && visited && loginRole === 'student' ? key(id, 'teacher') : null });
                    }
                };
                if (!student) add('teacher');
                add('student');
                if (!student) for (const account of accounts[id] || []) {
                    if (Number(account.studentIndex) > 1) add('student', Number(account.studentIndex));
                }
            }
            let changed = false;
            for (const [k, job] of jobs) {
                if (wanted.get(k)?.binding === job.binding) continue;
                cancel(job);
                jobs.delete(k);
                changed = true;
            }
            for (const [k, spec] of wanted) {
                if (jobs.has(k)) continue;
                const parent = jobs.get(spec.parentKey);
                const job = { ...spec, parent, status: 'pending', waiters: new Set(), controller: new AbortController() };
                if (parent && ['ready', 'failed'].includes(parent.status)) settleStudent(job, parent);
                jobs.set(k, job);
                changed = true;
            }
            if (changed) pump();
        },
        needsProgress(card, role, index) {
            if (!methods.has(card.ssoMethod)) return false;
            const job = jobs.get(key(card.id, role, index));
            return !recentlyPrepared(job) || job.binding !== bindingOf(card);
        },
        async beforeLaunch(card, role, index, signal) {
            if (!methods.has(card.ssoMethod)) return {};
            if (isItmcOfficial(card)) return { recheckAccount: true };
            const job = jobs.get(key(card.id, role, index));
            if (!job || job.binding !== bindingOf(card)) return { recheckAccount: true };
            const owner = job.parent || job;
            if (owner.status === 'pending' || owner.status === 'running') {
                await new Promise(resolve => {
                    const finish = () => {
                        owner.waiters.delete(finish);
                        signal?.removeEventListener('abort', finish);
                        resolve();
                    };
                    if (signal?.aborted || !valid()) return finish();
                    owner.waiters.add(finish);
                    signal?.addEventListener('abort', finish, { once: true });
                    if (owner.status === 'pending') pump();
                });
            }
            if (!valid() || job.controller.signal.aborted || signal?.aborted) throw new Error('入口已更新，请重试');
            if (job.status !== 'ready') return { recheckAccount: true };
            // A Java student still needs a fresh login ticket on every click.
            // After five minutes, also refresh the remote account as before.
            return recentlyPrepared(job) ? { prepared: true } : {};
        },
        record(card, role, index, success) {
            if (isItmcOfficial(card) || !methods.has(card.ssoMethod) || !valid()) return;
            const k = key(card.id, role, index);
            const job = jobs.get(k) || {
                binding: bindingOf(card), controller: new AbortController(), waiters: new Set(),
                target: { competitionId: card.id, loginRole: role, studentIndex: index || 1 }
            };
            jobs.set(k, job);
            job.status = success ? 'ready' : 'failed';
            for (const resolve of job.waiters) resolve();
            if (success && (!job.checkedAt || Date.now() - job.checkedAt >= RECENT_CHECK_MS)) job.checkedAt = Date.now();
            update();
        },
        stop() {
            for (const job of jobs.values()) cancel(job);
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
