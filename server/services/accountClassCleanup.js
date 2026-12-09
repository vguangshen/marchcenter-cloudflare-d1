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
 * - A class is always deleted whole, with every account in it. A student
 *   moved to another class belongs to the new class: the move clears their
 *   account records here, so their next entry syncs them into the new class,
 *   and when an old class of theirs is deleted, the records of every account
 *   made in it are cleared again, so a deleted account is rebuilt in their
 *   current class on their next entry rather than left unusable.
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

// Accounts on a card that may have been in the deleted class of `ownerName`:
// every account recorded as made there, and, for accounts recorded before
// that was kept, every student now outside that owner's class (one of them
// may have moved out of it). They sync again on their next entry, which
// rebuilds a deleted account in their current class; for anyone else it is
// one harmless extra sync.
const MADE_IN_CLASS = `competition_id = ? AND (class_owner_username = ? COLLATE NOCASE OR user_id IN (
    SELECT student.id FROM users student
    LEFT JOIN classes student_class ON student_class.id = student.class_id
    LEFT JOIN users student_teacher ON student_teacher.id = student_class.teacher_user_id
    WHERE student.role = 'student' AND COALESCE(student_teacher.username, student.username) != ? COLLATE NOCASE))`;

const MADE_IN_CLASS_BINDINGS = `competition_id = ? AND user_id IN (
    SELECT user_id FROM user_platform_account_status WHERE ${MADE_IN_CLASS})`;

/**
 * Statements for once the platform class of `ownerName` on a card has been
 * deleted, so that nobody is left with a record of an account that is gone.
 */
export function resyncClassAccounts(ownerName, competitionId) {
    const scope = [competitionId, ownerName, ownerName];
    return [
        // Bindings first: they are found through the account records.
        [`DELETE FROM user_competition_expert_student_bindings WHERE ${MADE_IN_CLASS_BINDINGS}`, [competitionId, ...scope]],
        [`DELETE FROM user_platform_account_status WHERE ${MADE_IN_CLASS}`, scope]
    ];
}

/** Statements for once an owner's class on a card has been deleted, or given up on. */
export function forgetClass(ownerId, ownerName, competitionId) {
    return [
        ...resyncClassAccounts(ownerName, competitionId),
        ['DELETE FROM platform_class_usage WHERE owner_user_id = ? AND competition_id = ?', [ownerId, competitionId]]
    ];
}

/**
 * Statements for an account about to change class or role. The cards it used
 * are remembered for its current class's owner, whose class keeps its old
 * platform accounts, and its account records are cleared so its next entry
 * syncs it into its new class, which manages it from then on.
 */
export function leaveClass(userId) {
    return [
        rememberClassUsage([userId]),
        ['DELETE FROM user_platform_account_status WHERE user_id = ?', [userId]],
        ['DELETE FROM user_competition_expert_student_bindings WHERE user_id = ?', [userId]]
    ];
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
        ...forgetClass(row.ownerUserId ?? 0, row.ownerUsername, row.competitionId)
    ]);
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
                EXISTS (SELECT 1 FROM users WHERE username = d.owner_username COLLATE NOCASE) AS nameReused
         FROM platform_class_deletions d
         LEFT JOIN competitions c ON c.id = d.competition_id
         WHERE d.status = 'pending'
            OR (d.status = 'failed' AND d.attempts < ? AND d.updated_at < datetime('now', '${RETRY_AFTER}'))
            OR (d.status = 'running' AND d.updated_at < datetime('now', '${STALE_RUN}'))
         ORDER BY CASE d.status WHEN 'pending' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END, d.id
         LIMIT ?`,
        [MAX_ATTEMPTS, limit]
    );
    const summary = { deleted: 0, failed: 0, skipped: 0 };
    for (const row of rows) {
        if (!await claim(row)) continue;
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
