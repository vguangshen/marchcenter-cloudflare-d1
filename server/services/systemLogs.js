import pool from '../config/db.js';
import { waitUntil } from '../config/runtime.js';

/**
 * Backend error log for the super administrator.
 *
 * Every 5xx API answer is recorded automatically (with the real reason that
 * the client never sees), and background work such as scheduled class
 * cleanups records its own failures and actions. Repeats of the same problem
 * fold into one open entry whose count grows; once the entry is marked as
 * handled, the next occurrence opens a new one.
 *
 * Writing a log must never break the request or job that reports it.
 */

export const LOG_LEVELS = Object.freeze(['error', 'warning', 'info']);
export const LOG_CATEGORIES = Object.freeze({
    class_cleanup: '到期清理班级',
    account_cleanup: '删除账号清理班级',
    class_delete: '删除班级',
    sso: '免密登录',
    agent: '智能体任务',
    account_api: '账号管理 API',
    auth: '登录认证',
    competition_event: '竞赛场次',
    scheduled: '定时任务',
    api: '其他接口'
});

const MAX_MESSAGE = 1000;
const MAX_STRING = 600;
const MAX_ARRAY = 20;
const MAX_DEPTH = 4;
const MAX_DETAILS_BYTES = 8000;
// Keys whose values must never reach the log.
const SECRET_KEY = /pass(word)?|secret|token|authori[sz]ation|cookie|credential|cipher|private|signature|api[-_]?key|^key$/i;
// Request fields worth keeping; everything else in a request body is dropped.
const REQUEST_FIELDS = ['competitionId', 'configId', 'method', 'loginRole', 'studentIndex', 'competitionEventId', 'eventId', 'userId'];

const RESOLVED_RETENTION_DAYS = 30;
const MAX_RETENTION_DAYS = 90;
const MAX_ROWS = 5000;

function clip(value, limit) {
    const text = String(value ?? '');
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** A copy of `value` safe to store: no secrets, bounded size. */
export function sanitizeLogDetails(value, depth = 0) {
    if (value == null || typeof value === 'boolean' || typeof value === 'number') return value ?? null;
    if (typeof value === 'string') return clip(value, MAX_STRING);
    if (value instanceof Error) {
        return sanitizeLogDetails({ name: value.name, message: value.message, code: value.code, status: value.status }, depth);
    }
    if (depth >= MAX_DEPTH) return '[…]';
    if (Array.isArray(value)) {
        const items = value.slice(0, MAX_ARRAY).map(item => sanitizeLogDetails(item, depth + 1));
        if (value.length > MAX_ARRAY) items.push(`… 另有 ${value.length - MAX_ARRAY} 项`);
        return items;
    }
    if (typeof value === 'object') {
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            if (item === undefined || typeof item === 'function') continue;
            result[key] = SECRET_KEY.test(key) ? '[已隐藏]' : sanitizeLogDetails(item, depth + 1);
        }
        return result;
    }
    return clip(String(value), MAX_STRING);
}

function serializeDetails(details) {
    if (details == null) return null;
    const text = JSON.stringify(sanitizeLogDetails(details));
    return text.length > MAX_DETAILS_BYTES ? JSON.stringify({ truncated: clip(text, MAX_DETAILS_BYTES) }) : text;
}

// Numbers, ids and quoted values vary between repeats of one problem.
function normalizeForFingerprint(message) {
    return String(message || '')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '#')
        .replace(/\d+/g, '#')
        .slice(0, 200);
}

async function fingerprintOf(parts) {
    const data = new TextEncoder().encode(parts.map(part => String(part ?? '')).join('␟'));
    const digest = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(digest)].slice(0, 16).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function positiveInt(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * Record one log entry. `key` separates otherwise identical problems that
 * should be tracked apart (for example one entry per card and class owner).
 */
export async function writeSystemLog({
    level = 'error', category = 'api', source, message, details = null, statusCode = null,
    requestId = null, user = null, competitionId = null, key = null
}) {
    try {
        const safeLevel = LOG_LEVELS.includes(level) ? level : 'error';
        const safeCategory = Object.hasOwn(LOG_CATEGORIES, category) ? category : 'api';
        const safeSource = clip(source || 'unknown', 200);
        const safeMessage = clip(String(message || '未知错误').trim() || '未知错误', MAX_MESSAGE);
        const fingerprint = await fingerprintOf([
            safeLevel, safeCategory, safeSource, normalizeForFingerprint(safeMessage), key ?? ''
        ]);
        await pool.query(
            `INSERT INTO system_logs (fingerprint, level, category, source, message, details, status_code, request_id,
                                      user_id, username, competition_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(fingerprint) WHERE resolved_at IS NULL DO UPDATE SET
                 occurrences = occurrences + 1,
                 last_seen_at = CURRENT_TIMESTAMP,
                 message = excluded.message,
                 details = excluded.details,
                 status_code = excluded.status_code,
                 request_id = excluded.request_id,
                 user_id = excluded.user_id,
                 username = excluded.username,
                 competition_id = excluded.competition_id`,
            [fingerprint, safeLevel, safeCategory, safeSource, safeMessage, serializeDetails(details),
                positiveInt(statusCode), requestId ? clip(requestId, 64) : null,
                positiveInt(user?.id), user?.username ? clip(user.username, 100) : null, positiveInt(competitionId)]
        );
    } catch (error) {
        // The log itself is unavailable (for example before its migration):
        // fall back to the Worker log only.
        console.error('[system log] write failed', error?.message || error, { source, message });
    }
}

/** Record in the background, after the response has been sent. */
export function recordSystemLog(entry) {
    waitUntil(writeSystemLog(entry));
}

const ROUTE_CATEGORIES = [
    [/^\/api\/sso\/(class|module\/init)/, 'class_delete'],
    [/^\/api\/sso(-config)?(\/|$)/, 'sso'],
    [/^\/api\/paas-v2(\/|$)/, 'agent'],
    [/^\/api\/account-management(\/|$)/, 'account_api'],
    [/^\/api\/auth(\/|$)/, 'auth'],
    [/^\/api\/competition-events(\/|$)/, 'competition_event']
];

export function categoryForRoute(route) {
    return ROUTE_CATEGORIES.find(([pattern]) => pattern.test(route))?.[1] || 'api';
}

/** The router hook: one entry for every 5xx answer. */
export function recordServerError({ req, route, requestId, status, message, error, details: extraDetails = null, key = null }) {
    const body = req?.body && typeof req.body === 'object' ? req.body : {};
    const request = {};
    for (const field of REQUEST_FIELDS) {
        if (body[field] !== undefined) request[field] = body[field];
    }
    const competitionId = positiveInt(body.competitionId)
        ?? (/^\/api\/competitions\/:id\b/.test(route) ? positiveInt(req?.params?.id) : null);
    recordSystemLog({
        level: status >= 500 && status !== 503 ? 'error' : 'warning',
        category: categoryForRoute(route),
        source: `${req?.method || 'GET'} ${route}`,
        message,
        statusCode: status,
        requestId,
        user: req?.user,
        competitionId,
        key,
        details: {
            ...(Object.keys(request).length ? { request } : {}),
            ...(Object.keys(req?.params || {}).length ? { params: req.params } : {}),
            ...(extraDetails && typeof extraDetails === 'object' ? extraDetails : {}),
            ...(error ? { error: { name: error.name, code: error.code, stack: clip(error.stack, 1500) } } : {})
        }
    });
}

function buildFilters({ level, category, status = 'open', q } = {}, alias = '') {
    const col = name => (alias ? `${alias}.${name}` : name);
    const clauses = [];
    const params = [];
    if (LOG_LEVELS.includes(level)) { clauses.push(`${col('level')} = ?`); params.push(level); }
    if (Object.hasOwn(LOG_CATEGORIES, category)) { clauses.push(`${col('category')} = ?`); params.push(category); }
    if (status === 'open') clauses.push(`${col('resolved_at')} IS NULL`);
    else if (status === 'resolved') clauses.push(`${col('resolved_at')} IS NOT NULL`);
    const keyword = String(q || '').trim().slice(0, 100);
    if (keyword) {
        const like = `%${keyword.replace(/[\\%_]/g, character => `\\${character}`)}%`;
        const searched = ['message', 'source', 'username', 'request_id'];
        clauses.push(`(${searched.map(name => `${col(name)} LIKE ? ESCAPE '\\'`).join(' OR ')})`);
        params.push(...searched.map(() => like));
    }
    return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function toEntry(row) {
    let details = null;
    if (row.details) {
        try { details = JSON.parse(row.details); } catch { details = { raw: row.details }; }
    }
    return {
        id: Number(row.id),
        level: row.level,
        category: row.category,
        categoryLabel: LOG_CATEGORIES[row.category] || row.category,
        source: row.source,
        message: row.message,
        details,
        statusCode: row.status_code == null ? null : Number(row.status_code),
        requestId: row.request_id,
        userId: row.user_id == null ? null : Number(row.user_id),
        username: row.username,
        competitionId: row.competition_id == null ? null : Number(row.competition_id),
        competitionTitle: row.competition_title || null,
        occurrences: Number(row.occurrences),
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
        resolvedAt: row.resolved_at,
        resolvedBy: row.resolved_by
    };
}

export async function listSystemLogs(filters = {}) {
    const pageSize = Math.min(100, Math.max(1, positiveInt(filters.pageSize) || 20));
    const { where, params } = buildFilters(filters, 'log');
    const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM system_logs log ${where}`, params);
    const totalPages = Math.max(1, Math.ceil(Number(total) / pageSize));
    const page = Math.min(totalPages, positiveInt(filters.page) || 1);
    const [rows] = await pool.query(
        `SELECT log.*, c.title AS competition_title FROM system_logs log
         LEFT JOIN competitions c ON c.id = log.competition_id
         ${where}
         ORDER BY log.last_seen_at DESC, log.id DESC LIMIT ? OFFSET ?`,
        [...params, pageSize, (page - 1) * pageSize]
    );
    return { items: rows.map(toEntry), total: Number(total), page, pageSize, totalPages };
}

/** Open entries by level and category, and how many are handled, for the page's counters. */
export async function summarizeSystemLogs() {
    const [rows] = await pool.query(
        `SELECT level, category, COUNT(*) AS count FROM system_logs WHERE resolved_at IS NULL GROUP BY level, category`
    );
    const [[{ resolved }]] = await pool.query('SELECT COUNT(*) AS resolved FROM system_logs WHERE resolved_at IS NOT NULL');
    const levels = { error: 0, warning: 0, info: 0 };
    const categories = {};
    for (const row of rows) {
        levels[row.level] = (levels[row.level] || 0) + Number(row.count);
        categories[row.category] = (categories[row.category] || 0) + Number(row.count);
    }
    return { open: levels, categories, resolved: Number(resolved) };
}

/** Mark entries as handled: the given ids, or everything matching the filters. */
export async function resolveSystemLogs({ ids, all = false, filters = {} }, user) {
    const resolver = clip(user?.username || 'unknown', 100);
    if (all) {
        const { where, params } = buildFilters({ ...filters, status: 'open' });
        const [result] = await pool.query(
            `UPDATE system_logs SET resolved_at = CURRENT_TIMESTAMP, resolved_by = ? ${where}`,
            [resolver, ...params]
        );
        return result.affectedRows;
    }
    const idList = [...new Set((Array.isArray(ids) ? ids : []).map(positiveInt).filter(Boolean))].slice(0, 500);
    if (!idList.length) return 0;
    const [result] = await pool.query(
        `UPDATE system_logs SET resolved_at = CURRENT_TIMESTAMP, resolved_by = ?
         WHERE resolved_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
        [resolver, JSON.stringify(idList)]
    );
    return result.affectedRows;
}

export async function deleteResolvedSystemLogs() {
    const [result] = await pool.query('DELETE FROM system_logs WHERE resolved_at IS NOT NULL');
    return result.affectedRows;
}

/** Daily: drop old handled entries, very old entries, and anything past the cap. */
export async function pruneSystemLogs() {
    await pool.batch([
        [`DELETE FROM system_logs WHERE resolved_at IS NOT NULL AND resolved_at < datetime('now', ?)`, [`-${RESOLVED_RETENTION_DAYS} days`]],
        [`DELETE FROM system_logs WHERE last_seen_at < datetime('now', ?)`, [`-${MAX_RETENTION_DAYS} days`]],
        [`DELETE FROM system_logs WHERE id NOT IN (SELECT id FROM system_logs ORDER BY last_seen_at DESC, id DESC LIMIT ?)`, [MAX_ROWS]]
    ]);
}
