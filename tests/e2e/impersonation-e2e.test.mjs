import assert from 'node:assert/strict';
import test from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';

async function call(harness, pathname, { token, method, body } = {}) {
    const response = await harness.miniflare.dispatchFetch(`http://marchcenter.local${pathname}`, {
        method: method || (body === undefined ? 'GET' : 'POST'),
        headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* text response */ }
    return { status: response.status, data };
}

test('a super administrator can impersonate an account, with limits and an audit trail', async () => {
    const harness = await createProductionHarness();
    try {
        await harness.seedUser({ id: 2, username: 'teacher-one', role: 'teacher' });
        await harness.seedUser({ id: 3, username: 'second-root', role: 'super_admin' });
        await harness.seedUser({ id: 4, username: 'plain-admin', role: 'admin' });
        await harness.seedUser({ id: 5, username: 'disabled-user', role: 'student' });
        await harness.run('UPDATE users SET is_disabled = 1 WHERE id = 5');
        const adminToken = harness.token;

        // Only a super administrator may start, and never as itself, another
        // super administrator or a disabled account.
        const plainAdminToken = await harness.issueToken({ id: 4, username: 'plain-admin', role: 'admin' });
        assert.equal((await call(harness, '/api/auth/impersonate', { token: plainAdminToken, body: { username: 'teacher-one' } })).status, 403);
        assert.equal((await call(harness, '/api/auth/impersonate', { token: adminToken, body: { username: 'e2e-admin' } })).status, 400);
        assert.equal((await call(harness, '/api/auth/impersonate', { token: adminToken, body: { username: 'second-root' } })).status, 403);
        assert.equal((await call(harness, '/api/auth/impersonate', { token: adminToken, body: { username: 'disabled-user' } })).status, 400);
        assert.equal((await call(harness, '/api/auth/impersonate', { token: adminToken, body: { username: 'nobody' } })).status, 404);

        // By username or email, case-insensitively.
        const started = await call(harness, '/api/auth/impersonate', { token: adminToken, body: { username: 'TEACHER-ONE@example.invalid' } });
        assert.equal(started.status, 200);
        assert.equal(started.data.user.id, 2);
        assert.equal(started.data.user.role, 'teacher');
        assert.equal(started.data.user.impersonation.adminUsername, 'e2e-admin');
        const asTeacher = started.data.token;

        // The session behaves as the account itself…
        const me = await call(harness, '/api/auth/me', { token: asTeacher });
        assert.equal(me.status, 200);
        assert.equal(me.data.user.username, 'teacher-one');
        assert.equal(me.data.user.impersonation.adminUsername, 'e2e-admin');
        assert.equal((await call(harness, '/api/users/me/theme', { token: asTeacher })).status, 200);

        // …but cannot change the account's password, email or settings, and
        // does not count as the person being online.
        const password = await call(harness, '/api/auth/change-password', { token: asTeacher, body: { password: 'Another-password-1', currentPassword: 'x' } });
        assert.equal(password.status, 403);
        assert.equal(password.data.code, 'impersonation_restricted');
        assert.equal((await call(harness, '/api/users/me/email/code', { token: asTeacher, body: { email: 'new@example.invalid' } })).status, 403);
        assert.equal((await call(harness, '/api/users/me/theme', { token: asTeacher, method: 'PATCH', body: { theme: {} } })).status, 403);
        const [teacher] = await harness.rows('SELECT last_seen_at FROM users WHERE id = 2');
        assert.equal(teacher.last_seen_at, null);
        assert.equal((await call(harness, '/api/auth/impersonate', { token: asTeacher, body: { username: 'plain-admin' } })).status, 403,
            'an impersonated session cannot start another one');

        const [session] = await harness.rows('SELECT * FROM impersonation_sessions');
        assert.equal(session.admin_user_id, 1);
        assert.equal(session.target_user_id, 2);
        assert.equal(session.ended_at, null);

        // Demoting the administrator ends the session at once.
        await harness.run("UPDATE users SET role = 'admin' WHERE id = 1");
        const demoted = await call(harness, '/api/auth/me', { token: asTeacher });
        assert.equal(demoted.status, 401);
        assert.equal(demoted.data.code, 'impersonation_ended');
        await harness.run("UPDATE users SET role = 'super_admin' WHERE id = 1");
        assert.equal((await call(harness, '/api/auth/me', { token: asTeacher })).status, 200);

        // Stopping closes the session and revokes its token; the administrator's
        // own session was never touched.
        assert.equal((await call(harness, '/api/auth/impersonate/stop', { token: adminToken, method: 'POST' })).status, 400);
        assert.equal((await call(harness, '/api/auth/impersonate/stop', { token: asTeacher, method: 'POST' })).status, 200);
        assert.equal((await call(harness, '/api/auth/me', { token: asTeacher })).status, 401);
        assert.equal((await call(harness, '/api/auth/me', { token: adminToken })).status, 200);
        const [closed] = await harness.rows('SELECT ended_at, end_reason FROM impersonation_sessions');
        assert.ok(closed.ended_at);
        assert.equal(closed.end_reason, 'stopped');

        // An expired session no longer authenticates.
        const second = await call(harness, '/api/auth/impersonate', { token: adminToken, body: { username: 'plain-admin' } });
        assert.equal(second.status, 200);
        await harness.run('UPDATE impersonation_sessions SET expires_at = ? WHERE ended_at IS NULL', Date.now() - 1);
        assert.equal((await call(harness, '/api/auth/me', { token: second.data.token })).status, 401);

        // The dialog's browsable list: filtered by role, legacy 'user' accounts count as students.
        await harness.seedUser({ id: 6, username: 'legacy-student', role: 'user' });
        const list = async query => (await call(harness, `/api/users?view=candidates&${query}`, { token: adminToken })).data;
        const browsable = await list('role=student,teacher,admin&pageSize=20');
        assert.deepEqual(browsable.users.map(user => user.username).sort(), ['disabled-user', 'legacy-student', 'plain-admin', 'teacher-one']);
        assert.equal(browsable.users.find(user => user.username === 'disabled-user').is_disabled, 1);
        assert.deepEqual((await list('role=student')).users.map(user => user.username).sort(), ['disabled-user', 'legacy-student']);
        assert.deepEqual((await list('role=teacher&search=one')).users.map(user => user.username), ['teacher-one']);
        assert.equal((await call(harness, '/api/users?view=candidates&role=owner', { token: adminToken })).status, 400);

        const recent = await call(harness, '/api/auth/impersonate/recent', { token: adminToken });
        assert.equal(recent.status, 200);
        assert.deepEqual(recent.data.sessions.map(item => item.username), ['plain-admin', 'teacher-one']);
        assert.equal((await call(harness, '/api/auth/impersonate/recent', { token: plainAdminToken })).status, 403);
    } finally {
        await harness.dispose();
    }
});
