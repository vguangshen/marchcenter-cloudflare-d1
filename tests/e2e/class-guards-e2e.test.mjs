import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';
import { accountStillHasRole, classesExist, classGuardError, teacherClassesEmpty } from '../../server/utils/classGuards.js';

// The routes check first and then write in a batch. These run the guards that
// ride in those batches against D1 directly, as if another writer had changed
// the data between the check and the batch.
let harness;
before(async () => { harness = await createProductionHarness(); });
after(async () => { await harness?.dispose(); });

const run = statements => harness.database.batch(statements.map(([sql, values]) => harness.database.prepare(sql).bind(...values)));

async function seedTeacherClass(teacherId, name) {
    await harness.run("INSERT INTO users (id, username, email, password_hash, role) VALUES (?, ?, ?, 'unused', 'teacher')",
        teacherId, name, `${name}@example.invalid`);
    await harness.run('INSERT INTO classes (name, teacher_user_id, created_by) VALUES (?, ?, 1)', name, teacherId);
    const [{ id }] = await harness.rows('SELECT id FROM classes WHERE teacher_user_id = ?', teacherId);
    await harness.run('UPDATE users SET class_id = ? WHERE id = ?', id, teacherId);
    return Number(id);
}

test('a teacher class that gained a student is not deleted, and nothing else in the batch is written', async () => {
    const classId = await seedTeacherClass(5001, 'guard-teacher');
    const removeTeacher = [
        teacherClassesEmpty([5001]),
        ['DELETE FROM classes WHERE teacher_user_id = ?', [5001]],
        ['DELETE FROM users WHERE id = ?', [5001]]
    ];
    // A student joins after the route's check.
    await harness.run("INSERT INTO users (id, username, email, password_hash, role, class_id) VALUES (5002, 'guard-student', 'gs@example.invalid', 'unused', 'student', ?)", classId);
    const error = await run(removeTeacher).then(() => null, failure => failure);
    assert.ok(error, 'the batch must abort');
    assert.deepEqual([classGuardError(error)?.status, classGuardError(error)?.message], [409, '教师班级仍有学生，请先删除或转移班级学生']);
    assert.equal((await harness.rows('SELECT COUNT(*) AS n FROM classes WHERE id = ?', classId))[0].n, 1);
    assert.equal((await harness.rows('SELECT COUNT(*) AS n FROM users WHERE id = 5001'))[0].n, 1);
    assert.equal((await harness.rows('SELECT COUNT(*) AS n FROM batch_guards'))[0].n, 0);

    // Once the student has left, the same batch goes through.
    await harness.run('DELETE FROM users WHERE id = 5002');
    await run(removeTeacher);
    assert.equal((await harness.rows('SELECT COUNT(*) AS n FROM classes WHERE id = ?', classId))[0].n, 0);
});

test('a student is not placed into a class that was deleted after the check', async () => {
    const classId = await seedTeacherClass(5101, 'guard-teacher-2');
    await harness.run("INSERT INTO users (id, username, email, password_hash, role, class_id) VALUES (5102, 'guard-mover', 'gm@example.invalid', 'unused', 'student', NULL)");
    const move = [classesExist([classId]), ['UPDATE users SET class_id = ? WHERE id = ?', [classId, 5102]]];
    await run(move);
    assert.equal(Number((await harness.rows('SELECT class_id FROM users WHERE id = 5102'))[0].class_id), classId);

    await harness.run('UPDATE users SET class_id = NULL WHERE id = 5102');
    await harness.run('DELETE FROM classes WHERE id = ?', classId);
    const error = await run(move).then(() => null, failure => failure);
    assert.equal(classGuardError(error)?.message, '所选班级已不存在，请刷新后重试');
    assert.equal((await harness.rows('SELECT class_id FROM users WHERE id = 5102'))[0].class_id, null);
    // Every listed class must exist, not just one of them.
    const other = await seedTeacherClass(5103, 'guard-teacher-3');
    assert.ok(classGuardError(await run([classesExist([other, classId])]).then(() => null, failure => failure)));
    await run([classesExist([other, other])]);
});

test('a class move or role switch stops when the account changed role after the check', async () => {
    // A legacy 'user' row reads as a student.
    await harness.run("INSERT INTO users (id, username, email, password_hash, role) VALUES (5201, 'guard-legacy', 'gl@example.invalid', 'unused', 'user')");
    await run([accountStillHasRole(5201, 'student'), ['UPDATE users SET is_disabled = 0 WHERE id = ?', [5201]]]);

    // Promoted to teacher by someone else before the move runs.
    await harness.run("UPDATE users SET role = 'teacher' WHERE id = 5201");
    const error = await run([accountStillHasRole(5201, 'student'), ['UPDATE users SET class_id = 999 WHERE id = ?', [5201]]])
        .then(() => null, failure => failure);
    assert.equal(classGuardError(error)?.message, '该账号的身份刚刚被修改，请刷新后重试');
    assert.equal((await harness.rows('SELECT class_id FROM users WHERE id = 5201'))[0].class_id, null);
    assert.equal(classGuardError(await run([accountStillHasRole(999999, 'student')]).then(() => null, failure => failure))?.status, 409);
});

test('other failures are not mistaken for a guard', () => {
    assert.equal(classGuardError(new Error('UNIQUE constraint failed: classes.name')), null);
    assert.equal(classGuardError(null), null);
});
