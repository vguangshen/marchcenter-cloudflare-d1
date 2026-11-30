import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';

let harness;
const account = (username, role, extra = {}) => ({ username, email: null, password: 'Initial-password-1', role, ...extra });

before(async () => { harness = await createProductionHarness(); });
after(async () => { await harness?.dispose(); });

async function create(users, headers) {
    const result = await harness.api('/api/users/batch', { headers, body: { users } });
    assert.equal(result.status, 201, result.text);
    return result.data.users;
}

const ids = list => list.map(user => Number(user.id)).sort((a, b) => a - b);

test('administrators see and manage only their own group, and the super administrator browses every group', async () => {
    const [admin] = await create([account('group-admin', 'admin', { permissions: [] })]);
    const adminHeaders = { Authorization: `Bearer ${await harness.issueToken({ id: admin.id, username: admin.username, role: 'admin' })}` };
    const asAdmin = (path, options = {}) => harness.api(path, { ...options, headers: adminHeaders });

    const [groupTeacher] = await create([account('group-teacher', 'teacher')], adminHeaders);
    const [groupStudent] = await create([account('group-student', 'student', { classId: groupTeacher.classId })], adminHeaders);
    const [directTeacher] = await create([account('direct-teacher', 'teacher')]);

    // The administrator's directory is itself, its teacher and that teacher's student.
    const own = await asAdmin('/api/users?view=hierarchy&pageSize=50');
    assert.equal(own.status, 200, own.text);
    assert.deepEqual(ids(own.data.users), ids([admin, groupTeacher]));
    const ownStudents = await asAdmin(`/api/users?teacherId=${groupTeacher.id}`);
    assert.deepEqual(ids(ownStudents.data.users), [groupStudent.id]);
    assert.deepEqual((await asAdmin('/api/users/classes')).data.map(item => item.id), [groupTeacher.classId]);

    // Accounts outside its group are neither visible nor manageable.
    assert.equal((await asAdmin(`/api/users/${directTeacher.id}/status`, { method: 'PATCH', body: { is_disabled: true } })).status, 403);
    assert.equal((await asAdmin(`/api/users/${directTeacher.id}/reset-password`, { method: 'PATCH', body: {} })).status, 403);
    assert.equal((await asAdmin('/api/users/batch', { method: 'DELETE', body: { userIds: [directTeacher.id] } })).status, 403);
    const misplaced = await asAdmin('/api/users/batch', { body: { users: [account('misplaced-student', 'student', { classId: directTeacher.classId })] } });
    assert.equal(misplaced.status, 403, misplaced.text);
    assert.equal((await asAdmin(`/api/users/${groupStudent.id}/class`, { method: 'PATCH', body: { classId: directTeacher.classId } })).status, 403);
    assert.equal((await asAdmin('/api/users?group=direct')).data.users.some(user => Number(user.id) === Number(directTeacher.id)), false);

    // Group counts: the administrator only receives its own group.
    const adminGroups = await asAdmin('/api/users/groups');
    assert.deepEqual(adminGroups.data.groups.map(group => [group.id, group.teacherCount, group.studentCount]), [[admin.id, 1, 1]]);
    const allGroups = await harness.api('/api/users/groups');
    assert.equal(allGroups.data.groups[0].id, 'direct');
    assert.ok(allGroups.data.groups[0].teacherCount >= 1);
    assert.deepEqual(allGroups.data.groups.find(group => group.id === admin.id), {
        id: admin.id, username: 'group-admin', email: null, isDisabled: false, teacherCount: 1, studentCount: 1
    });

    // The super administrator filters by group; teachers carry their group owner.
    const adminGroup = await harness.api(`/api/users?view=hierarchy&group=${admin.id}`);
    assert.deepEqual(ids(adminGroup.data.users), ids([admin, groupTeacher]));
    assert.equal(adminGroup.data.users.find(user => user.id === groupTeacher.id).group_owner_name, 'group-admin');
    const direct = await harness.api('/api/users?view=hierarchy&group=direct');
    assert.ok(direct.data.users.some(user => user.id === directTeacher.id));
    assert.ok(!direct.data.users.some(user => [admin.id, groupTeacher.id].includes(user.id)));
    assert.equal((await harness.api('/api/users?group=abc')).status, 400);

    // The teacher search for competitions is limited to the administrator's group too.
    const invitees = await asAdmin('/api/competition-events/teachers?q=teacher');
    assert.deepEqual(invitees.data.teachers.map(teacher => teacher.id), [groupTeacher.id]);
});

test('only the super administrator switches roles, moving classes and groups consistently', async () => {
    const [admin] = await create([account('switch-admin', 'admin', { permissions: [] })]);
    const adminHeaders = { Authorization: `Bearer ${await harness.issueToken({ id: admin.id, username: admin.username, role: 'admin' })}` };
    const [busyTeacher] = await create([account('switch-busy-teacher', 'teacher')], adminHeaders);
    const [student] = await create([account('switch-student', 'student', { classId: busyTeacher.classId })], adminHeaders);
    const [plainTeacher] = await create([account('switch-plain-teacher', 'teacher')]);
    const role = (id, body, headers) => harness.api(`/api/users/${id}/role`, { method: 'PATCH', body, ...(headers ? { headers } : {}) });

    assert.equal((await role(plainTeacher.id, { role: 'admin' }, adminHeaders)).status, 403, 'administrators cannot switch roles');
    assert.equal((await role(1, { role: 'teacher' })).status, 400, 'nobody switches their own role');
    assert.equal((await role(plainTeacher.id, { role: 'super_admin' })).status, 400);
    assert.equal((await role(plainTeacher.id, { role: 'teacher' })).status, 400, 'an unchanged role is rejected');
    assert.equal((await role(student.id, { role: 'student' })).status, 400);

    // A teacher whose class still has students keeps its role until they move.
    const blocked = await role(busyTeacher.id, { role: 'admin' });
    assert.equal(blocked.status, 409, blocked.text);
    assert.deepEqual(await harness.rows('SELECT role FROM users WHERE id = ?', busyTeacher.id), [{ role: 'teacher' }]);

    // Moving a teacher into an administrator's group makes it visible to that administrator.
    const moved = await role(plainTeacher.id, { role: 'teacher', groupOwnerId: admin.id });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(moved.data.user.groupOwnerId, admin.id);
    const visible = await harness.api('/api/users?view=hierarchy', { headers: adminHeaders });
    assert.ok(visible.data.users.some(user => user.id === plainTeacher.id));

    // Student -> teacher gets its own class; teacher -> student joins the chosen class and dissolves its own.
    const promoted = await role(student.id, { role: 'teacher' });
    assert.equal(promoted.status, 200, promoted.text);
    assert.equal(promoted.data.user.role, 'teacher');
    assert.deepEqual(await harness.rows('SELECT teacher_user_id, created_by FROM classes WHERE id = ?', promoted.data.user.classId),
        [{ teacher_user_id: student.id, created_by: 1 }]);
    assert.equal((await role(busyTeacher.id, { role: 'student' })).status, 400, 'a student needs a class');
    const demoted = await role(busyTeacher.id, { role: 'student', classId: promoted.data.user.classId });
    assert.equal(demoted.status, 200, demoted.text);
    assert.deepEqual(await harness.rows('SELECT id FROM classes WHERE teacher_user_id = ?', busyTeacher.id), []);
    assert.deepEqual(await harness.rows('SELECT role, class_id FROM users WHERE id = ?', busyTeacher.id),
        [{ role: 'student', class_id: promoted.data.user.classId }]);

    // An administrator that stops being one hands its teachers to the super administrator.
    const formerAdmin = await role(admin.id, { role: 'teacher' });
    assert.equal(formerAdmin.status, 200, formerAdmin.text);
    assert.deepEqual(await harness.rows('SELECT created_by FROM classes WHERE teacher_user_id = ?', plainTeacher.id), [{ created_by: 1 }]);
    assert.deepEqual(await harness.rows('SELECT role FROM users WHERE id = ?', admin.id), [{ role: 'teacher' }]);
});
