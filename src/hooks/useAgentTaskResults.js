import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../utils/api';
import { confirmAction, notify } from '../utils/uiFeedback';
import { waitTimes } from '../utils/scoreWait';

const EMPTY_CARD_STATES = Object.freeze({});
const RESULT_STATUSES = new Set(['in_progress', 'scoring', 'completed']);
// While the platform is still grading, the server plans the next check from how
// long earlier scores took (server/services/scoreWait.js) and sends it with each
// answer. Without a plan (an older server), check once a minute.
const SCORING_POLL_INTERVAL_MS = 60_000;
// Fire just after the planned time, so the server does not answer "too early".
const PLAN_SLACK_MS = 500;

function delayFor(result) {
    const plan = waitTimes(result?.wait);
    return plan?.nextCheckAt != null ? Math.max(1000, plan.nextCheckAt - Date.now() + PLAN_SLACK_MS) : SCORING_POLL_INTERVAL_MS;
}

function taskBinding(link) {
    return JSON.stringify([link.ssoMethod, link.ssoConfigId, link.url,
        link.paasV2SoftwareUnique, link.paasV2PlugFlag, link.paasV2AnswerType]);
}

function clearPoll(session, cardId) {
    const poll = session.returnPolls.get(cardId);
    if (!poll) return null;
    window.clearTimeout(poll.timer);
    session.returnPolls.delete(cardId);
    return poll;
}

export function useAgentTaskResults({ token, userId, links, setLinks, fetchLinks, onAgentTaskReturn }) {
    const onReturnRef = useRef(onAgentTaskReturn);
    useEffect(() => {
        onReturnRef.current = onAgentTaskReturn;
    }, [onAgentTaskReturn]);
    const session = useMemo(() => ({
        enabled: Boolean(token && userId != null), operations: new Map(), returnPolls: new Map(), lastLaunch: null,
        restoredPolls: new Set()
    }), [token, userId]);
    const startPollingRef = useRef(null);
    const [scoreState, setScoreState] = useState({ session: null, cards: EMPTY_CARD_STATES });
    const isCurrentSession = useCallback(() => (
        session.enabled && localStorage.getItem('authToken') === token
    ), [session, token]);

    const updateCardState = useCallback((cardId, binding, patch) => {
        setScoreState(previous => {
            const cards = previous.session === session ? previous.cards : EMPTY_CARD_STATES;
            const prior = cards[cardId]?.binding === binding ? cards[cardId] : null;
            return { session, cards: { ...cards, [cardId]: { ...prior, binding, ...patch } } };
        });
    }, [session]);

    const stopReturnPolling = useCallback((cardId) => {
        clearPoll(session, cardId);
    }, [session]);

    // automatic: a scheduled follow-up, which the server may answer from its
    // saved state when it comes before the planned time.
    const refreshAgentTaskScore = useCallback((link, { automatic = false } = {}) => {
        const cardId = link.id;
        if (!isCurrentSession()) return;
        const binding = taskBinding(link);
        const pending = session.operations.get(cardId);
        if (pending) return pending.binding === binding ? pending.promise : undefined;
        const controller = new AbortController();
        const operation = { controller, type: 'score', binding };
        const isActive = () => session.operations.get(cardId) === operation && isCurrentSession();
        session.operations.set(cardId, operation);
        updateCardState(cardId, binding, { loading: true, error: '' });
        operation.promise = (async () => {
            try {
                const result = await api.post('/paas-v2/result', automatic ? { competitionId: cardId, reason: 'auto' } : { competitionId: cardId }, {
                    fallback: '成绩暂时无法查询',
                    signal: controller.signal,
                    timeoutMs: 60_000,
                    retry: 0
                });
                if (!RESULT_STATUSES.has(result?.status)
                    || (result.score !== null && !Number.isFinite(result.score))) {
                    throw new Error('成绩返回异常，请稍后重试');
                }
                if (!isActive()) return;
                updateCardState(cardId, binding, { result, loading: false });
                if (result.status !== 'scoring') stopReturnPolling(cardId);
                // Any check that finds the task still being graded (a manual
                // refresh, opening score details) keeps following it up.
                else if (!session.returnPolls.has(cardId)) startPollingRef.current?.(link, { immediate: false, delay: delayFor(result) });
                else {
                    // A manual check while waiting: the next automatic one follows
                    // the plan in this answer rather than the older one.
                    const poll = session.returnPolls.get(cardId);
                    if (poll.timer !== null) {
                        window.clearTimeout(poll.timer);
                        poll.schedule(delayFor(result));
                    }
                }
                return result;
            } catch (error) {
                if (isActive()) {
                    updateCardState(cardId, binding, { loading: false, error: error.message || '成绩暂时无法查询' });
                    stopReturnPolling(cardId);
                }
            } finally {
                if (session.operations.get(cardId) === operation) session.operations.delete(cardId);
            }
        })();
        return operation.promise;
    }, [isCurrentSession, session, stopReturnPolling, updateCardState]);

    const startScorePolling = useCallback((link, { immediate = true, delay = SCORING_POLL_INTERVAL_MS } = {}) => {
        const cardId = link.id;
        if (!isCurrentSession()) return;
        const existing = session.returnPolls.get(cardId);
        if (existing) {
            // Already following this task: a return checks right away instead
            // of waiting for the next scheduled check.
            if (immediate && existing.timer !== null) {
                window.clearTimeout(existing.timer);
                void existing.check(false);
            }
            return;
        }
        const binding = taskBinding(link);
        const poll = { binding, timer: null, waitingVisible: false, check: null, schedule: null };
        session.returnPolls.set(cardId, poll);
        poll.schedule = (wait = SCORING_POLL_INTERVAL_MS) => {
            poll.timer = window.setTimeout(() => poll.check(true), wait);
        };
        poll.check = async (automatic = true) => {
            poll.timer = null;
            if (session.returnPolls.get(cardId) !== poll) return;
            if (!isCurrentSession()) return stopReturnPolling(cardId);
            // Pause in a background tab; the visibility listener resumes it.
            if (document.visibilityState === 'hidden') {
                poll.waitingVisible = true;
                return;
            }
            const result = await refreshAgentTaskScore(link, { automatic });
            if (session.returnPolls.get(cardId) !== poll) return;
            if (result?.status !== 'scoring') return stopReturnPolling(cardId);
            poll.schedule(delayFor(result));
        };
        if (immediate) void poll.check(false);
        else poll.schedule(delay);
    }, [isCurrentSession, refreshAgentTaskScore, session, stopReturnPolling]);
    useEffect(() => {
        startPollingRef.current = startScorePolling;
    }, [startScorePolling]);

    const refreshReturnedAgentTask = useCallback((link) => {
        startScorePolling(link, { immediate: true });
    }, [startScorePolling]);

    const trackAgentTaskReturn = useCallback((link) => {
        if (isCurrentSession()) session.lastLaunch = link;
    }, [isCurrentSession, session]);

    useEffect(() => {
        const refreshOnReturn = () => {
            if (document.visibilityState === 'hidden') return;
            for (const poll of session.returnPolls.values()) {
                if (!poll.waitingVisible) continue;
                poll.waitingVisible = false;
                void poll.check();
            }
            if (!session.lastLaunch) return;
            const link = session.lastLaunch;
            session.lastLaunch = null;
            refreshReturnedAgentTask(link);
            onReturnRef.current?.(link);
        };
        window.addEventListener('focus', refreshOnReturn);
        document.addEventListener('visibilitychange', refreshOnReturn);
        return () => {
            window.removeEventListener('focus', refreshOnReturn);
            document.removeEventListener('visibilitychange', refreshOnReturn);
            for (const { controller } of session.operations.values()) controller.abort();
            session.operations.clear();
            for (const cardId of [...session.returnPolls.keys()]) clearPoll(session, cardId);
            session.lastLaunch = null;
        };
    }, [refreshReturnedAgentTask, session]);

    const bindings = useMemo(() => new Map(links.filter(link => link.ssoMethod === 'paasV2')
        .map(link => [link.id, taskBinding(link)])), [links]);
    useEffect(() => {
        for (const [id, operation] of session.operations) {
            if (bindings.get(id) === operation.binding) continue;
            operation.controller.abort();
            session.operations.delete(id);
        }
        for (const [id, poll] of [...session.returnPolls]) {
            if (bindings.get(id) !== poll.binding) clearPoll(session, id);
        }
        if (session.lastLaunch && bindings.get(session.lastLaunch.id) !== taskBinding(session.lastLaunch)) session.lastLaunch = null;
    }, [bindings, session]);

    // A card whose saved result is still being graded when the page loads
    // follows the server's plan when it has one (else checks right away), then
    // keeps following it up on its own, once per card and task for this sign-in.
    useEffect(() => {
        if (!isCurrentSession()) return;
        for (const link of links) {
            if (link.ssoMethod !== 'paasV2' || link.agentResult?.status !== 'scoring') continue;
            const key = `${link.id}:${taskBinding(link)}`;
            if (session.restoredPolls.has(key)) continue;
            session.restoredPolls.add(key);
            if (link.agentResult.wait) startScorePolling(link, { immediate: false, delay: delayFor(link.agentResult) });
            else startScorePolling(link, { immediate: true });
        }
    }, [isCurrentSession, links, session, startScorePolling]);

    const handleResetAgentTask = async (link) => {
        if (!isCurrentSession()) return notify('请先登录', 'warning');
        if (!await confirmAction({
            title: '重置智能体任务',
            message: '该操作会清空当前账号在大渔平台的此任务进度和得分，重置后需要重新开始；本轮已出的得分会保留在卡片的「历史最高」里。确定继续吗？',
            confirmText: '确认重置'
        })) return;
        const cardId = link.id;
        const binding = taskBinding(link);
        const pending = session.operations.get(cardId);
        if (!isCurrentSession() || pending?.type === 'reset') return;
        if (session.lastLaunch?.id === cardId) session.lastLaunch = null;
        stopReturnPolling(cardId);
        pending?.controller.abort();
        const controller = new AbortController();
        const operation = { controller, type: 'reset', binding };
        const isActive = () => session.operations.get(cardId) === operation && isCurrentSession();
        session.operations.set(cardId, operation);
        updateCardState(cardId, binding, { loading: false, error: '', resetting: true });
        try {
            await api.post('/paas-v2/reset', { competitionId: cardId }, {
                fallback: '重置任务失败', signal: controller.signal, retry: 0
            });
            if (!isActive()) return;
            const shownState = scoreState.session === session ? scoreState.cards[cardId] : null;
            const shownResult = shownState?.binding === binding ? shownState.result : null;
            updateCardState(cardId, binding, { result: null });
            // The server keeps the reset round's score as the best so far; show
            // it at once instead of waiting for the list to reload.
            setLinks(previous => previous.map(card => {
                if (card.id !== cardId) return card;
                const scores = [card.agentBestScore, shownResult?.status === 'completed' ? shownResult.score : null,
                    card.agentResult?.status === 'completed' ? card.agentResult.score : null].filter(Number.isFinite);
                return { ...card, has_executed: 0, agentResult: null, agentBestScore: scores.length ? Math.max(...scores) : null };
            }));
            await fetchLinks({ animate: false });
            if (isActive()) notify('已重置任务', 'success');
        } catch (error) {
            if (isActive()) notify(error.message || '重置任务失败', 'error');
        } finally {
            if (isActive()) updateCardState(cardId, binding, { resetting: false });
            if (session.operations.get(cardId) === operation) session.operations.delete(cardId);
        }
    };

    const agentScoreStates = useMemo(() => {
        if (scoreState.session !== session) return EMPTY_CARD_STATES;
        return Object.fromEntries([...bindings].flatMap(([id, binding]) => {
            const state = scoreState.cards[id];
            return state?.binding === binding ? [[id, state]] : [];
        }));
    }, [bindings, scoreState, session]);

    return {
        agentScoreStates,
        refreshAgentTaskScore,
        refreshReturnedAgentTask,
        trackAgentTaskReturn,
        handleResetAgentTask
    };
}
