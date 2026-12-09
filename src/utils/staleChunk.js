// 陈旧 hash chunk 自愈：部署后旧入口引用的懒加载 chunk 可能已从当前
// 资源清单移除。带一次 cache-busting 查询重新取得入口 HTML；短时间内
// 最多尝试两次，避免循环刷新。
const CHUNK_RECOVERY_KEY = "marchcenter_chunk_recovery";
const STALE_CHUNK_ERROR = /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|unable to preload css|loading chunk|chunkloaderror|module script failed/i;
export const CHUNK_RELOAD_PARAM = "__mc_chunk_reload";
// Read before main.jsx removes the parameter: this page is itself a recovery reload.
const openedByRecovery = typeof window !== "undefined" && new URL(window.location.href).searchParams.has(CHUNK_RELOAD_PARAM);

export function isStaleChunkError(value) {
    const message = value instanceof Error ? value.message : String(value?.message || value || "");
    return STALE_CHUNK_ERROR.test(message);
}

/** Reloads the entry page once or twice; returns false when it gave up. */
export function recoverFromStaleChunk() {
    if (typeof window === "undefined") return false;
    const now = Date.now();
    let state = { attempts: 0, startedAt: now };
    try {
        const stored = JSON.parse(sessionStorage.getItem(CHUNK_RECOVERY_KEY) || "null");
        if (stored && now - Number(stored.startedAt) < 30000) state = stored;
        // No counter survived the reload (the in-memory storage of a browser that
        // blocks site data): never reload again from a page a reload opened.
        else if (openedByRecovery) return false;
        if (state.attempts >= 2) return false;
        sessionStorage.setItem(CHUNK_RECOVERY_KEY, JSON.stringify({
            attempts: Number(state.attempts || 0) + 1,
            startedAt: Number(state.startedAt || now)
        }));
    } catch {
        // 隐私模式可能禁用 sessionStorage；仍尝试一次带查询的入口刷新。
        if (state.attempts >= 1 || openedByRecovery) return false;
    }

    const freshUrl = new URL(window.location.href);
    freshUrl.searchParams.set(CHUNK_RELOAD_PARAM, String(now));
    window.location.replace(freshUrl.toString());
    return true;
}
