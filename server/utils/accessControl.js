import pool from '../config/db.js';
import { normalizeRole, ROLES } from './roleAccess.js';

export async function getUserAccess(userId) {
    const [[policyRows], [permissionRows], [timeRows]] = await Promise.all([
        pool.query('SELECT configured FROM user_access_policies WHERE user_id = ?', [userId]),
        pool.query('SELECT competition_id FROM user_permissions WHERE user_id = ?', [userId]),
        pool.query('SELECT competition_id, unlock_time, lock_time FROM user_competition_time_rules WHERE user_id = ?', [userId])
    ]);
    const timeRules = Object.fromEntries(timeRows.map(row => [String(row.competition_id), {
        unlockTime: row.unlock_time,
        lockTime: row.lock_time
    }]));
    return {
        configured: Boolean(policyRows[0]?.configured),
        permissions: permissionRows.map(row => Number(row.competition_id)),
        timeRules
    };
}

export async function getUsersAccess(userIds = []) {
    const ids = [...new Set(userIds.map(Number).filter(id => Number.isInteger(id) && id > 0))];
    if (!ids.length) return new Map();
    // One JSON parameter keeps large pages within D1's bound-parameter limit.
    const idList = JSON.stringify(ids);
    const [[policies], [permissions], [timeRules]] = await Promise.all([
        pool.query('SELECT user_id, configured FROM user_access_policies WHERE user_id IN (SELECT value FROM json_each(?))', [idList]),
        pool.query('SELECT user_id, competition_id FROM user_permissions WHERE user_id IN (SELECT value FROM json_each(?))', [idList]),
        pool.query('SELECT user_id, competition_id, unlock_time, lock_time FROM user_competition_time_rules WHERE user_id IN (SELECT value FROM json_each(?))', [idList])
    ]);
    const output = new Map(ids.map(id => [id, { configured: false, permissions: [], timeRules: {} }]));
    for (const row of policies) output.get(Number(row.user_id)).configured = Boolean(row.configured);
    for (const row of permissions) output.get(Number(row.user_id)).permissions.push(Number(row.competition_id));
    for (const row of timeRules) output.get(Number(row.user_id)).timeRules[String(row.competition_id)] = {
        unlockTime: row.unlock_time,
        lockTime: row.lock_time
    };
    return output;
}

/** Competition ids the user may use, or null when every card is visible (super administrator). */
export async function readAccessibleCompetitionIds(user) {
    if (normalizeRole(user?.role) === ROLES.SUPER_ADMIN) return null;
    const access = await getUserAccess(user.id);
    return new Set(access.configured ? access.permissions : []);
}

export function isTimeRuleActive(rule, now = new Date()) {
    if (!rule) return true;
    const unlockTime = rule.unlockTime ? new Date(rule.unlockTime) : null;
    const lockTime = rule.lockTime ? new Date(rule.lockTime) : null;
    if (unlockTime && !Number.isNaN(unlockTime.getTime()) && now < unlockTime) return false;
    if (lockTime && !Number.isNaN(lockTime.getTime()) && now > lockTime) return false;
    return true;
}

export async function assertCompetitionAccess(user, competitionId, { assignedStudentEntry = false, acceptedSimulation = false } = {}) {
    const [[competition]] = await pool.query(
        'SELECT id, unlock_time AS unlockTime, lock_time AS lockTime, sso_check_state AS checkState FROM competitions WHERE id = ? LIMIT 1',
        [competitionId]
    );
    if (!competition) {
        const error = new Error('竞赛不存在');
        error.status = 404;
        throw error;
    }
    const role = normalizeRole(user?.role);
    if (role !== ROLES.SUPER_ADMIN && ['new', 'testing'].includes(competition.checkState)) {
        throw Object.assign(new Error('卡片检测中'), { status: 409 });
    }
    if (role !== ROLES.SUPER_ADMIN && !isTimeRuleActive(competition)) {
        const error = new Error('该竞赛当前不在允许访问时间内');
        error.status = 403;
        throw error;
    }
    // Only a super administrator sees every card. Administrators, like teachers,
    // use the whitelist a super administrator configured for them.
    if (role === ROLES.SUPER_ADMIN) return;
    const access = await getUserAccess(user.id);
    const hasAssignment = acceptedSimulation || (role === ROLES.TEACHER && assignedStudentEntry);
    if (!hasAssignment && !access.configured) {
        const error = new Error('账号尚未配置竞赛访问权限');
        error.status = 403;
        throw error;
    }
    const numericId = Number(competitionId);
    if (!hasAssignment && !access.permissions.includes(numericId)) {
        const error = new Error('您没有访问该竞赛的权限');
        error.status = 403;
        throw error;
    }
    if (!isTimeRuleActive(access.timeRules[String(numericId)])) {
        const error = new Error('该竞赛当前不在允许访问时间内');
        error.status = 403;
        throw error;
    }
}
