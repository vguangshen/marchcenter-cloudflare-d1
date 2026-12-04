// Super-administrator impersonation ("模拟账号").
//
// A super administrator can open a session as another account to see exactly
// what that person sees. The session token is an ordinary login token for the
// target account plus an `impersonationId`, and is only honoured while the
// matching impersonation_sessions row is open, unexpired and its administrator
// is still an enabled super administrator. Every session is recorded with who
// started it, for whom, when, from where and how it ended.
import pool from '../config/db.js';
import { getJwtSecret } from '../config/env.js';
import { signToken } from './token.js';
import { normalizeRole, ROLES } from './roleAccess.js';

export const IMPERSONATION_TTL_SECONDS = 2 * 60 * 60;

// While impersonating, the administrator may look and use the site as the
// person would, but may not change the account itself: its password, email,
// profile or saved preferences.
export function isImpersonationRestricted(method, path) {
    if (method === 'GET' || method === 'HEAD') return false;
    return path === '/api/auth/change-password' || path === '/api/users/me' || path.startsWith('/api/users/me/');
}

export function impersonationError(message, status = 400, code) {
    const error = new Error(message);
    error.status = status;
    if (code) error.code = code;
    return error;
}

/** The open session behind an impersonation token, or null when it no longer applies. */
export async function readActiveImpersonation(impersonationId, targetUserId) {
    const [rows] = await pool.query(
        `SELECT s.id, s.admin_user_id, s.target_user_id, s.started_at, s.expires_at, s.ended_at,
                a.username AS admin_username, a.role AS admin_role, a.is_disabled AS admin_disabled
         FROM impersonation_sessions s JOIN users a ON a.id = s.admin_user_id
         WHERE s.id = ? LIMIT 1`,
        [String(impersonationId)]
    );
    const row = rows[0];
    if (!row || row.ended_at || Number(row.expires_at) <= Date.now()) return null;
    if (Number(row.target_user_id) !== Number(targetUserId)) return null;
    if (normalizeRole(row.admin_role) !== ROLES.SUPER_ADMIN || Number(row.admin_disabled)) return null;
    return {
        id: row.id,
        adminId: Number(row.admin_user_id),
        adminUsername: row.admin_username,
        startedAt: new Date(Number(row.started_at)).toISOString(),
        expiresAt: new Date(Number(row.expires_at)).toISOString()
    };
}

/** Opens a session as `identifier` (a username or email) for the super administrator `admin`. */
export async function startImpersonation(admin, identifier, { ip, userAgent } = {}) {
    const lookup = typeof identifier === 'string' ? identifier.trim() : '';
    if (!lookup || lookup.length > 254) throw impersonationError('请输入要模拟的用户名或邮箱');
    // Same matching as sign-in: an exact username wins, then an email; a
    // case-only match shared by two accounts is ambiguous.
    const [rows] = await pool.query(
        `SELECT id, username, role, is_disabled, password_change_recommended,
                (username = ? COLLATE BINARY) AS exact_username, (email = ? COLLATE NOCASE) AS matched_email
         FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE
         ORDER BY exact_username DESC, matched_email DESC, id LIMIT 2`,
        Array(4).fill(lookup)
    );
    if (rows.length > 1 && !rows[0].exact_username && !rows[0].matched_email) {
        throw impersonationError('有多个账号与此名称仅大小写不同，请输入准确的用户名');
    }
    const target = rows[0];
    if (!target) throw impersonationError('没有找到这个账号', 404);
    if (Number(target.id) === Number(admin.id)) throw impersonationError('不能模拟自己的账号');
    const role = normalizeRole(target.role);
    if (role === ROLES.SUPER_ADMIN) throw impersonationError('不能模拟其他超级管理员', 403);
    if (Number(target.is_disabled)) throw impersonationError('该账号已被禁用，无法登录，也无法模拟');

    const id = crypto.randomUUID();
    const startedAt = Date.now();
    const expiresAt = startedAt + IMPERSONATION_TTL_SECONDS * 1000;
    // Recheck the administrator inside the insert so a demoted or disabled
    // account cannot open a session.
    const [result] = await pool.query(
        `INSERT INTO impersonation_sessions (id, admin_user_id, target_user_id, started_at, expires_at, ip, user_agent)
         SELECT ?, a.id, ?, ?, ?, ?, ? FROM users a
         WHERE a.id = ? AND a.role = 'super_admin' AND a.is_disabled = 0`,
        [id, target.id, startedAt, expiresAt, ip || null, String(userAgent || '').slice(0, 512) || null, admin.id]
    );
    if (!result.affectedRows) throw impersonationError('需要超级管理员权限', 403);

    const token = await signToken({
        id: target.id,
        username: target.username,
        role,
        passwordChangeRecommended: Boolean(target.password_change_recommended),
        impersonationId: id,
        impersonatorId: admin.id
    }, getJwtSecret(), IMPERSONATION_TTL_SECONDS);
    return {
        token,
        targetId: target.id,
        impersonation: {
            id,
            adminId: admin.id,
            adminUsername: admin.username,
            startedAt: new Date(startedAt).toISOString(),
            expiresAt: new Date(expiresAt).toISOString()
        }
    };
}

export async function endImpersonation(impersonationId, reason) {
    await pool.query(
        'UPDATE impersonation_sessions SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL',
        [Date.now(), reason, String(impersonationId)]
    );
}

/** The administrator's latest sessions, for the "recent" list in the dialog. */
export async function readRecentImpersonations(adminId, limit = 6) {
    const [rows] = await pool.query(
        `SELECT s.id, s.started_at, s.ended_at, s.expires_at, s.end_reason,
                u.id AS user_id, u.username, u.role, u.is_disabled
         FROM impersonation_sessions s JOIN users u ON u.id = s.target_user_id
         WHERE s.admin_user_id = ? ORDER BY s.started_at DESC LIMIT ?`,
        [adminId, limit]
    );
    return rows.map(row => ({
        id: row.id,
        userId: Number(row.user_id),
        username: row.username,
        role: normalizeRole(row.role),
        disabled: Boolean(Number(row.is_disabled)),
        startedAt: new Date(Number(row.started_at)).toISOString(),
        endedAt: row.ended_at ? new Date(Number(row.ended_at)).toISOString() : null,
        endReason: row.end_reason || null
    }));
}
