import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../utils/api';
import { getTabToken } from '../utils/tabSession';

const EMPTY_PAGE = { users: [], loading: false, error: '', hasMore: false };
const PAGE_SIZE = '50';

const MAX_PARALLEL_PREFETCHES = 2;
// A copy this recent (and from the current list revision) is shown without
// fetching page one again when the list opens.
const FRESH_MS = 30_000;

// Rows and queued requests belong to this mounted directory and authorization scope.
export function useUserDirectoryCache(user, accessRevision = 0) {
    const token = getTabToken();
    const access = JSON.stringify([user?.id, user?.role, user?.class_id, user?.classId, user?.groupOwnerId,
        user?.permissionsConfigured, user?.permissions, user?.timeRules]);
    const cache = useMemo(() => ({
        token, access, accessRevision, pages: new Map(), pending: new Map(), queue: [], active: 0
    }), [token, access, accessRevision]);
    useEffect(() => () => {
        cache.pages.clear();
        cache.queue.length = 0;
        for (const job of cache.pending.values()) {
            job.controller.abort();
            job.resolve();
        }
        cache.pending.clear();
    }, [cache]);
    return cache;
}

async function fetchFirstPage(queryString, signal) {
    const query = new URLSearchParams(queryString);
    query.set('pageSize', PAGE_SIZE);
    query.set('page', '1');
    const data = await api.get(`/users?${query}`, { signal, retry: 0, fallback: '账号列表读取失败' });
    return { page: 1, users: data.users, hasMore: data.totalPages > 1 };
}

function runPrefetchQueue(cache) {
    while (cache.active < MAX_PARALLEL_PREFETCHES && cache.queue.length) {
        const job = cache.queue.shift();
        cache.active += 1;
        job().finally(() => {
            cache.active -= 1;
            runPrefetchQueue(cache);
        });
    }
}

/**
 * Warms the cache for a user list query. `urgent` (hover/focus on the
 * expander) jumps the queue; background prefetches run two at a time.
 */
export function prefetchUsers(cache, queryString, { urgent = false, revision = 0 } = {}) {
    if (cache.token !== getTabToken() || cache.pages.get(queryString)?.revision === revision || cache.pending.has(queryString)) return;
    let resolveJob;
    const done = new Promise(resolve => { resolveJob = resolve; });
    const controller = new AbortController();
    cache.pending.set(queryString, { done, resolve: resolveJob, controller });
    const job = async () => {
        if (cache.token !== getTabToken()) controller.abort();
        return fetchFirstPage(queryString, controller.signal)
        .then(result => {
            // A list opened meanwhile may already hold a fresher copy.
            if (!controller.signal.aborted && cache.token === getTabToken() && (cache.pages.get(queryString)?.revision ?? -1) < revision) {
                cache.pages.set(queryString, { ...result, revision, fetchedAt: Date.now() });
            }
        })
        .catch(() => {})
        .finally(() => {
            if (cache.pending.get(queryString)?.controller === controller) cache.pending.delete(queryString);
            resolveJob();
        });
    };
    if (urgent) cache.queue.unshift(job);
    else cache.queue.push(job);
    runPrefetchQueue(cache);
}

export function usePagedUsers(cache, queryString, { enabled, revision = 0 }) {
    const scope = useMemo(() => ({ cache, queryString, enabled }), [cache, queryString, enabled]);
    const [result, setResult] = useState(EMPTY_PAGE);
    const requestNext = useRef(null);
    const lastSuccess = useRef(null);

    useEffect(() => {
        if (!scope.enabled) {
            lastSuccess.current = null;
            return;
        }
        const controller = new AbortController();
        const previous = (lastSuccess.current?.scope === scope ? lastSuccess.current : null)
            || cache.pages.get(scope.queryString)
            || null;
        // Keep the existing (or cached) rows mounted until every previously
        // loaded page is refreshed.
        const refreshThrough = previous?.page || 1;
        let page = 0;
        let busy = false;
        let hasMore = true;
        let users = previous?.users || [];
        const load = async () => {
            if (busy || !hasMore || controller.signal.aborted) return;
            busy = true;
            setResult({ scope, users, loading: true, error: '', hasMore: false });
            try {
                const query = new URLSearchParams(scope.queryString);
                query.set('pageSize', PAGE_SIZE);
                const fresh = new Map(page ? users.map(user => [user.id, user]) : []);
                let next = page + 1;
                let totalPages;
                do {
                    query.set('page', String(next));
                    const data = await api.get(`/users?${query}`, { signal: controller.signal, retry: 0, fallback: '账号列表读取失败' });
                    if (controller.signal.aborted || cache.token !== getTabToken()) return;
                    for (const user of data.users) fresh.set(user.id, user);
                    totalPages = data.totalPages;
                    next += 1;
                } while (next <= Math.min(refreshThrough, totalPages));
                page = next - 1;
                hasMore = page < totalPages;
                users = [...fresh.values()];
                lastSuccess.current = { scope, page, users };
                cache.pages.set(scope.queryString, { page, users, hasMore, revision, fetchedAt: Date.now() });
                setResult({ scope, users, loading: false, error: '', hasMore });
            } catch (error) {
                if (!controller.signal.aborted) setResult({ scope, users, loading: false, error: error.message || '账号列表读取失败', hasMore: false });
            } finally {
                busy = false;
            }
        };
        requestNext.current = load;
        const applyFreshCache = () => {
            const cachedEntry = cache.pages.get(scope.queryString);
            if (lastSuccess.current || cachedEntry?.revision !== revision || Date.now() - cachedEntry.fetchedAt >= FRESH_MS) return false;
            // Just prefetched: show it as loaded; "加载更多" continues from here.
            page = cachedEntry.page;
            hasMore = cachedEntry.hasMore;
            users = cachedEntry.users;
            lastSuccess.current = { scope, page, users };
            setResult({ scope, users, loading: false, error: '', hasMore });
            return true;
        };
        const pendingPrefetch = cache.pending.get(scope.queryString)?.done;
        if (pendingPrefetch && !lastSuccess.current) {
            // A hover/background prefetch is already on its way: wait for it
            // instead of requesting the same page twice.
            setResult({ scope, users, loading: true, error: '', hasMore: false });
            pendingPrefetch.then(() => {
                if (!controller.signal.aborted && !applyFreshCache()) load();
            });
        } else if (!applyFreshCache()) {
            load();
        }
        return () => {
            controller.abort();
            requestNext.current = null;
        };
    }, [cache, scope, revision]);

    // Before the effect runs, show cached rows rather than an empty "loading" state.
    const cached = enabled ? cache.pages.get(queryString) : null;
    const current = result.scope === scope ? result : { ...EMPTY_PAGE, users: cached?.users || [], loading: enabled };
    const loadMore = () => requestNext.current?.();
    return { ...current, loadMore, retry: loadMore };
}
