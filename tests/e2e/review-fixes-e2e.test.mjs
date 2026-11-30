import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';

let harness;
const account = (username, role, extra = {}) => ({ username, email: null, password: 'Initial-password-1', role, ...extra });

before(async () => { harness = await createProductionHarness(); });
after(async () => { await harness?.dispose(); });

test('usernames and emails are unique regardless of letter case and sign in either way', async () => {
    const created = await harness.api('/api/users/batch', { body: { users: [account('Case-Teacher', 'teacher', { email: 'case-mail@example.invalid' })] } });
    assert.equal(created.status, 201, created.text);

    for (const clash of [account('case-teacher', 'teacher'), account('CASE-MAIL@example.invalid', 'teacher'),
        account('mail-clash', 'teacher', { email: 'Case-Mail@Example.invalid' })]) {
        const response = await harness.api('/api/users/batch', { body: { users: [clash] } });
        assert.equal(response.status, 409, `${JSON.stringify(clash)} → ${response.text}`);
    }
    const sameBatch = await harness.api('/api/users/batch', { body: { users: [account('pair-user', 'teacher'), account('PAIR-USER', 'teacher')] } });
    assert.equal(sameBatch.status, 409, sameBatch.text);
    assert.equal((await harness.rows("SELECT count(*) AS n FROM users WHERE username LIKE 'pair-user'"))[0].n, 0, 'a rejected batch creates nothing');

    const login = await harness.api('/api/auth/login', { headers: { Authorization: '' }, body: { username: 'CASE-TEACHER', password: 'Initial-password-1' } });
    assert.equal(login.status, 200, login.text);
    assert.equal(login.data.user.username, 'Case-Teacher');
});

test('announcement edits from a stale tab are refused instead of overwriting newer work', async () => {
    const id = randomUUID();
    const draft = { id, title: '期中安排', content: '周五考试', duration: 10, targetType: 'all' };
    const created = await harness.api('/api/content/announcements', { body: draft });
    assert.equal(created.status, 200, created.text);
    const [stored] = created.data.announcements.filter(item => item.id === id);
    assert.equal(stored.version, 1);
    assert.equal((await harness.api('/api/content/announcements', { body: draft })).status, 409, 'a retried create does not duplicate');

    const firstTab = await harness.api(`/api/content/announcements/${id}`, { method: 'PATCH', body: { ...draft, content: '改到周六', version: 1 } });
    assert.equal(firstTab.status, 200, firstTab.text);
    assert.ok(Number(firstTab.data.revision) > Number(created.data.revision), 'clients learn the change through the revision');
    const secondTab = await harness.api(`/api/content/announcements/${id}`, { method: 'PATCH', body: { ...draft, content: '旧内容', version: 1 } });
    assert.equal(secondTab.status, 409, secondTab.text);
    const staleDelete = await harness.api(`/api/content/announcements/${id}`, { method: 'DELETE', body: { version: 1 } });
    assert.equal(staleDelete.status, 409, staleDelete.text);
    const [current] = await harness.rows('SELECT content, version FROM announcements WHERE id = ?', id);
    assert.deepEqual({ ...current }, { content: '改到周六', version: 2 });

    assert.equal((await harness.api('/api/content/announcements', { method: 'PUT', body: [] })).status, 409, 'whole-list replacement is retired');
    const removed = await harness.api(`/api/content/announcements/${id}`, { method: 'DELETE', body: { version: 2 } });
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.data.announcements.some(item => item.id === id), false);
});

test('card time windows keep the instant the administrator chose in Beijing time', async () => {
    const configId = await harness.seedConfig({ method: 'java' });
    const card = await harness.seedCompetition({ configId, method: 'java' });
    const created = await harness.api('/api/users/batch', { body: { users: [account('window-teacher', 'teacher')] } });
    assert.equal(created.status, 201, created.text);
    const [teacher] = created.data.users;
    const save = timeRules => harness.api(`/api/users/${teacher.id}/permissions`, { method: 'PATCH', body: { permissions: [card], timeRules } });

    const naive = await save({ [card]: { unlockTime: '2026-12-01T09:00', lockTime: '2026-12-01T17:00' } });
    assert.equal(naive.status, 400, 'a time without its zone is ambiguous and refused');
    const zoned = await save({ [card]: { unlockTime: '2026-12-01T09:00:00+08:00', lockTime: '2026-12-01T17:00:00.000Z' } });
    assert.equal(zoned.status, 200, zoned.text);
    const [rule] = await harness.rows('SELECT unlock_time, lock_time FROM user_competition_time_rules WHERE user_id = ?', teacher.id);
    assert.equal(rule.unlock_time, '2026-12-01T01:00:00.000Z', '09:00 Beijing is stored as 01:00 UTC');
    assert.equal(rule.lock_time, '2026-12-01T17:00:00.000Z');
});
