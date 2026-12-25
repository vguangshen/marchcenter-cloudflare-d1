import pool from '../config/db.js';
import { getEnv } from '../config/runtime.js';
import { decodeStoredConfig, encodeStoredConfig } from '../utils/configSecrets.js';
import { parseCatalogPayload } from '../utils/paasV2Catalog.js';

const DAYU_LOGIN_ENDPOINT = 'https://dayu.itmc.org.cn/prod-api/auth/login';
export const DAYU_HOT_INDEX_ENDPOINT = 'https://dayu.itmc.org.cn/prod-api/agent/explore/getHotIndex';

const ACCOUNT_KEY = 'dayu_account';

const failure = (message, status = 502, code) => Object.assign(new Error(message), { status, code, dayu: true });
const reason = payload => typeof payload?.msg === 'string' && payload.msg.trim() ? '：' + payload.msg.trim().slice(0, 100) : '';

/** The account saved by a super administrator, or null. Its password is encrypted at rest. */
export async function savedDayuAccount() {
    const [[row]] = await pool.query('SELECT config_value FROM system_configs WHERE config_key = ?', [ACCOUNT_KEY]);
    if (!row) return null;
    try {
        const { username, password } = decodeStoredConfig(row.config_value);
        if (username && password) return { username, password };
    } catch { /* The encryption key changed: the account has to be entered again. */ }
    throw failure('已保存的大渔账号无法读取，请重新填写', 409, 'dayu_account');
}

export async function saveDayuAccount(account) {
    await pool.query(`INSERT INTO system_configs (config_key, config_value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(config_key) DO UPDATE SET config_value = excluded.config_value, updated_at = CURRENT_TIMESTAMP`,
    [ACCOUNT_KEY, JSON.stringify(encodeStoredConfig(account))]);
}

export async function clearDayuAccount() {
    await pool.query('DELETE FROM system_configs WHERE config_key = ?', [ACCOUNT_KEY]);
}

function deployedAccount() {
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
    const offline = error => { throw signal.aborted ? error : failure('无法连接大渔平台，请稍后重试'); };
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal
    }).catch(offline);
    if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw failure(action + '：HTTP ' + response.status);
    }
    const text = await response.text().catch(offline);
    // Agent ids exceed the safe integer range, so they are read as text.
    try { return parseCatalogPayload(text); }
    catch { throw failure(action + '：返回格式无效'); }
}

export async function loginDayu(signal, account) {
    account ||= await savedDayuAccount() || deployedAccount();
    if (!account) throw failure('尚未配置大渔平台账号，请先填写账号和密码', 409, 'dayu_account');
    const payload = await post(DAYU_LOGIN_ENDPOINT, account, {}, signal, '大渔平台登录失败');
    const token = payload.data?.access_token;
    if (!token) throw failure('大渔平台登录失败' + (reason(payload) || '，请核对账号和密码'), 502, 'dayu_account');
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
