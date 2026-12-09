import pool from '../config/db.js';
import { waitUntil } from '../config/runtime.js';
import { CLASS_DELETE_CARD_COLUMNS, deleteOwnerClassOnPlatform } from './platformClassDelete.js';
import { writeSystemLog } from './systemLogs.js';

/**
 * Deleting an account also deletes, through the account-management API, the
 * platform class that account owns on every Java card it actually used.
 *
 * - Who owns a class: a teacher, an administrator, or a user with no class
 *   owns the class named after them. A student's account lives in their
 *   teacher's class, which classmates still use, so deleting a student
 *   deletes nothing on the platform; the card is remembered for the teacher
 *   (platform_class_usage) and the class goes when the teacher's account is
 *   deleted or their access ends. The same is remembered whenever an account
 *   changes class or role, since the class it used is named after the owner
 *   at the time it entered the card.
 * - A student moved to another class keeps the platform account they made in
 *   the old class (each account records the class it was made in), and
 *   deleting a class deletes every account in it. So a class is held back,
 *   not deleted, while a student who moved away from it still has an account
 *   in it, here, at expiry and on the manual 删除班级; it is deleted once those
 *   students' accounts have been deleted by hand (by an administrator or
 *   their new teacher). Moving a student changes nothing on the platform.
 * - Which cards: only cards the account or its class's students entered, as
 *   recorded here, whatever the account's permissions are now. A card whose
 *   permission was later removed still had a class made; a card never
 *   entered has none. Agent tasks and other platforms have no class-delete
 *   API, so only Java cards count.
 * - When: the work is queued in the same write that deletes the account (the
 *   owner's name is kept, since the account row is gone after it), tried at
 *   once after the answer, and retried by the ten-minute cron. Only the super
 *   administrator's system log hears about it; the person who deleted the
 *   account is not shown anything.
 */

const MAX_DELETIONS_PER_RUN = 20;
const MAX_ATTEMPTS = 12;
// A run that died mid-delete leaves its row "running"; take it over after this.
const STALE_RUN = '-10 minutes';
// Retry a failure at most once per cron run, whoever starts the run.
const RETRY_AFTER = '-9 minutes';

const USED_CARDS = `
    SELECT user_id, competition_id FROM user_workflow_status
    UNION SELECT user_id, competition_id FROM user_platform_account_status
    UNION SELECT user_id, competition_id FROM user_competition_student_accounts`;

const IDS = 'SELECT value FROM json_each(?)';

/**
 * Usernames (joined with "、") of living accounts whose platform account on
 * `card` was made in the class of the owner named `ownerName`, but who now
 * belong to a class with another owner. Deleting that class would delete
 * their accounts. Null when there are none.
 */
export const MOVED_MEMBERS = (ownerName, card) => `(
    SELECT group_concat(username, '、') FROM (
        SELECT DISTINCT moved.username
        FROM user_platform_account_status account
        JOIN users moved ON moved.id = account.user_id
        LEFT JOIN classes moved_class ON moved_class.id = moved.class_id
        LEFT JOIN users moved_teacher ON moved_teacher.id = moved_class.teacher_user_id
        WHERE account.competition_id = ${card}
          AND account.class_owner_username = ${ownerName} COLLATE NOCASE
          AND COALESCE(moved_teacher.username, moved.username) != ${ownerName} COLLATE NOCASE
        ORDER BY moved.username))`;

/**
 * A statement that remembers, for the owner of each account's current class
 * (its teacher, or the account itself), the Java cards the account used.
 * Run it before an account changes class or role, and before it is deleted.
 */
export function rememberClassUsage(userIds) {
    return [`INSERT OR IGNORE INTO platform_class_usage (owner_user_id, competition_id, member_user_id)
      SELECT DISTINCT COALESCE(own.teacher_user_id, u.id), used.competition_id, u.id
      FROM users u
      LEFT JOIN classes own ON own.id = u.class_id
      JOIN (${USED_CARDS}) used ON used.user_id = u.id
      JOIN competitions c ON c.id = used.competition_id AND c.sso_method = 'java'
      WHERE u.id IN (${IDS}) AND u.role != 'super_admin'`, [JSON.stringify(userIds.map(Number))]];
}

/**
 * Statements to run in the same batch as the account deletion, before the
 * accounts' own rows are deleted: they read what those rows recorded.
 */
export function queueAccountClassDeletions(userIds, actor) {
    const ids = JSON.stringify(userIds.map(Number));
    return [
        // Every card each account used is remembered for the owner of its
        // class: a student's for the teacher, anyone else's for themselves.
        rememberClassUsage(userIds),
        // Owners: queue their class on every Java card remembered for them or
        // used by an account still in their class. A remembered card counts
        // even if the account is a student now: that class bears its name.
        [`INSERT INTO platform_class_deletions (competition_id, owner_user_id, owner_username, owner_role, requested_by, requested_by_username)
          SELECT DISTINCT c.id, u.id, u.username, u.role, ?, ?
          FROM users u
          JOIN (
              SELECT owner_user_id AS user_id, competition_id FROM platform_class_usage
              UNION SELECT own.teacher_user_id, member_used.competition_id
                    FROM classes own
                    JOIN users member ON member.class_id = own.id
                    JOIN (${USED_CARDS}) member_used ON member_used.user_id = member.id
          ) used ON used.user_id = u.id
          JOIN competitions c ON c.id = used.competition_id AND c.sso_method = 'java'
          WHERE u.id IN (${IDS}) AND u.role != 'super_admin'
          ON CONFLICT(competition_id, owner_username) DO UPDATE SET
              owner_user_id = excluded.owner_user_id, owner_role = excluded.owner_role, requested_by = excluded.requested_by,
              requested_by_username = excluded.requested_by_username,
              status = 'pending', attempts = 0, last_error = NULL, updated_at = CURRENT_TIMESTAMP`,
        [actor?.id ?? null, actor?.username ?? null, ids]]
    ];
}

// Students outside the owner's class whose readiness on the card is cleared
// when the class goes: a student moved before moves were remembered may have
// had their account in it. They are synced again on their next entry, which
// rebuilds a missing account; for everyone else that is one harmless sync.
const STUDENTS_OUTSIDE = `user_id IN (
    SELECT student.id FROM users student
    LEFT JOIN classes student_class ON student_class.id = student.class_id
    WHERE student.role = 'student' AND COALESCE(student_class.teacher_user_id, student.id) != ?)`;

/** Statements for once an owner's class on a card has been deleted, or given up on. */
export function forgetClass(ownerId, competitionId) {
    return [
        [`DELETE FROM user_platform_account_status WHERE competition_id = ? AND ${STUDENTS_OUTSIDE}`, [competitionId, ownerId]],
        [`DELETE FROM user_competition_expert_student_bindings WHERE competition_id = ? AND ${STUDENTS_OUTSIDE}`, [competitionId, ownerId]],
        ['DELETE FROM platform_class_usage WHERE owner_user_id = ? AND competition_id = ?', [ownerId, competitionId]]
    ];
}

/**
 * The statement for an account about to change class or role: the cards it
 * used are remembered for its current class's owner, because its platform
 * accounts stay in that class.
 */
export function leaveClass(userId) {
    return [rememberClassUsage([userId])];
}

/** Start on the queued deletions once the answer has gone out. */
export function startAccountClassDeletions() {
    waitUntil(runAccountClassDeletions().catch(error => writeSystemLog({
        level: 'error', category: 'account_cleanup', source: '删除账号后清理班级',
        message: `清理已删除账号的班级时出错：${error?.message || error}`, details: { error }
    })));
}

async function claim(row) {
    const [result] = await pool.query(
        `UPDATE platform_class_deletions SET status = 'running', updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = ? AND updated_at = ?`,
        [row.id, row.status, row.updatedAt]
    );
    return Number(result?.affectedRows || 0) === 1;
}

function logContext(row) {
    return {
        category: 'account_cleanup',
        source: '删除账号后清理班级',
        competitionId: row.cardId ? row.competitionId : null,
        key: `account:${row.competitionId}:${row.ownerUsername}`
    };
}

function baseDetails(row) {
    return {
        owner: row.ownerUsername,
        ownerRole: row.ownerRole,
        deletedBy: row.requestedByUsername,
        competitionId: row.competitionId,
        queuedAt: row.createdAt
    };
}

async function finish(row) {
    await pool.batch([
        ['DELETE FROM platform_class_deletions WHERE id = ?', [row.id]],
        ...(row.ownerUserId ? forgetClass(row.ownerUserId, row.competitionId) : [])
    ]);
}

async function hold(row) {
    if (row.status === 'held') return;
    await pool.query("UPDATE platform_class_deletions SET status = 'held', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [row.id]);
    await writeSystemLog({
        level: 'info',
        message: `已删除账号 ${row.ownerUsername} 的班级暂不删除：已调到其他班级的学生 ${row.heldBy} 的平台账号还在这个班级里`,
        details: {
            ...baseDetails(row),
            movedStudents: row.heldBy,
            nextStep: '这些学生的账号被管理员或新教师删除后，班级会自动删除'
        },
        ...logContext(row)
    });
}

/** Why a queued class cannot be deleted at all, if so; retrying would not help. */
function blocked(row) {
    if (!row.cardId) return '卡片已被删除，无法再连接它的平台';
    if (row.ssoMethod !== 'java') return '卡片已不再是 Java 平台，班级删除只支持 Java 平台';
    let mapping = null;
    try {
        mapping = row.classDeleteMapping ? JSON.parse(row.classDeleteMapping) : null;
    } catch { /* treated as missing */ }
    if (!mapping?.enabled) return '卡片未开启班级删除映射';
    // The class name comes from the username, so it may now be the new account's class.
    if (Number(row.nameReused)) return '该用户名已被新账号使用，为免误删新账号的班级，没有自动删除';
    return null;
}

async function deleteOne(row) {
    const reason = blocked(row);
    if (reason) {
        await finish(row);
        await writeSystemLog({
            level: 'warning',
            message: `已删除账号 ${row.ownerUsername} 的班级未能清理：${reason}`,
            details: { ...baseDetails(row), reason, nextStep: '不会自动重试，请到平台上手动删除该班级' },
            ...logContext(row)
        });
        return 'skipped';
    }
    try {
        const outcome = await deleteOwnerClassOnPlatform(row, { username: row.ownerUsername });
        await finish(row);
        await writeSystemLog({
            level: 'info',
            message: outcome.deleted
                ? `已删除账号 ${row.ownerUsername} 的班级 ${outcome.className}`
                : `已删除账号 ${row.ownerUsername} 的班级 ${outcome.className} 在平台上已不存在`,
            details: { ...baseDetails(row), className: outcome.className, deletedRows: outcome.deletedRows },
            ...logContext(row)
        });
        return 'deleted';
    } catch (error) {
        const attempts = Number(row.attempts || 0) + 1;
        const message = String(error?.message || error).slice(0, 500);
        await pool.query(
            `UPDATE platform_class_deletions SET status = 'failed', attempts = ?, last_error = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [attempts, message, row.id]
        );
        await writeSystemLog({
            level: 'error',
            message: `删除已删除账号 ${row.ownerUsername} 的班级失败：${message}`,
            details: {
                ...baseDetails(row),
                attempts,
                maxAttempts: MAX_ATTEMPTS,
                nextStep: attempts < MAX_ATTEMPTS ? '10 分钟后自动重试' : '已达重试上限，请检查账号管理 API 后到平台上手动删除该班级',
                error
            },
            ...logContext(row)
        });
        return 'failed';
    }
}

/**
 * Work through queued class deletions: new ones first, then retries of ones
 * that failed, then any a dead run left behind.
 */
export async function runAccountClassDeletions({ limit = MAX_DELETIONS_PER_RUN } = {}) {
    const [rows] = await pool.query(
        `SELECT d.id, d.competition_id AS competitionId, d.owner_username AS ownerUsername, d.owner_role AS ownerRole,
                d.requested_by_username AS requestedByUsername, d.status, d.attempts, d.created_at AS createdAt,
                d.updated_at AS updatedAt, d.owner_user_id AS ownerUserId, c.id AS cardId, ${CLASS_DELETE_CARD_COLUMNS},
                ${MOVED_MEMBERS('d.owner_username', 'd.competition_id')} AS heldBy,
                EXISTS (SELECT 1 FROM users WHERE username = d.owner_username COLLATE NOCASE) AS nameReused
         FROM platform_class_deletions d
         LEFT JOIN competitions c ON c.id = d.competition_id
         WHERE d.status IN ('pending', 'held')
            OR (d.status = 'failed' AND d.attempts < ? AND d.updated_at < datetime('now', '${RETRY_AFTER}'))
            OR (d.status = 'running' AND d.updated_at < datetime('now', '${STALE_RUN}'))
         ORDER BY CASE d.status WHEN 'pending' THEN 0 WHEN 'held' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, d.id`,
        [MAX_ATTEMPTS]
    );
    const summary = { deleted: 0, failed: 0, skipped: 0, held: 0 };
    let started = 0;
    for (const row of rows) {
        if (row.heldBy && row.cardId) {
            await hold(row);
            summary.held += 1;
            continue;
        }
        if (started >= limit) break;
        if (!await claim(row)) continue;
        started += 1;
        summary[await deleteOne(row)] += 1;
    }
    return summary;
}

/** Drop deletions that gave up long ago; their failure stays in the system log. */
export async function pruneAccountClassDeletions() {
    await pool.query(
        `DELETE FROM platform_class_deletions
         WHERE status = 'failed' AND attempts >= ? AND updated_at < datetime('now', '-90 days')`,
        [MAX_ATTEMPTS]
    );
}
