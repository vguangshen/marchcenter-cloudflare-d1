import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';
import { PASSWORD_CHANGE_GRACE_DAYS } from '../../server/utils/password.js';

let harness;
let teacher;
let admin;
let student;
const wide = { unlockTime: '2027-01-01T00:00:00.000Z', lockTime: '2027-03-01T00:00:00.000Z' };
const narrow = { unlockTime: '2027-01-10T00:00:00.000Z', lockTime: '2027-02-01T00:00:00.000Z' };

before(async () => {
    harness = await createProductionHarness();
    await harness.run(`INSERT INTO users (id, username, role, password_hash, class_id) VALUES
        (2, 'group-admin', 'admin', 'unused', NULL), (3, 'class-owner', 'teacher', 'unused', 30),
        (4, 'pupil-a', 'student', 'unused', 30), (5, 'pupil-b', 'student', 'unused', 30),
        (6, 'other-teacher', 'teacher', 'unused', 60), (7, 'pupil-c', 'student', 'unused', 60),
        (8, 'peer', 'super_admin', 'unused', NULL), (9, 'pupil-d', 'student', 'unused', 30)`);
    await harness.run(`INSERT INTO classes (id, name, teacher_user_id, created_by) VALUES (30, 'First', 3, 2), (60, 'Second', 6, 1)`);
    await harness.run('UPDATE users SET is_disabled = 1 WHERE id = 9');
    await harness.run('UPDATE users SET last_seen_at = CURRENT_TIMESTAMP WHERE id = 4');
    for (const id of [11, 12, 13]) await harness.seedCompetition({ id, configId: null, method: 'direct' });
    await harness.run('INSERT INTO user_access_policies (user_id, configured) VALUES (2, 1), (3, 1)');
    await harness.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (2, 11), (2, 12), (3, 11), (3, 12)');
    await harness.run('INSERT INTO user_competition_time_rules (user_id, competition_id, unlock_time, lock_time) VALUES (3, 11, ?, ?)',
        wide.unlockTime, wide.lockTime);
    const as = async (id, username, role) => ({ Authorization: `Bearer ${await harness.issueToken({ id, username, role })}` });
    teacher = await as(3, 'class-owner', 'teacher');
    admin = await as(2, 'group-admin', 'admin');
    student = await as(4, 'pupil-a', 'student');
});
after(async () => { await harness?.dispose(); });

const patch = (path, body, headers) => harness.api('/api/users/batch/' + path, { method: 'PATCH', body, headers });
const permissions = (mode, ids, cards, rules, headers) => patch('permissions',
    { mode, userIds: ids, permissions: cards, timeRules: rules }, headers);
const access = id => harness.rows(`SELECT p.competition_id AS id, t.unlock_time AS unlockTime, t.lock_time AS lockTime
    FROM user_permissions p LEFT JOIN user_competition_time_rules t USING (user_id, competition_id)
    WHERE p.user_id = ? ORDER BY p.competition_id`, id);
const ok = (result, ids) => {
    assert.equal(result.status, 200, result.text);
    assert.equal(result.data.success, true);
    assert.equal(result.data.count, ids.length);
    assert.deepEqual(result.data.userIds, ids);
};

async function directory(view, filter = '', headers) {
    const result = await harness.api(`/api/users?view=${view}&${filter}`, { headers });
    assert.equal(result.status, 200, result.text);
    return result.data;
}

test('hierarchy counts selectable matches across pages and flags teachers shown only for matching students', async () => {
    for (const [filter, headers, total, selectable] of [
        ['pageSize=1&page=2', undefined, 8, 7],
        ['group=2', undefined, 5, 5],
        ['', admin, 5, 4],
        ['', teacher, 4, 3],
        ['search=class-owner', teacher, 1, 0],
        ['search=pupil-c', teacher, 0, 0],
        ['search=pupil', teacher, 3, 3]
    ]) {
        const result = await directory('hierarchy', filter, headers);
        assert.equal(result.total, total);
        assert.equal(result.selectableTotal, selectable);
        assert.equal(result.selectableTotal, (await directory('selection', filter, headers)).total);
    }
    const studentMatch = await directory('hierarchy', 'search=pupil-b');
    assert.deepEqual(studentMatch.users.map(u => [u.id, u.selfMatched, u.matchingStudentCount]), [[3, 0, 1]]);
    const teacherMatch = await directory('hierarchy', 'search=class-owner');
    assert.deepEqual(teacherMatch.users.map(u => [u.id, u.selfMatched, u.matchingStudentCount]), [[3, 1, 0]]);
});

test('filtered directory adds full details while keeping the same selection scope and stable paging', async () => {
    const filter = 'group=2&role=student&search=PUPIL&teacherId=3&status=enabled&pageSize=1';
    for (const [query, headers] of [
        ['', undefined], [filter, undefined], [filter + '&page=2', undefined], ['status=disabled', admin],
        ['teacherId=6', admin], ['group=direct', undefined], ['role=student', teacher]
    ]) {
        const full = await directory('filtered', query, headers);
        const selection = await directory('selection', query, headers);
        assert.equal(full.total, selection.total);
        assert.equal(full.totalPages, selection.totalPages);
        assert.deepEqual(full.users.map(u => u.id), selection.users.map(u => u.id));
    }
    const { users } = await directory('filtered', 'role=teacher', admin);
    assert.deepEqual(users.map(u => [u.id, u.permissions]), [[3, [11, 12]]]);
    assert.ok(Object.hasOwn(users[0], 'device_info'));
    assert.equal((await harness.api('/api/users?view=filtered&status=invalid')).status, 400);
    assert.equal((await harness.api('/api/users?view=filtered&teacherId=6', { headers: teacher })).status, 403);
});

test('selection filters individual manageable users by group, class, role, status and search with stable paging', async () => {
    const list = (filter, headers) => directory('selection', filter, headers);
    const all = await list('');
    assert.deepEqual(all.users.map(u => u.id), [9, 7, 6, 5, 4, 3, 2]);
    assert.equal(all.users[0].teacherId, 3);
    assert.equal(Object.hasOwn(all.users[0], 'permissions'), false);
    assert.equal(Object.hasOwn(all.users[0], 'device_info'), false);
    const filter = 'group=2&role=student&search=PUPIL&teacherId=3&status=enabled&pageSize=1';
    const first = await list(filter);
    assert.equal(first.total, 2);
    assert.equal(first.totalPages, 2);
    assert.equal(first.users[0].id, 5);
    assert.equal((await list(filter + '&page=2')).users[0].id, 4);
    assert.deepEqual((await list('status=disabled', admin)).users.map(u => u.id), [9]);
    assert.deepEqual((await list('status=', teacher)).users.map(u => u.id), [9, 5, 4]);
    assert.equal((await list('teacherId=6', admin)).total, 0);
    assert.equal((await harness.api('/api/users?view=selection&status=invalid')).status, 400);
    assert.equal((await harness.api('/api/users?view=selection&teacherId=6', { headers: teacher })).status, 403);
});

test('add leaves existing timed and unrestricted grants intact, replace is scope-limited, removal keeps unrelated cards', async () => {
    ok(await permissions('replace', [4], [11, 12, 13], { 11: narrow, 13: wide }), [4]);
    ok(await permissions('add', [5], [13], { 13: narrow }), [5]);
    ok(await permissions('add', [4, 5, 4], [11, 12, 11], { 11: wide, 12: narrow }, teacher), [4, 5]);
    assert.deepEqual(await access(4), [{ id: 11, ...narrow }, { id: 12, unlockTime: null, lockTime: null }, { id: 13, ...wide }]);
    assert.deepEqual(await access(5), [{ id: 11, ...wide }, { id: 12, ...narrow }, { id: 13, ...narrow }]);
    ok(await permissions('replace', [4, 5], [11], { 11: narrow }, teacher), [4, 5]);
    assert.deepEqual(await access(4), [{ id: 11, ...narrow }, { id: 13, ...wide }]);
    assert.deepEqual(await access(5), [{ id: 11, ...narrow }, { id: 13, ...narrow }]);
    ok(await permissions('remove', [4, 5], [11], {}, teacher), [4, 5]);
    assert.deepEqual(await access(4), [{ id: 13, ...wide }]);
    assert.deepEqual(await access(5), [{ id: 13, ...narrow }]);
    assert.deepEqual(await harness.rows('SELECT user_id FROM user_competition_time_rules WHERE user_id IN (4,5) AND competition_id = 11'), []);
    ok(await permissions('remove', [4, 5], [13]), [4, 5]);
    assert.deepEqual(await access(4), []);
    assert.deepEqual(await harness.rows('SELECT configured FROM user_access_policies WHERE user_id IN (4,5)'), [{ configured: 1 }, { configured: 1 }]);
});

test('invalid modules, malformed windows and over-grants leave every target unchanged', async () => {
    const baseline = await access(4);
    for (const [mode, cards, rules, headers, expected] of [
        ['invalid', [11], {}, undefined, 400], ['replace', [], {}, undefined, 400],
        ['replace', [11, 9999], {}, undefined, 400], ['add', [true], {}, undefined, 400],
        ['add', [11], { 11: { unlockTime: wide.lockTime, lockTime: wide.unlockTime } }, undefined, 400],
        ['add', [11], { 11: { unlockTime: 'not-a-time' } }, undefined, 400],
        ['replace', [11], { 11: null }, undefined, 400],
        ['add', [11], {}, teacher, 403], ['replace', [11], { 11: { ...wide, lockTime: '2027-04-01T00:00:00Z' } }, teacher, 403],
        ['add', [13], {}, teacher, 403], ['remove', [13], {}, admin, 403], ['replace', [13], {}, admin, 403]
    ]) {
        const result = await permissions(mode, [4, 5], cards, rules, headers);
        assert.equal(result.status, expected, result.text);
    }
    assert.deepEqual(await access(4), baseline);
});

test('all batch actions validate every target and keep self, peer and other-class accounts out of a batch', async () => {
    const state = () => harness.rows('SELECT id, is_disabled, password_change_recommended FROM users ORDER BY id');
    const before = await state();
    const baseline = await access(4);
    for (const [path, fields] of [['status', { is_disabled: true }], ['permissions', { mode: 'add', permissions: [12] }], ['reset-password', {}]]) {
        for (const [userIds, headers, expected] of [
            [[4, 7], teacher, 403], [[4, 7], admin, 403], [[4, 8], undefined, 403],
            [[4, 1], undefined, 400], [[4, 999], undefined, 404], [[5], student, 403],
            [[], undefined, 400], [[true], undefined, 400], [[4, '5'], undefined, 400],
            [Array.from({ length: 201 }, (_, i) => i + 100), undefined, 400]
        ]) {
            const response = await patch(path, { ...fields, userIds }, headers);
            assert.equal(response.status, expected, response.text);
        }
    }
    assert.equal((await patch('status', { userIds: [4, 5], is_disabled: 'false' })).status, 400);
    assert.deepEqual(await state(), before);
    assert.deepEqual(await access(4), baseline);
});

test('an error during policy writes rolls back earlier grants and times for both recipients', async () => {
    const before = await Promise.all([access(4), access(5)]);
    await harness.run(`CREATE TRIGGER fail_bulk_policy BEFORE INSERT ON user_access_policies
        WHEN NEW.user_id = 5 BEGIN SELECT RAISE(ABORT, 'rollback-policy'); END`);
    try {
        assert.equal((await permissions('replace', [4, 5], [11], { 11: wide })).status, 500);
        assert.deepEqual(await Promise.all([access(4), access(5)]), before);
    } finally { await harness.run('DROP TRIGGER fail_bulk_policy'); }
});

test('batch password reset applies the configured change deadline with separate hashes and returns no credentials', async () => {
    await harness.run("UPDATE users SET reset_session_revoke_mode = '1d' WHERE id = 3");
    const reset = await patch('reset-password', { userIds: [4, 5] }, teacher);
    ok(reset, [4, 5]);
    assert.equal(reset.response.headers.get('Cache-Control'), 'no-store');
    assert.equal(reset.data.revokeMode, '1d');
    assert.deepEqual(Object.keys(reset.data).sort(), ['count', 'passwordChangeDeadline', 'revokeAt', 'revokeMode', 'success', 'userIds']);
    const [result] = await harness.rows(`SELECT COUNT(DISTINCT password_hash) AS uniqueHashes, COUNT(*) AS changed
        FROM users WHERE id IN (4,5) AND password_hash <> 'unused' AND password_change_recommended = 1
        AND password_change_deadline = ? AND session_revoke_at = ?
        AND ROUND(julianday(session_revoke_at) - julianday(session_revoke_before), 5) = 1
        AND ROUND(julianday(password_change_deadline) - julianday(session_revoke_before), 5) = ?`,
    reset.data.passwordChangeDeadline, reset.data.revokeAt, PASSWORD_CHANGE_GRACE_DAYS);
    assert.deepEqual(result, { uniqueHashes: 2, changed: 2 });
});

test('200-user batches grant modules and set exact enabled status without relying on current row state', async () => {
    const ids = Array.from({ length: 200 }, (_, index) => index + 100);
    await harness.run(`INSERT INTO users (id, username, role, password_hash, class_id)
        SELECT value, 'student-' || value, 'student', 'unused', 30 FROM json_each(?)`, JSON.stringify(ids));
    ok(await permissions('add', ids, [11, 12], { 11: wide }, teacher), ids);
    assert.deepEqual(await harness.rows('SELECT COUNT(*) AS n FROM user_permissions WHERE user_id >= 100'), [{ n: 400 }]);
    assert.deepEqual(await harness.rows('SELECT COUNT(*) AS n FROM user_competition_time_rules WHERE user_id >= 100'), [{ n: 200 }]);
    const cards = Array.from({ length: 201 }, (_, index) => index + 100);
    await harness.run(`INSERT INTO competitions (id, title, url, sso_method)
        SELECT value, 'module-' || value, 'http://localhost', 'direct' FROM json_each(?)`, JSON.stringify(cards));
    ok(await permissions('replace', ids, cards, Object.fromEntries(cards.map(id => [id, wide]))), ids);
    const [count] = await harness.rows(`SELECT COUNT(*) AS windows FROM user_permissions p
        JOIN user_competition_time_rules t USING (user_id, competition_id)
        WHERE p.user_id >= 100 AND t.unlock_time = ? AND t.lock_time = ?`, wide.unlockTime, wide.lockTime);
    assert.equal(count.windows, ids.length * cards.length);
    for (const disabled of [true, true, false]) {
        ok(await patch('status', { userIds: ids, is_disabled: disabled }, admin), ids);
        assert.deepEqual(await harness.rows('SELECT SUM(is_disabled) AS n FROM users WHERE id >= 100'), [{ n: disabled ? 200 : 0 }]);
    }
});
