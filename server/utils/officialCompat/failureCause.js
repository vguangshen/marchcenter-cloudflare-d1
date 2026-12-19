// Turns a failed platform launch into a cause the user can act on.
//
// Every platform call runs from MCGo's server, never from the user's browser,
// so a failure here is the competition platform's side (or its configuration)
// and the user's own network is fine. Only a connection to MCGo itself that
// drops mid-launch is the user's side; the route reports that one separately.

export const FAILURE_SIDES = Object.freeze({
    platform: '对方平台',
    config: '平台配置',
    client: '用户网络'
});

const NOT_YOURS = '这不是你的网络问题，请稍后再试';

const CAUSES = Object.freeze({
    platform_unreachable: {
        side: 'platform', status: 502, title: '竞赛平台连接失败',
        message: () => `连不上竞赛平台服务器，对方可能暂时宕机或正在维护。${NOT_YOURS}。`
    },
    platform_timeout: {
        side: 'platform', status: 504, title: '竞赛平台响应超时',
        message: () => `竞赛平台长时间没有响应，对方服务器可能较忙。${NOT_YOURS}。`
    },
    platform_error: {
        side: 'platform', status: 502, title: '竞赛平台服务器出错',
        // The fault text is server exception detail (SQL, logins, hosts): it
        // goes to the log, never to the student.
        message: ({ httpStatus }) => `竞赛平台服务器出错了${httpStatus ? `（HTTP ${httpStatus}）` : ''}。${NOT_YOURS}；一直出现请联系管理员。`
    },
    platform_bad_response: {
        side: 'platform', status: 502, title: '竞赛平台返回异常内容',
        message: () => `竞赛平台返回了无法识别的内容。${NOT_YOURS}；一直出现请联系管理员。`
    },
    platform_rejected: {
        side: 'platform', status: 502, title: '竞赛平台拒绝请求',
        message: ({ platformMessage }) => (platformMessage
            ? `竞赛平台拒绝了这次登录：${platformMessage}`
            : '竞赛平台拒绝了这次登录，对方没有说明原因。请稍后再试，一直出现请联系管理员。')
    },
    platform_credentials: {
        side: 'platform', status: 502, title: '竞赛平台拒绝接口凭证',
        message: ({ platformMessage }) => `竞赛平台拒绝了 MCGo 的接口凭证${platformMessage ? `（${platformMessage}）` : ''}，请联系管理员检查这张卡片的平台接口配置。`
    },
    platform_token_expired: {
        side: 'platform', status: 502, title: '竞赛平台令牌反复失效',
        message: () => `竞赛平台连续三次判定 MCGo 的接口令牌失效。${NOT_YOURS}；一直出现请联系管理员检查平台接口配置。`
    },
    platform_config: {
        side: 'config', status: 500, title: '平台配置有误',
        message: () => '这张卡片的平台配置不完整或有误，请联系管理员检查。'
    },
    // A platform-layer error nobody has classified yet: say so plainly instead
    // of the internal "official-compat" wording, and keep the code for support.
    // The whole launch ran out of time: the platform is the usual reason, but
    // the same deadline also covers MCGo's own waits, so no side is named.
    launch_timeout: {
        side: null, status: 504, title: '进入平台超时',
        message: () => '进入平台超时，竞赛平台或 MCGo 处理较慢。这不是你的网络问题，请稍后再试。'
    },
    platform_unknown: {
        side: null, status: 500, title: '平台登录未知错误',
        message: ({ code }) => `进入平台失败${code ? `（错误代码 ${code}）` : ''}，请稍后再试；一直出现请联系管理员。`
    }
});

const CODE_CAUSES = new Map(Object.entries({
    platform_unreachable: [
        'OFFICIAL_SOAP_TRANSPORT_ERROR', 'OFFICIAL_JAVA_TRANSPORT_ERROR', 'PAAS_V2_TRANSPORT_ERROR'
    ],
    platform_timeout: [
        'OFFICIAL_JAVA_TIMEOUT', 'OFFICIAL_MODULE_INIT_TIMEOUT', 'PAAS_V2_TIMEOUT'
    ],
    launch_timeout: ['sso_timeout'],
    platform_error: [
        'OFFICIAL_SOAP_HTTP_ERROR', 'OFFICIAL_JAVA_HTTP_ERROR', 'PAAS_V2_TOKEN_HTTP_FAILURE',
        'PAAS_V2_TASK_HTTP_FAILURE', 'PAAS_V2_RESET_HTTP_FAILURE',
        // A SOAP Fault is the platform's own server exception (usually HTTP 500).
        'OFFICIAL_SOAP_FAULT'
    ],
    platform_token_expired: ['OFFICIAL_JUMP_TOKEN_EXHAUSTED'],
    platform_bad_response: [
        'OFFICIAL_JAVA_EMPTY_RESPONSE', 'OFFICIAL_JAVA_RESULT_INVALID', 'OFFICIAL_JAVA_TOKEN_EMPTY_RESPONSE',
        'OFFICIAL_JAVA_RESPONSE_TOO_LARGE', 'OFFICIAL_JAVA_DATA_NULL', 'OFFICIAL_JAVA_DATA_MISSING',
        'OFFICIAL_JAVA_TICKET_DATA_TYPE', 'OFFICIAL_JAVA_TOKEN_DATA_TYPE', 'OFFICIAL_JAVA_TEACHER_DATA_TYPE',
        'OFFICIAL_JAVA_RESPONSE_ERROR', 'OFFICIAL_SOAP_RESPONSE_TOO_LARGE',
        'OFFICIAL_SOAP_UNKNOWN_STRUCTURE', 'OFFICIAL_SOAP_RESULT_MISSING', 'OFFICIAL_SOAP_RESULT_INVALID_JSON',
        'OFFICIAL_SOAP_RESULT_EMPTY', 'OFFICIAL_SOAP_RESPONSE_ERROR', 'OFFICIAL_RESULT_PARSE_ERROR',
        'OFFICIAL_RESULT_SHAPE_ERROR', 'OFFICIAL_RESPONSE_PARSE_ERROR', 'OFFICIAL_JUMP_DATA_MISSING',
        'PAAS_V2_RESPONSE_EMPTY', 'PAAS_V2_RESPONSE_JSON_ERROR', 'PAAS_V2_TASK_DATA_INVALID',
        'PAAS_V2_TASK_STATE_INVALID'
    ],
    platform_rejected: [
        'OFFICIAL_JUMP_RESULT_FAILURE', 'OFFICIAL_JAVA_USER_SYNC_FAILURE', 'OFFICIAL_MODULE_INIT_FAILED',
        'OFFICIAL_COMPETITION_CLASS_PREPARATION_FAILED', 'OFFICIAL_STUDENT_DELETE_FAILED',
        'PAAS_V2_TASK_RESULT_FAILURE', 'PAAS_V2_RESET_RESULT_FAILURE', 'PAAS_V2_TASK_TOKEN_EXPIRED',
        'OFFICIAL_MODULE_INIT_TOKEN_EXHAUSTED', 'OFFICIAL_STUDENT_DELETE_TOKEN_EXHAUSTED'
    ],
    platform_credentials: [
        'OFFICIAL_JAVA_TOKEN_RESULT_FAILURE', 'PAAS_V2_TOKEN_RESULT_FAILURE'
    ],
    platform_config: [
        'OFFICIAL_CREDENTIALS_REQUIRED', 'OFFICIAL_JAVA_CREDENTIALS_REQUIRED', 'OFFICIAL_BASE_URL_UNSUPPORTED',
        'OFFICIAL_HTTP_NOT_ALLOWED', 'OFFICIAL_TRANSPORT_TARGET_REJECTED', 'OFFICIAL_TRANSPORT_HOST_REJECTED',
        'OFFICIAL_TRANSPORT_REDIRECT_REJECTED', 'OFFICIAL_JUMP_CONFIG_ERROR', 'OFFICIAL_JUMP_PARAMETER_REQUIRED',
        'OFFICIAL_JUMP_PARAMETER_INVALID', 'OFFICIAL_JUMP_NOT_IMPLEMENTED',
        'OFFICIAL_ADAPTER_METHOD_NOT_IMPLEMENTED', 'OFFICIAL_ADAPTER_METHOD_NOT_ALLOWED', 'OFFICIAL_ADAPTER_PARAMETER_ERROR',
        'OFFICIAL_SOAP_ENDPOINT_UNSUPPORTED', 'OFFICIAL_SOAP_SCHEMA_ERROR', 'OFFICIAL_URL_BUILD_ERROR',
        'OFFICIAL_JUMP_LONG_UNSAFE', 'OFFICIAL_JUMP_LONG_OUT_OF_RANGE', 'OFFICIAL_COMPETITION_CLASS_INVALID',
        'OFFICIAL_COMPETITION_CLASS_UNSUPPORTED'
    ]
}).flatMap(([cause, codes]) => codes.map(code => [code, cause])));

// Workers' and Node's fetch throw a bare TypeError with one of these messages
// when the remote host cannot be reached. Anchored, so MCGo's own bugs
// ("Cannot read properties of undefined (reading 'socket')") never match.
const NETWORK_TYPE_ERROR = /^(?:fetch failed|failed to fetch|network (?:connection lost|error)|connection (?:refused|reset|closed)|socket hang up|getaddrinfo|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)/i;
// A transport failure that was really the wait running out.
const TIMEOUT_TEXT = /超时|timed? ?out/i;
// Cloudflare's own answers when it cannot reach or hear back from the origin.
const CLOUDFLARE_UNREACHABLE = new Set([521, 522, 523, 525, 526, 530]);
const CLOUDFLARE_TIMEOUT = new Set([524]);
const PLATFORM_LAYER_CODE = /^(?:OFFICIAL_|PAAS_V2_)/;
const MAX_PLATFORM_MESSAGE = 300;
const MAX_PLATFORM_DETAIL = 2000;
const DETAIL_CAUSES = new Set(['platform_rejected', 'platform_credentials', 'platform_error', 'platform_bad_response']);
const MESSAGE_CAUSES = new Set(['platform_rejected', 'platform_credentials', 'platform_error']);
const HTTP_STATUS_ERRORS = new Set(['OFFICIAL_SOAP_HTTP_ERROR', 'OFFICIAL_JAVA_HTTP_ERROR']);

function chainOf(error) {
    const chain = [];
    for (let current = error; current && typeof current === 'object' && chain.length < 8; current = current.cause) {
        if (chain.includes(current)) break;
        chain.push(current);
    }
    return chain;
}

function detailsOf(error) {
    return error?.details && typeof error.details === 'object' ? error.details : {};
}

function decodeIfEncoded(text) {
    if (!/%[0-9A-Fa-f]{2}/.test(text)) return text;
    try { return decodeURIComponent(text.replace(/\+/g, ' ')); } catch { return text; }
}

/** The platform's own reason, cleaned for display: one line, secrets masked, short. */
export function cleanPlatformMessage(value) {
    if (typeof value !== 'string') return null;
    const text = decodeIfEncoded(value)
        .replace(/<[^>]*>/g, ' ')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .replace(
            /((?:password|pwd|token|authorization|credential|secret|密码|令牌|授权|密钥)\s*(?:["']?\s*[:=：]\s*["']?))[^,;，；\s<>"']+/gi,
            '$1[已隐藏]'
        );
    if (!text) return null;
    return text.length > MAX_PLATFORM_MESSAGE ? `${text.slice(0, MAX_PLATFORM_MESSAGE)}…` : text;
}

/** The platform's full text for the log: one line, unmasked, up to 2000 chars. */
export function platformDetailText(value) {
    let text = value;
    if (text !== null && typeof text === 'object') {
        try { text = JSON.stringify(text); } catch { return null; }
    }
    if (typeof text !== 'string') return null;
    const line = text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!line) return null;
    return line.length > MAX_PLATFORM_DETAIL ? `${line.slice(0, MAX_PLATFORM_DETAIL)}…` : line;
}

// A raw reply's `data` can be a login ticket or token (Java tokenInfo,
// trainingExamPaper): never keep it, even in the log.
function withoutData(raw) {
    let parsed = raw;
    if (typeof raw === 'string') {
        try { parsed = JSON.parse(raw); } catch { return raw; }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.hasOwn(parsed, 'data')) return raw;
    const rest = { ...parsed };
    delete rest.data;
    return rest;
}

// The platform's own reason as it wrote it.
function platformReasonOf(link) {
    const details = detailsOf(link);
    if (typeof details.resultMessage === 'string' && details.resultMessage) return details.resultMessage;
    // These carry the platform's reason as their own words.
    if (link.code === 'OFFICIAL_JAVA_USER_SYNC_FAILURE') return link.message;
    if (link.code === 'OFFICIAL_SOAP_FAULT') return link.faultString || null;
    return null;
}

function causeKeyOf(error) {
    // Deepest known code wins: "token retries exhausted" says less than the
    // transport failure or platform refusal underneath it.
    const chain = chainOf(error);
    for (let index = chain.length - 1; index >= 0; index -= 1) {
        const link = chain[index];
        const key = CODE_CAUSES.get(link.code);
        if (key === 'platform_unreachable' && (detailsOf(link).timedOut === true
            || chain.slice(index).some(inner => inner.name === 'TimeoutError' || TIMEOUT_TEXT.test(String(inner.message || ''))))) {
            return { key: 'platform_timeout', link };
        }
        if (key) return { key, link };
        if (link.name === 'TypeError' && NETWORK_TYPE_ERROR.test(String(link.message || ''))) {
            return { key: 'platform_unreachable', link };
        }
        if (link.name === 'TimeoutError') return { key: 'platform_timeout', link };
    }
    const coded = [...chain].reverse().find(link => PLATFORM_LAYER_CODE.test(String(link.code || '')));
    return coded ? { key: 'platform_unknown', link: coded } : null;
}

// Deepest first: the wrapper copies the adapter's code but not its words.
function firstOf(chain, read) {
    for (const link of [...chain].reverse()) {
        const value = read(link);
        if (value !== null && value !== undefined && value !== '') return value;
    }
    return null;
}

/**
 * Describe a platform launch failure, or return null when the error is not a
 * platform failure (an access check, a lock conflict, a validation message):
 * those already say what happened in their own words.
 */
export function describePlatformFailure(error) {
    const found = causeKeyOf(error);
    if (!found) return null;
    const chain = chainOf(error);
    let key = found.key;
    const httpStatus = key === 'platform_error' ? firstOf(chain, link => {
        // Only the platform's HTTP status; config errors carry MCGo's own 400.
        const value = Number(detailsOf(link).httpStatus
            ?? (HTTP_STATUS_ERRORS.has(link.code) ? link.status : null));
        return Number.isInteger(value) && value >= 400 && value <= 599 ? value : null;
    }) : null;
    if (CLOUDFLARE_UNREACHABLE.has(httpStatus)) key = 'platform_unreachable';
    if (CLOUDFLARE_TIMEOUT.has(httpStatus)) key = 'platform_timeout';
    const cause = CAUSES[key];
    const reason = DETAIL_CAUSES.has(key) ? firstOf(chain, platformReasonOf) : null;
    const platformMessage = MESSAGE_CAUSES.has(key) ? cleanPlatformMessage(reason) : null;
    // Log-only: the platform's whole answer, unmasked. Routes must never put
    // it in a response body; users see platformMessage (masked) at most.
    const platformDetail = DETAIL_CAUSES.has(key)
        ? platformDetailText(reason !== null ? decodeIfEncoded(reason)
            : withoutData(firstOf(chain, link => detailsOf(link).raw ?? link.raw ?? null)))
        : null;
    const code = found.link.code || error?.code || null;
    const operationName = firstOf(chain, link => link.operationName || detailsOf(link).operationName || null);
    const targetHost = firstOf(chain, link => detailsOf(link).targetHost || null);
    return {
        cause: key,
        side: cause.side,
        ...(cause.side ? { sideLabel: FAILURE_SIDES[cause.side] } : {}),
        status: cause.status,
        title: cause.title,
        message: cause.message({ httpStatus, platformMessage, code }),
        code,
        ...(httpStatus ? { httpStatus } : {}),
        ...(platformMessage ? { platformMessage } : {}),
        ...(platformDetail ? { platformDetail } : {}),
        ...(typeof operationName === 'string' ? { operationName: operationName.slice(0, 80) } : {}),
        ...(typeof targetHost === 'string' ? { targetHost: targetHost.slice(0, 200) } : {})
    };
}
