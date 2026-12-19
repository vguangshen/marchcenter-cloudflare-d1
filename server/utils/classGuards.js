// Guards that keep students and classes consistent inside one D1 batch.
//
// A route checks first (for a clear message), then writes in a batch. Another
// writer can still slip in between, so each batch also carries a guard
// statement: it inserts into batch_guards only when the invariant broke, and
// that table's named CHECK aborts the whole transaction (migration 0082).
import { ROLE_RANK } from './roleAccess.js';

const STUDENT_ROLES_SQL = "('student', 'user')";
// The stored role as normalizeRole reads it: legacy and unknown values are students.
const NORMALIZED_ROLE_SQL = `CASE WHEN role IN (${Object.keys(ROLE_RANK).map(name => `'${name}'`).join(', ')}) THEN role ELSE 'student' END`;

const jsonIds = ids => JSON.stringify([...new Set(ids.map(Number))]);

// The classes of these teachers must have no students when the batch runs.
export function teacherClassesEmpty(teacherIds) {
    return [
        `INSERT INTO batch_guards (reason) SELECT 'class_has_students' WHERE EXISTS (
            SELECT 1 FROM classes c JOIN users s ON s.class_id = c.id AND s.role IN ${STUDENT_ROLES_SQL}
            WHERE c.teacher_user_id IN (SELECT value FROM json_each(?)))`,
        [jsonIds(teacherIds)]
    ];
}

// The account must still have the (normalized) role the route read before the batch.
export function accountStillHasRole(userId, role) {
    return [
        `INSERT INTO batch_guards (reason) SELECT 'account_changed'
         WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = ? AND ${NORMALIZED_ROLE_SQL} = ?)`,
        [Number(userId), role]
    ];
}

// Every one of these classes must still exist when the batch runs.
export function classesExist(classIds) {
    const ids = [...new Set(classIds.map(Number))];
    return [
        `INSERT INTO batch_guards (reason) SELECT 'class_missing'
         WHERE (SELECT COUNT(*) FROM classes WHERE id IN (SELECT value FROM json_each(?))) < ?`,
        [JSON.stringify(ids), ids.length]
    ];
}

const FAILURES = [
    [/class_has_students/, '教师班级仍有学生，请先删除或转移班级学生'],
    [/class_missing/, '所选班级已不存在，请刷新后重试'],
    [/account_changed/, '该账号的身份刚刚被修改，请刷新后重试']
];

// The user-facing error for a guard that aborted a batch, or null.
export function classGuardError(error) {
    const message = String(error?.message || '');
    const match = FAILURES.find(([pattern]) => pattern.test(message));
    return match ? Object.assign(new Error(match[1]), { status: 409 }) : null;
}

// Runs a batch and turns a tripped guard into a 409.
export async function runGuardedBatch(pool, statements) {
    try {
        return await pool.batch(statements);
    } catch (error) {
        throw classGuardError(error) || error;
    }
}
