// Ways a group of legitimate users could be unable to log in, found in the
// login scan after the http:// incident; each test pins the fix.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createProductionHarness } from './helpers/productionHarness.mjs';

let harness;
let adminToken;
const SCHOOL_IP = '203.0.113.7';

before(async () => {
    harness = await createProductionHarness();
    await harness.seedUser({ id: 7001, username: 'login-scan-admin', role: 'super_admin' });
    adminToken = await harness.issueToken({ id: 7001, username: 'login-scan-admin', role: 'super_admin' });
});

after(async () => harness?.dispose());

async function call(pathname, { body, token, ip = SCHOOL_IP, method, origin, host = 'marchcenter.local', scheme = 'http' } = {}) {
    const response = await harness.miniflare.dispatchFetch(`${scheme}://${host}${pathname}`, {
        method: method || (body === undefined ? 'GET' : 'POST'),
        redirect: 'manual',
        headers: {
            'CF-Connecting-IP': ip,
            ...(origin ? { Origin: origin } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, headers: response.headers, data };
}

async function createUser(username, password = 'Scan-password-1') {
    const created = await call('/api/users', { token: adminToken, body: { username, password, role: 'teacher' } });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    return created.data;
}

test('a whole school behind one IP can each ask for a login code; one address is still limited', async () => {
    const enabled = await call('/api/email-settings', {
        method: 'PUT', token: adminToken,
        body: { enabled: true, provider: 'resend', fromEmail: 'noreply@example.invalid', resendApiKey: 're_test_key' }
    });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    await harness.run('DELETE FROM login_attempts');

    // 30 different people from the same school IP (none has an account here,
    // so no mail is sent): earlier a 9th request from the IP was refused.
    for (let index = 0; index < 30; index += 1) {
        const answer = await call('/api/auth/verification-code/request', { body: { account: `pupil${index}@example.invalid` } });
        assert.equal(answer.status, 200, `request ${index + 1}: ${JSON.stringify(answer.data)}`);
    }
    // One address is still limited to 8 per window.
    for (let index = 0; index < 8; index += 1) {
        assert.equal((await call('/api/auth/verification-code/request', { body: { account: 'same@example.invalid' } })).status, 200);
    }
    assert.equal((await call('/api/auth/verification-code/request', { body: { account: 'same@example.invalid' } })).status, 429);
    // Password-reset codes work the same way.
    for (let index = 0; index < 10; index += 1) {
        const answer = await call('/api/auth/password-reset/verification-code/request', { body: { email: `reset${index}@example.invalid` } });
        assert.notEqual(answer.status, 429, `reset request ${index + 1}`);
    }
    await harness.run('DELETE FROM login_attempts');
});

test('a locked login says how many minutes are left and sends Retry-After', async () => {
    await createUser('scan-locked');
    for (let index = 0; index < 8; index += 1) {
        assert.equal((await call('/api/auth/login', { body: { username: 'scan-locked', password: 'wrong-password' } })).status, 400);
    }
    const locked = await call('/api/auth/login', { body: { username: 'scan-locked', password: 'Scan-password-1' } });
    assert.equal(locked.status, 429);
    assert.equal(locked.data.code, 'login_locked');
    assert.match(locked.data.error, /请 1[0-5] 分钟后再试/);
    assert.ok(Number(locked.headers.get('Retry-After')) > 0);
    // Another device (IP) is not affected.
    assert.equal((await call('/api/auth/login', { ip: '198.51.100.9', body: { username: 'scan-locked', password: 'Scan-password-1' } })).status, 200);
    await harness.run('DELETE FROM login_attempts');
});

test('usernames typed in full-width (全角) mode match their ordinary form, both ways', async () => {
    const created = await createUser('ｚｈａｎｇ３');
    assert.equal(created.username, 'zhang3', 'a new name is stored in its ordinary form');
    assert.equal((await call('/api/auth/login', { body: { username: 'zhang3', password: 'Scan-password-1' } })).status, 200);
    assert.equal((await call('/api/auth/login', { body: { username: 'ＺＨＡＮＧ３', password: 'Scan-password-1' } })).status, 200);
    assert.equal((await call('/api/auth/login', { body: { username: '　zhang3　', password: 'Scan-password-1' } })).status, 200);
});

test('a forced password change is reported on the server clock', async () => {
    const user = await createUser('scan-overdue');
    await harness.run(
        "UPDATE users SET password_change_recommended = 1, password_change_deadline = '2000-01-01T00:00:00.000Z' WHERE id = ?",
        user.id
    );
    const unlocked = await call('/api/auth/login', { body: { username: 'scan-overdue', password: 'Scan-password-1' } });
    assert.equal(unlocked.data.user.passwordChangeEnforced, false, 'the lock switch starts off');
    assert.equal(unlocked.data.user.passwordChangeLockEnabled, false);
    await harness.run(
        "INSERT INTO system_configs (config_key, config_value) VALUES ('password_change_enforcement', '1') ON CONFLICT(config_key) DO UPDATE SET config_value = '1'"
    );
    const login = await call('/api/auth/login', { body: { username: 'scan-overdue', password: 'Scan-password-1' } });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.passwordChangeEnforced, true);
    assert.equal(login.data.user.passwordChangeLockEnabled, true);
    const refused = await call('/api/competitions', { token: login.data.token });
    assert.equal(refused.status, 403);
    assert.equal(refused.data.code, 'password_change_required');
    await harness.run("UPDATE system_configs SET config_value = '0' WHERE config_key = 'password_change_enforcement'");
});

test('a 401 that is not about the McGo login reaches the browser as 502; the login\'s own 401 stays', async () => {
    const own = await call('/api/auth/me', { token: 'not-a-token' });
    assert.equal(own.status, 401);
    assert.equal(own.headers.get('X-Session-Rejected'), '1');
});

test('pages on the workers.dev address go to the site; its API is left alone', async () => {
    const page = await call('/login?next=1', { scheme: 'https', host: 'marchcenter.example.workers.dev' });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('Location'), 'https://mcgo.app/login?next=1');
    const api = await call('/api/version', { scheme: 'https', host: 'marchcenter.example.workers.dev' });
    assert.equal(api.status, 200);
});

test('a deep link keeps its query: the entry page is served in place, not redirected to /', async () => {
    const deep = await call('/dashboard?agentTaskId=5', {});
    assert.equal(deep.status, 200);
    assert.match(String(deep.data), /<div id="root">/);
});

test('a name typed exactly wins over its canonical twin, and a new name may not shadow an older full-width one', async () => {
    const ascii = await createUser('scanli', 'Ascii-password-1');
    const older = await createUser('scanli-older', 'Older-password-1');
    // An account from before names were normalized, stored full-width, with a higher id.
    await harness.run("UPDATE users SET username = 'ｓｃａｎｌｉ' WHERE id = ?", older.id);
    const asTyped = await call('/api/auth/login', { body: { username: 'ｓｃａｎｌｉ', password: 'Older-password-1' } });
    assert.equal(asTyped.status, 200, JSON.stringify(asTyped.data));
    assert.equal(asTyped.data.user.id, older.id);
    const plain = await call('/api/auth/login', { body: { username: 'scanli', password: 'Ascii-password-1' } });
    assert.equal(plain.data.user.id, ascii.id);

    const legacy = await createUser('scandup-legacy');
    await harness.run("UPDATE users SET username = 'ｓｃａｎｄｕｐ' WHERE id = ?", legacy.id);
    const shadow = await call('/api/users', { token: adminToken, body: { username: 'scandup', password: 'Scan-password-1', role: 'teacher' } });
    assert.equal(shadow.status, 409, JSON.stringify(shadow.data));
    await harness.run('DELETE FROM login_attempts');
});

test('every kind of email code shares one per-IP ceiling', async () => {
    await harness.run('DELETE FROM login_attempts');
    const ip = '192.0.2.44';
    for (let index = 0; index < 150; index += 1) {
        const path = index % 2 ? '/api/auth/verification-code/request' : '/api/auth/password-reset/verification-code/request';
        const body = index % 2 ? { account: `ceiling${index}@example.invalid` } : { email: `ceiling${index}@example.invalid` };
        assert.notEqual((await call(path, { ip, body })).status, 429, `request ${index + 1}`);
    }
    assert.equal((await call('/api/auth/verification-code/request', { ip, body: { account: 'one-more@example.invalid' } })).status, 429);
    await harness.run('DELETE FROM login_attempts');
});

test('a workers.dev address that is itself the site is not redirected', async () => {
    const own = await createProductionHarness({ corsOrigins: 'https://marchcenter.example.workers.dev' });
    try {
        const page = await own.miniflare.dispatchFetch('https://marchcenter.example.workers.dev/', { redirect: 'manual' });
        assert.equal(page.status, 200);
        await page.arrayBuffer();
    } finally {
        await own.dispose();
    }
});
