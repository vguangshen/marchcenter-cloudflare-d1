import pool from '../config/db.js';
import { deletePlatformClass } from '../utils/accountManagementApi.js';
import { readJavaClassDeleteBinding } from '../utils/competitionMaintenance.js';
import { mapMarchCenterToOfficialParameters, selectOfficialBaseUrl } from '../utils/officialCompat/officialJumpConfig.js';
import { normalizeRole } from '../utils/roleAccess.js';
import { resolvePlatformConfig } from '../utils/ssoPlatformConfig.js';
import { writeSystemLog } from './systemLogs.js';

// The scheduled run that looks for ended access windows.
export const EXPIRY_CLEANUP_CRON = '*/10 * * * *';
// Keep one run well inside a Worker's limits; the rest wait for the next run.
const MAX_CLEANUPS_PER_RUN = 20;
// A class that keeps failing is left alone after this many runs (until its
// end time changes), rather than hitting the platform every ten minutes forever.
const MAX_ATTEMPTS = 12;

/** The owner's account and the accounts of their class's students on one card. */
export const REMOTE_CLASS_ACCOUNTS = `competition_id = ? AND user_id IN (
    SELECT id FROM users WHERE username = ?
    UNION ALL
    SELECT student.id FROM users teacher
    JOIN classes c ON c.teacher_user_id = teacher.id
    JOIN users student ON student.class_id = c.id
    WHERE teacher.username = ?
)`;

function storedTime(value) {
    if (!value) return null;
    const text = String(value).trim().replace(' ', 'T');
    const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`);
    return Number.isFinite(time) ? time : null;
}

// Access ends at the earlier of the card's end and the user's own end
// (server/utils/accessControl.js checks both); null means it never ends.
function accessEnd(cardLockTime, ruleLockTime) {
    const ends = [cardLockTime, ruleLockTime]
        .map(value => ({ value, time: storedTime(value) }))
        .filter(end => end.time != null);
    if (!ends.length) return null;
    return ends.reduce((earliest, end) => (end.time < earliest.time ? end : earliest));
}

/**
 * Classes on Java cards whose class deletion through the account-management
 * API is switched on. A student's class belongs to their teacher, so every
 * member who used the card is grouped under that owner. The class may go only
 * once access has ended for all of them: its end is the latest member's end,
 * and a member whose access never ends keeps it. Super administrators are not
 * bound by access windows, so their own classes are never cleaned.
 */
async function readExpiryCandidates() {
    const [rows] = await pool.query(`
        WITH touched AS (
            SELECT user_id, competition_id FROM user_workflow_status
            UNION SELECT user_id, competition_id FROM user_platform_account_status
            UNION SELECT user_id, competition_id FROM user_competition_student_accounts
        ),
        members AS (
            SELECT DISTINCT touched.competition_id, COALESCE(teacher.id, member.id) AS owner_id, member.id AS member_id
            FROM touched
            JOIN users member ON member.id = touched.user_id
            LEFT JOIN classes member_class ON member_class.id = member.class_id
            LEFT JOIN users teacher ON teacher.id = member_class.teacher_user_id
        ),
        everyone AS (
            SELECT competition_id, owner_id, member_id FROM members
            UNION SELECT competition_id, owner_id, owner_id FROM members
        )
        SELECT c.id AS competitionId, c.url, c.sso_method AS ssoMethod, c.sso_config_id AS ssoConfigId,
               c.class_type AS classType, c.class_delete_mapping AS classDeleteMapping,
               c.lock_time AS cardLockTime, rule.lock_time AS ruleLockTime, everyone.member_id AS memberId,
               owner.id AS userId, owner.username, owner.role, owner.class_id AS classId,
               owner_class.name AS className, owner_teacher.username AS classTeacherUsername,
               cleanup.lock_time AS handledLockTime, cleanup.status AS cleanupStatus, cleanup.attempts
        FROM everyone
        JOIN competitions c ON c.id = everyone.competition_id
        JOIN users owner ON owner.id = everyone.owner_id
        LEFT JOIN classes owner_class ON owner_class.id = owner.class_id
        LEFT JOIN users owner_teacher ON owner_teacher.id = owner_class.teacher_user_id
        LEFT JOIN user_competition_time_rules rule ON rule.user_id = everyone.member_id AND rule.competition_id = c.id
        LEFT JOIN competition_expiry_cleanups cleanup ON cleanup.user_id = owner.id AND cleanup.competition_id = c.id
        WHERE c.sso_method = 'java' AND owner.role != 'super_admin'
          AND json_valid(c.class_delete_mapping) AND json_extract(c.class_delete_mapping, '$.enabled') = 1
    `);
    const classes = new Map();
    for (const row of rows) {
        const key = `${row.competitionId}:${row.userId}`;
        const end = accessEnd(row.cardLockTime, row.ruleLockTime);
        const group = classes.get(key);
        if (!group) {
            classes.set(key, { ...row, end, open: end == null });
            continue;
        }
        if (end == null) group.open = true;
        else if (group.end && end.time > group.end.time) group.end = end;
    }
    return [...classes.values()]
        .filter(group => !group.open && group.end)
        .map(({ end, open: _open, memberId: _memberId, cardLockTime: _card, ruleLockTime: _rule, ...group }) => ({
            ...group, lockTime: end.value, lockTimeMs: end.time
        }));
}

function isDue(row, now) {
    if (row.lockTimeMs > now) return false;
    if (row.handledLockTime !== row.lockTime) return true;
    return row.cleanupStatus === 'failed' && Number(row.attempts) < MAX_ATTEMPTS;
}

// New work first, then retries, so a class that keeps failing never holds up the rest.
function dueOrder(left, right) {
    const retry = row => (row.handledLockTime === row.lockTime && row.cleanupStatus === 'failed' ? 1 : 0);
    return retry(left) - retry(right) || left.lockTimeMs - right.lockTimeMs || left.userId - right.userId;
}

function recordCleanup(row, status, error = null) {
    const attempts = row.handledLockTime === row.lockTime ? Number(row.attempts || 0) + 1 : 1;
    return [`INSERT INTO competition_expiry_cleanups (user_id, competition_id, lock_time, status, attempts, last_error, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(user_id, competition_id) DO UPDATE SET
                 lock_time = excluded.lock_time, status = excluded.status, attempts = excluded.attempts,
                 last_error = excluded.last_error, updated_at = CURRENT_TIMESTAMP`,
    [row.userId, row.competitionId, row.lockTime, status, attempts, error ? String(error).slice(0, 500) : null]];
}

/** Delete one owner's whole class on the platform and forget its accounts here. */
async function cleanUpClass(row) {
    const user = {
        id: row.userId,
        username: row.username,
        role: normalizeRole(row.role),
        classId: row.classId,
        className: row.className || null,
        classTeacherUsername: row.classTeacherUsername || null
    };
    // Always ask the platform, even after a manual "删除班级": students may
    // have rebuilt the class since, and deleting a missing class is harmless.
    const { reason, mapping, accountApiConfig } = await readJavaClassDeleteBinding(
        row.classDeleteMapping ? JSON.parse(row.classDeleteMapping) : null
    );
    if (reason) throw new Error(reason);
    const context = { user, cardUrl: row.url, loginRole: 'teacher', studentIndex: null };
    const { effectiveConfig } = await resolvePlatformConfig({
        configId: row.ssoConfigId, method: row.ssoMethod, classType: row.classType
    }, context);
    const identity = mapMarchCenterToOfficialParameters(
        effectiveConfig, context, selectOfficialBaseUrl(effectiveConfig, context)
    );
    const result = await deletePlatformClass(accountApiConfig, {
        system: row.ssoMethod,
        platformUrl: row.url,
        databaseName: mapping.databaseName,
        className: identity.className,
        mapping
    });
    const outcome = { className: identity.className, deleted: result.deleted, deletedRows: result.deletedRows };
    // Without these the next entry would assume the accounts still exist; with
    // them gone, an extended window rebuilds the class on the next entry.
    const owner = user.classTeacherUsername || user.username;
    const accounts = [row.competitionId, owner, owner];
    await pool.batch([
        [`DELETE FROM user_platform_account_status WHERE ${REMOTE_CLASS_ACCOUNTS}`, accounts],
        [`DELETE FROM user_competition_expert_student_bindings WHERE ${REMOTE_CLASS_ACCOUNTS}`, accounts],
        recordCleanup(row, 'done')
    ]);
    return outcome;
}

function logContext(row) {
    return {
        user: { id: row.userId, username: row.username },
        competitionId: row.competitionId,
        key: `${row.competitionId}:${row.userId}`
    };
}

/**
 * Delete the platform class of every owner whose access window on a Java card
 * has ended. Each owner and end time is handled once; failures are retried on
 * later runs. Every deletion and every failure goes to the system log.
 */
export async function runCompetitionExpiryCleanup({ now = Date.now() } = {}) {
    const due = (await readExpiryCandidates()).filter(row => isDue(row, now)).sort(dueOrder);
    const batch = due.slice(0, MAX_CLEANUPS_PER_RUN);
    const summary = { due: due.length, cleaned: 0, failed: 0 };
    for (const row of batch) {
        try {
            const outcome = await cleanUpClass(row);
            summary.cleaned += 1;
            await writeSystemLog({
                level: 'info', category: 'class_cleanup', source: 'cron 到期清理班级',
                message: outcome.deleted
                    ? `已删除 ${row.username} 到期的班级 ${outcome.className}`
                    : `${row.username} 到期的班级 ${outcome.className} 在平台上已不存在`,
                details: { lockTime: row.lockTime, className: outcome.className, deletedRows: outcome.deletedRows },
                ...logContext(row)
            });
        } catch (error) {
            summary.failed += 1;
            const attempts = row.handledLockTime === row.lockTime ? Number(row.attempts || 0) + 1 : 1;
            const willRetry = attempts < MAX_ATTEMPTS;
            console.error('Expired class cleanup failed', {
                userId: row.userId, competitionId: row.competitionId, error: error.message
            });
            await pool.batch([recordCleanup(row, 'failed', error.message)]).catch(recordError => {
                console.error('Could not record a failed class cleanup', recordError);
            });
            await writeSystemLog({
                level: 'error', category: 'class_cleanup', source: 'cron 到期清理班级',
                message: `删除 ${row.username} 到期的班级失败：${error.message || error}`,
                details: {
                    lockTime: row.lockTime, attempts, maxAttempts: MAX_ATTEMPTS,
                    nextStep: willRetry ? '10 分钟后自动重试' : '已达到重试上限，不再自动重试；可修复后延长再到期，或手动删除班级',
                    error
                },
                ...logContext(row)
            });
        }
    }
    return summary;
}
