import pool from '../config/db.js';
import { normalizeRole, ROLES } from './roleAccess.js';

/**
 * Group membership: a teacher belongs to whoever created it (recorded on its
 * class as `created_by`), and a student belongs to its class's group. A group
 * owned by an administrator is that administrator's group; any other owner
 * means the account sits directly under the super administrator.
 *
 * SQL for the group owner of the account aliased `u` (null without a class).
 */
export const GROUP_OWNER_SQL = '(SELECT owner_class.created_by FROM classes owner_class WHERE owner_class.id = u.class_id)';

// Teachers and students (alias `u`) whose group belongs to administrator `?`.
export const IN_ADMIN_GROUP_SQL = "(u.role IN ('teacher', 'student') AND u.class_id IN (SELECT id FROM classes WHERE created_by = ?))";

/** Accounts (alias `u`) an organiser may invite to a race: an administrator only its own group. */
export function raceInviteScope(user) {
    return normalizeRole(user.role) === ROLES.SUPER_ADMIN ? { sql: '1', params: [] } : { sql: IN_ADMIN_GROUP_SQL, params: [user.id] };
}

/**
 * Whether `actor` may see or manage `target` beyond the role hierarchy:
 * a teacher only its own students, an administrator only the teachers it
 * created and their students. `target.group_owner_id` must be loaded for
 * administrator actors.
 */
export function canSeeUserInClass(actor, target) {
    const actorRole = normalizeRole(actor?.role);
    if (Number(actor?.id) === Number(target?.id)) return true;
    const targetRole = normalizeRole(target?.role);
    if (actorRole === ROLES.TEACHER) {
        return targetRole === ROLES.STUDENT &&
            actor?.class_id != null && Number(actor.class_id) === Number(target.class_id);
    }
    if (actorRole === ROLES.ADMIN) {
        return [ROLES.TEACHER, ROLES.STUDENT].includes(targetRole) &&
            target?.group_owner_id != null && Number(target.group_owner_id) === Number(actor.id);
    }
    return true;
}

export async function getActorWithClass(actor) {
    const [rows] = await pool.query('SELECT id, username, role, class_id FROM users WHERE id = ? LIMIT 1', [actor.id]);
    return rows[0] ? { ...rows[0], role: normalizeRole(rows[0].role) } : null;
}

/** Whether a class belongs to the administrator's group (it created that class's teacher). */
export async function isClassInAdminGroup(adminId, classId) {
    const [[row]] = await pool.query('SELECT 1 AS ok FROM classes WHERE id = ? AND created_by = ? LIMIT 1', [classId, adminId]);
    return Boolean(row);
}
