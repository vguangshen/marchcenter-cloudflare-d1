import { api } from '../../utils/api';
import { renderSpinnerWindow, submitLaunchForm } from '../../utils/launchWindow';
import { SSO_LAUNCH_TIMEOUT_MS, SSO_RESPONSE_GRACE_MS } from '../../constants/ssoTiming.js';

/**
 * Opens one module of a simulation race in a new window, as the original
 * arena did: the window shows the white spinner until the product's login
 * address (or form) arrives. Resolves true once the window is on its way,
 * false when the window was closed or the session changed meanwhile; throws
 * with the reason otherwise.
 */
export async function launchSimulationModule(module, token) {
    return launchSsoWindow(module.title, {
        competitionId: module.competitionId, competitionEventId: 'sim:' + module.id
    }, token);
}

export async function launchSsoWindow(title, request, token) {
    const opened = window.open('about:blank', '_blank');
    if (!opened) throw new Error('浏览器阻止了新窗口，请允许本站打开弹窗后重试');
    try { opened.opener = null; } catch { /* best effort */ }
    try { renderSpinnerWindow(opened, title || '正在进入'); } catch { /* about:blank 初始化是尽力而为 */ }
    const controller = new AbortController();
    const stale = () => opened.closed || localStorage.getItem('authToken') !== token;
    const monitor = window.setInterval(() => { if (stale()) controller.abort(); }, 500);
    try {
        const data = await api.stream('/sso/execute/stream', {
            method: 'POST',
            body: JSON.stringify(request),
            signal: controller.signal,
            timeoutMs: SSO_LAUNCH_TIMEOUT_MS + SSO_RESPONSE_GRACE_MS,
            fallback: 'SSO 执行失败',
            retry: 0
        });
        if (controller.signal.aborted || stale()) {
            if (!opened.closed) opened.close();
            return false;
        }
        if (!data?.success || (!data.redirectUrl && !data.postForm)) throw new Error('平台接口未返回有效的登录地址');
        if (data.postForm) submitLaunchForm(opened, data.postForm);
        else opened.location.replace(data.redirectUrl);
        return true;
    } catch (error) {
        try { if (!opened.closed) opened.close(); } catch { /* already closed */ }
        if (controller.signal.aborted) return false;
        throw error;
    } finally {
        window.clearInterval(monitor);
    }
}
