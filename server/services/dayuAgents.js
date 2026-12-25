import { getEnv } from '../config/runtime.js';
import { parseCatalogPayload } from '../utils/paasV2Catalog.js';

const DAYU_LOGIN_ENDPOINT = 'https://dayu.itmc.org.cn/prod-api/auth/login';
export const DAYU_HOT_INDEX_ENDPOINT = 'https://dayu.itmc.org.cn/prod-api/agent/explore/getHotIndex';

const failure = (message, status = 502) => Object.assign(new Error(message), { status, dayu: true });
const reason = payload => typeof payload?.msg === 'string' && payload.msg.trim() ? '：' + payload.msg.trim().slice(0, 100) : '';

function credentials() {
    // Keep credentials paired, even during a partial configuration change.
    const username = String(getEnv('DAYU_COVER_USERNAME', '')).trim();
    const password = String(getEnv('DAYU_COVER_PASSWORD', ''));
    if (username && password) return { username, password };
    if (getEnv('PAAS_V2_COVER_ADMIN_ENABLED', 'true') === 'false') return null;
    const fallback = {
        username: String(getEnv('PAAS_V2_COVER_ADMIN_USERNAME', '')).trim(),
        password: String(getEnv('PAAS_V2_COVER_ADMIN_PASSWORD', ''))
    };
    return fallback.username && fallback.password ? fallback : null;
}

async function post(url, body, headers, signal, action) {
    signal.throwIfAborted();
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal
    });
    if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw failure(action + '：HTTP ' + response.status);
    }
    const text = await response.text();
    // Agent ids exceed the safe integer range, so they are read as text.
    try { return parseCatalogPayload(text); }
    catch { throw failure(action + '：返回格式无效'); }
}

export async function loginDayu(signal) {
    const account = credentials();
    if (!account) throw failure('尚未配置大渔平台账号，无法读取官方智能体', 409);
    const payload = await post(DAYU_LOGIN_ENDPOINT, account, {}, signal, '大渔平台登录失败');
    const token = payload.data?.access_token;
    if (!token) throw failure('大渔平台登录失败' + (reason(payload) || '，请核对已配置的账号'));
    return token;
}

/** Every agent of the official square, newest first. */
export async function fetchDayuAgents(token, signal, { maxPages = 40 } = {}) {
    const agents = [];
    for (let page = 0; page < maxPages; page += 1) {
        const payload = await post(DAYU_HOT_INDEX_ENDPOINT, {
            page, size: 9999, keyword: '', type: 2, hotListCondition: 'releaseTime', sortBy: 'score:desc', score: 0, positions: ''
        }, { Authorization: 'Bearer ' + token }, signal, '官方智能体列表读取失败');
        const content = payload.data?.content;
        if (!Array.isArray(content)) throw failure('官方智能体列表读取失败' + (reason(payload) || '：返回格式无效'));
        agents.push(...content);
        // The platform may cap the page size below the one asked for.
        if (!content.length || !(agents.length < Number(payload.data.totalElements))) break;
    }
    return agents;
}
