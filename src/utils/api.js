import { API_BASE } from '../constants/config';
import { getTabToken } from './tabSession';

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_RETRY_COUNT = 1;
const DEFAULT_RETRY_DELAY_MS = 250;
const UNAUTHORIZED_EVENT = 'marchcenter:unauthorized';
const PASSWORD_CHANGE_REQUIRED_EVENT = 'marchcenter:password-change-required';
const TOKEN_ROTATED_EVENT = 'marchcenter:token-rotated';
// Tokens being replaced by a password change. The server revokes them just
// before returning the new token, so a parallel request may briefly see 401.
const rotatingTokens = new Set();

const resolveUrl = (input) => {
    const value = String(input);
    if (/^https?:\/\//i.test(value) || value.startsWith(`${API_BASE}/`) || value === API_BASE) {
        return value;
    }
    return `${API_BASE}${value.startsWith('/') ? value : `/${value}`}`;
};

const isApiUrl = (url) => {
    if (url.startsWith(`${API_BASE}/`) || url === API_BASE) return true;
    try {
        const parsed = new URL(url, window.location.origin);
        return parsed.origin === window.location.origin
            && (parsed.pathname === API_BASE || parsed.pathname.startsWith(`${API_BASE}/`));
    } catch {
        return false;
    }
};

const createRequestSignal = (externalSignal, timeoutMs) => {
    const controller = new AbortController();
    let timedOut = false;
    const abortFromExternal = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
        if (externalSignal.aborted) abortFromExternal();
        else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
    }
    const timer = Number(timeoutMs) > 0
        ? window.setTimeout(() => {
            timedOut = true;
            controller.abort(new DOMException('请求超时', 'TimeoutError'));
        }, Number(timeoutMs))
        : null;
    return {
        signal: controller.signal,
        didTimeout: () => timedOut,
        abort: reason => controller.abort(reason),
        dispose: () => {
            if (timer) window.clearTimeout(timer);
            externalSignal?.removeEventListener?.('abort', abortFromExternal);
        }
    };
};

const wait = (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) {
        reject(signal.reason || new DOMException('请求已取消', 'AbortError'));
        return;
    }
    const abort = () => {
        window.clearTimeout(timer);
        reject(signal.reason || new DOMException('请求已取消', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
});

const isRetryableMethod = method => ['GET', 'HEAD', 'OPTIONS'].includes(method);
const isRetryableStatus = status => [408, 425, 429, 500, 502, 503, 504].includes(status);

export class ApiError extends Error {
    constructor(message, { status = 0, code = '', requestId = '', cause } = {}) {
        super(message, { cause });
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
        this.requestId = requestId;
    }
}

// The browser could not reach MCGo at all: that is the user's own connection.
const deviceOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
export const USER_NETWORK_MESSAGES = Object.freeze({
    offline: '你的设备已断开网络，请连接网络后重试',
    unreachable: '连不上 MCGo 服务器，可能是你的网络不稳定，请检查网络后重试',
    timeout: '等待 MCGo 服务器响应超时，可能是你的网络不稳定，请检查网络后重试',
    interrupted: '与 MCGo 的连接中途断开，没有收到结果。可能是你的网络不稳定，请检查网络后重试',
    serverInterrupted: 'MCGo 服务器处理途中出错，没有返回结果。这不是你的网络问题，请重试；一直出现请联系管理员'
});

const REACHABILITY_TIMEOUT_MS = 4000;

// A broken stream looks the same whether the user's connection dropped or the
// server stopped mid-way. One quick probe tells them apart.
async function interruptedStreamError(code, cause) {
    if (deviceOffline()) return new ApiError(USER_NETWORK_MESSAGES.offline, { code, cause });
    let reachable = false;
    const probe = new AbortController();
    const timer = setTimeout(() => probe.abort(), REACHABILITY_TIMEOUT_MS);
    try {
        // Any answer at all, even a 503 from a struggling server, proves the
        // user's connection reaches MCGo.
        const response = await fetch(resolveUrl('/ready'), { cache: 'no-store', signal: probe.signal });
        reachable = true;
        await response.body?.cancel().catch(() => {});
    } catch { /* no answer: the user's side */ }
    finally { clearTimeout(timer); }
    return reachable
        ? new ApiError(USER_NETWORK_MESSAGES.serverInterrupted, { code: 'server_interrupted', cause })
        : new ApiError(USER_NETWORK_MESSAGES.interrupted, { code, cause });
}

function requestError(error, requestSignal) {
    if (requestSignal.didTimeout()) {
        return new ApiError(USER_NETWORK_MESSAGES.timeout, { code: 'request_timeout', cause: error });
    }
    if (requestSignal.signal.aborted) {
        return new DOMException('请求已取消', 'AbortError');
    }
    if (error?.name === 'AbortError' || error instanceof ApiError) return error;
    return new ApiError(deviceOffline() ? USER_NETWORK_MESSAGES.offline : USER_NETWORK_MESSAGES.unreachable,
        { code: 'network_error', cause: error });
}

// fetch resolves when headers arrive. Keep the deadline and caller's abort
// connection alive until the body finishes, fails, or is explicitly cancelled.
function responseWithDeadline(response, requestSignal) {
    if (!response.body) {
        requestSignal.dispose();
        return response;
    }
    const reader = response.body.getReader();
    let settled = false;
    let target;
    const release = () => {
        try { reader.releaseLock(); } catch { /* A pending read releases after cancellation. */ }
    };
    const finish = () => {
        settled = true;
        requestSignal.signal.removeEventListener('abort', abort);
        requestSignal.dispose();
    };
    const abort = () => {
        if (settled) return;
        const error = requestError(requestSignal.signal.reason, requestSignal);
        finish();
        target.error(error);
        reader.cancel(error).catch(() => {}).finally(release);
    };
    const body = new ReadableStream({
        start(controller) {
            target = controller;
            requestSignal.signal.addEventListener('abort', abort, { once: true });
            if (requestSignal.signal.aborted) abort();
        },
        async pull(controller) {
            try {
                const chunk = await reader.read();
                if (settled) return;
                if (chunk.done) {
                    finish();
                    release();
                    controller.close();
                } else controller.enqueue(chunk.value);
            } catch (error) {
                if (settled) return;
                const failure = requestError(error, requestSignal);
                finish();
                release();
                controller.error(failure);
            }
        },
        async cancel(reason) {
            if (settled) return;
            finish();
            try { await reader.cancel(reason); } finally { release(); }
        }
    });
    const managed = new Response(body, {
        status: response.status, statusText: response.statusText, headers: response.headers
    });
    for (const key of ['url', 'redirected', 'type']) {
        Object.defineProperty(managed, key, { value: response[key] });
    }
    return managed;
}

export const apiFetch = async (input, options = {}) => {
    const url = resolveUrl(input);
    const {
        timeoutMs = DEFAULT_TIMEOUT_MS,
        retry = isRetryableMethod(String(options.method || 'GET').toUpperCase()) ? DEFAULT_RETRY_COUNT : 0,
        retryDelayMs = DEFAULT_RETRY_DELAY_MS,
        headers: customHeaders,
        signal: externalSignal,
        ...requestOptions
    } = options;
    const headers = new Headers(customHeaders || {});
    const ownApi = isApiUrl(url);
    const token = ownApi ? getTabToken() : null;
    if (ownApi && token !== localStorage.getItem('authToken')) {
        throw new ApiError('登录账号已切换，请等待页面刷新', { code: 'session_changed' });
    }
    if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
    }
    if (
        requestOptions.body != null
        && !(requestOptions.body instanceof FormData)
        && !headers.has('Content-Type')
    ) {
        headers.set('Content-Type', 'application/json');
    }

    const requestSignal = createRequestSignal(externalSignal, timeoutMs);
    const method = String(requestOptions.method || 'GET').toUpperCase();
    const retryCount = Math.max(0, Math.min(3, Number(retry) || 0));
    try {
        for (let attempt = 0; attempt <= retryCount; attempt += 1) {
            let response;
            try {
                response = await fetch(url, {
                    ...requestOptions,
                    headers,
                    signal: requestSignal.signal
                });
            } catch (error) {
                if (attempt < retryCount && isRetryableMethod(method) && !requestSignal.signal.aborted) {
                    await wait(Number(retryDelayMs) * (attempt + 1), requestSignal.signal);
                    continue;
                }
                throw error;
            }
            const sentToken = /^Bearer\s+(.+)$/i.exec(headers.get('Authorization') || '')?.[1] || null;
            if (response.status === 401 && isApiUrl(url) && (token || headers.has('Authorization'))
                && !rotatingTokens.has(sentToken)) {
                window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, {
                    detail: { url, status: response.status, token: sentToken }
                }));
            }
            if (response.status === 403 && ownApi) {
                response.clone().json().then(data => {
                    if (data?.code === 'password_change_required') window.dispatchEvent(new CustomEvent(PASSWORD_CHANGE_REQUIRED_EVENT));
                }).catch(() => {});
            }
            if (attempt < retryCount && isRetryableMethod(method) && isRetryableStatus(response.status)) {
                await response.body?.cancel();
                await wait(Number(retryDelayMs) * (attempt + 1), requestSignal.signal);
                continue;
            }
            return responseWithDeadline(response, requestSignal);
        }
    } catch (error) {
        requestSignal.dispose();
        throw requestError(error, requestSignal);
    }
};

export const parseApiResponse = async (response, fallback = '请求失败') => {
    if (response.status === 204) return null;
    let data;
    try { data = await response.json(); }
    catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        if (response.ok) {
            throw new ApiError('服务器返回了无效数据，请稍后重试', {
                status: response.status, code: 'invalid_response', cause: error
            });
        }
        // A 5xx page that is not our JSON (Cloudflare error page, Worker
        // crash) is still the server's side, not the user's network.
        if (response.status >= 500) {
            throw new ApiError(`MCGo 服务器暂时出错（HTTP ${response.status}）。这不是你的网络问题，请稍后重试`, {
                status: response.status, code: 'server_error_page', cause: error
            });
        }
        data = {};
    }
    if (!response.ok) {
        const body = data && typeof data === 'object' ? data : {};
        const requestId = String(body.requestId || '');
        let message = body.error || body.message || fallback;
        // A short reference lets the user report which failure they saw.
        if (body.code === 'internal_error' && requestId) message = `${message}（编号 ${requestId.slice(0, 8)}）`;
        throw new ApiError(message, { status: response.status, code: body.code || '', requestId });
    }
    return data;
};

export const apiRequest = async (input, options = {}) => {
    const { fallback, ...requestOptions } = options;
    return parseApiResponse(await apiFetch(input, requestOptions), fallback);
};

export const apiBlob = async (input, options = {}) => {
    const { fallback, ...requestOptions } = options;
    const response = await apiFetch(input, requestOptions);
    if (!response.ok) await parseApiResponse(response, fallback || '请求失败');
    return {
        blob: await response.blob(),
        headers: response.headers
    };
};

/**
 * Read a server-sent event response while keeping transport concerns in the
 * same client as ordinary JSON requests. The callback receives parsed data
 * when possible and the raw event name for non-JSON payloads.
 */
export const apiStream = async (input, options = {}, onEvent = () => {}) => {
    const {
        timeoutMs = 90_000,
        fallback = '请求失败',
        ...requestOptions
    } = options;
    const requestSignal = createRequestSignal(requestOptions.signal, timeoutMs);
    let reader;
    try {
        const response = await apiFetch(input, {
            ...requestOptions,
            retry: 0,
            timeoutMs: 0,
            signal: requestSignal.signal
        });
        // parseApiResponse also turns a non-JSON 5xx page into server_error_page.
        if (!response.ok) return await parseApiResponse(response, fallback);
        if (!response.body) throw new ApiError('服务器未返回阶段流', { code: 'empty_stream' });

        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalData;
        const emit = block => {
            const lines = block.split(/\r?\n/);
            let event = 'message';
            const dataLines = [];
            for (const line of lines) {
                if (line.startsWith('event:')) event = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
            }
            if (!dataLines.length) return;
            const raw = dataLines.join('\n');
            let data = raw;
            try { data = JSON.parse(raw); } catch { /* keep text */ }
            const message = { event, data };
            onEvent(message);
            if (event === 'result') finalData = data?.data ?? data;
            if (event === 'error') throw new ApiError(data?.error || '服务端执行失败', {
                status: Number(data?.status) || 500,
                code: data?.code || 'stream_error'
            });
        };

        while (true) {
            let chunk;
            try {
                chunk = await reader.read();
            } catch (error) {
                // The stream opened and then broke.
                if (requestSignal.signal.aborted) throw error;
                throw await interruptedStreamError('stream_interrupted', error);
            }
            const { value, done } = chunk;
            buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
            let boundary;
            while ((boundary = buffer.indexOf('\n\n')) >= 0) {
                const block = buffer.slice(0, boundary);
                buffer = buffer.slice(boundary + 2);
                emit(block);
            }
            if (done) break;
        }
        if (buffer.trim()) emit(buffer);
        // The stream ended cleanly, so MCGo closed it without an answer.
        if (finalData === undefined) {
            throw new ApiError(USER_NETWORK_MESSAGES.serverInterrupted, { code: 'missing_stream_result' });
        }
        return finalData;
    } catch (error) {
        if (requestSignal.didTimeout()) throw requestError(error, requestSignal);
        throw error;
    } finally {
        await reader?.cancel().catch(() => {});
        reader?.releaseLock();
        requestSignal.dispose();
        requestSignal.abort();
    }
};

/**
 * Change the password and adopt the replacement token the server issues.
 * Every other session of the account is revoked by the same request.
 */
export const changePassword = async (body) => {
    const previous = getTabToken();
    if (previous) rotatingTokens.add(previous);
    try {
        const data = await apiRequest('/auth/change-password', {
            method: 'POST', body: JSON.stringify(body), retry: 0, fallback: '修改密码失败'
        });
        if (previous && data?.token) {
            window.dispatchEvent(new CustomEvent(TOKEN_ROTATED_EVENT, { detail: { previous, token: data.token } }));
        }
        return data;
    } finally {
        // Late responses for the old token are ignored by the session owner.
        if (previous) window.setTimeout(() => rotatingTokens.delete(previous), 10_000);
    }
};

/**
 * Bind or replace the account email; returns the updated profile.
 * Replacing a bound address works the same way: only the new address is verified.
 */
export const requestEmailBindingCode = email => api.post('/users/me/email/code', { email }, { retry: 0, fallback: '验证码发送失败' });
export const bindMyEmail = async (email, code) => {
    const data = await apiRequest('/users/me/email', {
        method: 'PATCH', body: JSON.stringify({ email, code }), retry: 0, fallback: '邮箱绑定失败'
    });
    return data?.user;
};

/** Best-effort server-side sign-out for the given token. */
export const revokeSession = (token) => {
    if (!token) return Promise.resolve();
    return fetch(resolveUrl('/auth/logout'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        keepalive: true
    }).then(response => response.body?.cancel(), () => {});
};

/** Best-effort end of an impersonated session; survives the page reload that follows. */
export const stopImpersonationSession = (token) => {
    if (!token) return Promise.resolve();
    return fetch(resolveUrl('/auth/impersonate/stop'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        keepalive: true
    }).then(response => response.body?.cancel(), () => {});
};

export const onTokenRotated = (listener) => {
    window.addEventListener(TOKEN_ROTATED_EVENT, listener);
    return () => window.removeEventListener(TOKEN_ROTATED_EVENT, listener);
};

export const onPasswordChangeRequired = (listener) => {
    window.addEventListener(PASSWORD_CHANGE_REQUIRED_EVENT, listener);
    return () => window.removeEventListener(PASSWORD_CHANGE_REQUIRED_EVENT, listener);
};

export const onUnauthorized = (listener) => {
    window.addEventListener(UNAUTHORIZED_EVENT, listener);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, listener);
};

export const api = {
    get: (url, options = {}) => apiRequest(url, { ...options, method: 'GET' }),
    post: (url, body, options = {}) => apiRequest(url, {
        ...options,
        method: 'POST',
        body: body instanceof FormData ? body : JSON.stringify(body)
    }),
    put: (url, body, options = {}) => apiRequest(url, {
        ...options,
        method: 'PUT',
        body: body instanceof FormData ? body : JSON.stringify(body)
    }),
    patch: (url, body, options = {}) => apiRequest(url, {
        ...options,
        method: 'PATCH',
        body: body instanceof FormData ? body : JSON.stringify(body)
    }),
    delete: (url, options = {}) => apiRequest(url, { ...options, method: 'DELETE' }),
    blob: apiBlob,
    stream: apiStream
};
