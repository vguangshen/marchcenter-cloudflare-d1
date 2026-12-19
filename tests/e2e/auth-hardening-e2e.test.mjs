import assert from 'node:assert/strict';
import test from 'node:test';
import { createProductionHarness, E2E_JWT_SECRET } from './helpers/productionHarness.mjs';

/** The HMAC the server stores for an email code (see server/utils/verificationCode.js). */
async function bindingCodeHash(userId, email, code, purpose = 'bind_email') {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(E2E_JWT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`${purpose}:${userId}\n${email}:${code}`));
    return Buffer.from(digest).toString('hex');
}

async function request(harness, pathname, { token, method, body } = {}) {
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
    return { response, status: response.status, data, text };
}

test('bootstrap secret and default reset password require a password change before any other access', async () => {
    const harness = await createProductionHarness({ bootstrapSecret: 'bootstrap-e2e-secret' });
    try {
        await harness.database.prepare('DELETE FROM users').run();

        const setup = await request(harness, '/api/auth/setup-status');
        assert.equal(setup.status, 200);
        assert.equal(setup.data.initialized, false);
        assert.equal(setup.data.bootstrapSecretConfigured, true);

        const registration = {
            username: 'first-admin',
            email: 'first-admin@example.invalid',
            password: 'First-admin-password-1'
        };
        const denied = await request(harness, '/api/auth/register', {
            body: { ...registration, bootstrapSecret: 'wrong-secret' }
        });
        assert.equal(denied.status, 403);
        assert.equal(denied.data.code, 'bootstrap_authorization_required');

        const initialized = await request(harness, '/api/auth/register', {
            body: { ...registration, bootstrapSecret: 'bootstrap-e2e-secret' }
        });
        assert.equal(initialized.status, 201);
        assert.equal(initialized.data.role, 'super_admin');

        const adminLogin = await request(harness, '/api/auth/login', {
            body: { username: registration.username, password: registration.password }
        });
        assert.equal(adminLogin.status, 200);
        const adminToken = adminLogin.data.token;
        assert.ok(adminToken);

        const created = await request(harness, '/api/users', {
            token: adminToken,
            body: {
                username: 'temporary-user',
                password: 'Original-password-1',
                role: 'teacher'
            }
        });
        assert.equal(created.status, 200, 'administrators may create an account without an email');

        const oldLogin = await request(harness, '/api/auth/login', {
            body: { username: 'temporary-user', password: 'Original-password-1' }
        });
        assert.equal(oldLogin.status, 200);
        assert.equal(oldLogin.data.user.email, null);
        assert.equal(oldLogin.data.user.passwordChangeRecommended, true,
            'an administrator-chosen initial password is flagged for change');
        const createdDeadline = Date.parse(oldLogin.data.user.passwordChangeDeadline);
        assert.ok(Math.abs(createdDeadline - (Date.now() + 7 * 24 * 60 * 60 * 1000)) < 60_000, 'seven-day reminder period');
        assert.equal((await request(harness, '/api/competitions', { token: oldLogin.data.token })).status, 200,
            'the reminder period does not block the workbench');

        const badEmail = await request(harness, '/api/users/me/email', {
            token: oldLogin.data.token, method: 'PATCH', body: { email: 'not-an-email' }
        });
        assert.equal(badEmail.status, 400);
        const takenEmail = await request(harness, '/api/users/me/email', {
            token: oldLogin.data.token, method: 'PATCH', body: { email: 'FIRST-ADMIN@example.invalid' }
        });
        assert.equal(takenEmail.status, 409, 'another account already uses this email');
        const unsent = await request(harness, '/api/users/me/email/code', {
            token: oldLogin.data.token, body: { email: 'temporary-user@example.invalid' }
        });
        assert.equal(unsent.status, 503, 'binding codes need a configured mail service');
        const unverified = await request(harness, '/api/users/me/email', {
            token: oldLogin.data.token, method: 'PATCH', body: { email: 'temporary-user@example.invalid' }
        });
        assert.equal(unverified.status, 400, 'an email is never bound without its inbox code');
        // Stand in for the delivered message: store the code the mail would carry.
        const codeHash = await bindingCodeHash(created.data.id, 'temporary-user@example.invalid', '135790');
        await harness.database.prepare(`INSERT INTO login_verification_codes (user_id, purpose, code_hash, requested_at, expires_at)
            VALUES (?, 'bind_email', ?, ?, ?)`).bind(created.data.id, codeHash, Date.now(), Date.now() + 600_000).run();
        const wrongCode = await request(harness, '/api/users/me/email', {
            token: oldLogin.data.token, method: 'PATCH', body: { email: 'temporary-user@example.invalid', code: '000000' }
        });
        assert.equal(wrongCode.status, 400);
        const otherInbox = await request(harness, '/api/users/me/email', {
            token: oldLogin.data.token, method: 'PATCH', body: { email: 'someone-else@example.invalid', code: '135790' }
        });
        assert.equal(otherInbox.status, 400, 'a code only binds the address it was sent to');
        const bound = await request(harness, '/api/users/me/email', {
            token: oldLogin.data.token, method: 'PATCH', body: { email: ' Temporary-User@Example.invalid ', code: '135790' }
        });
        assert.equal(bound.status, 200, bound.text);
        assert.equal(bound.data.user.email, 'temporary-user@example.invalid');
        // A signed-in session replaces its email with a code from the new inbox alone.
        const storeCode = async (purpose, email, code) => {
            const hash = await bindingCodeHash(created.data.id, email, code, purpose);
            await harness.database.prepare(`INSERT INTO login_verification_codes (user_id, purpose, code_hash, requested_at, expires_at)
                VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, purpose) DO UPDATE SET code_hash = excluded.code_hash,
                requested_at = excluded.requested_at, expires_at = excluded.expires_at, attempt_count = 0, consumed_at = NULL`)
                .bind(created.data.id, purpose, hash, Date.now(), Date.now() + 600_000).run();
        };
        const changeEmail = body => request(harness, '/api/users/me/email', { token: oldLogin.data.token, method: 'PATCH', body });
        const sameEmail = await changeEmail({ email: 'temporary-user@example.invalid', code: '135790' });
        assert.equal(sameEmail.status, 400, 'the new address must differ from the bound one');
        assert.equal((await request(harness, '/api/users/me/email/current-code', { token: oldLogin.data.token, body: {} })).status, 404,
            'the current inbox is no longer asked for a code');
        await storeCode('bind_email', 'other@example.invalid', '112233');
        const wrongNew = await changeEmail({ email: 'other@example.invalid', code: '000000' });
        assert.equal(wrongNew.status, 400);
        assert.match(wrongNew.data.error, /新邮箱验证码/);
        const otherNew = await changeEmail({ email: 'third@example.invalid', code: '112233' });
        assert.equal(otherNew.status, 400, 'a code only replaces the email with the address it was sent to');
        const emailChanged = await changeEmail({ email: 'Other@Example.invalid', code: '112233' });
        assert.equal(emailChanged.status, 200, emailChanged.text);
        assert.equal(emailChanged.data.user.email, 'other@example.invalid');
        const { results: leftover } = await harness.database.prepare(
            `SELECT purpose FROM login_verification_codes WHERE user_id = ? AND purpose IN ('bind_email', 'confirm_email_change')`
        ).bind(created.data.id).all();
        assert.deepEqual(leftover, [], 'the code is spent once the email changes');

        const reset = await request(harness, `/api/users/${created.data.id}/reset-password`, {
            token: adminToken,
            method: 'PATCH',
            body: {}
        });
        assert.equal(reset.status, 200);
        assert.equal(reset.response.headers.get('cache-control'), 'no-store');
        assert.equal(reset.data.passwordChangeRecommended, true);
        assert.equal(reset.data.resetPassword, '123456');
        assert.equal(reset.data.revokeMode, 'immediate');
        assert.equal('temporaryPassword' in reset.data, false);
        assert.equal('expiresAt' in reset.data, false);

        const revoked = await request(harness, '/api/auth/me', { token: oldLogin.data.token });
        assert.equal(revoked.status, 401);

        const resetPasswordLogin = await request(harness, '/api/auth/login', {
            body: { username: 'temporary-user', password: reset.data.resetPassword }
        });
        assert.equal(resetPasswordLogin.status, 200);
        assert.equal(resetPasswordLogin.data.user.passwordChangeRecommended, true);
        assert.equal(resetPasswordLogin.data.user.passwordChangeDeadline, reset.data.passwordChangeDeadline);
        assert.equal((await request(harness, '/api/competitions', { token: resetPasswordLogin.data.token })).status, 200,
            'a reset is also only a reminder during the grace period');

        await harness.database.prepare('UPDATE users SET password_change_deadline = ? WHERE id = ?')
            .bind(new Date(Date.now() - 1000).toISOString(), created.data.id).run();
        // The lock is a super-administrator switch and starts off: overdue is still only a reminder.
        const policy = await request(harness, '/api/users/password-policy', { token: adminToken });
        assert.equal(policy.status, 200);
        assert.equal(policy.data.lockEnabled, false);
        assert.equal((await request(harness, '/api/competitions', { token: resetPasswordLogin.data.token })).status, 200,
            'an overdue reminder does not lock the account while the switch is off');
        assert.equal((await request(harness, '/api/users/password-policy', {
            token: resetPasswordLogin.data.token, method: 'PATCH', body: { lockEnabled: true }
        })).status, 403, 'only a super administrator may turn the lock on');
        const enabled = await request(harness, '/api/users/password-policy', {
            token: adminToken, method: 'PATCH', body: { lockEnabled: true }
        });
        assert.equal(enabled.status, 200);
        assert.equal(enabled.data.lockEnabled, true);
        assert.equal(enabled.data.extendedAccounts, 1, 'accounts overdue while the switch was off get a fresh grace period');
        assert.equal((await request(harness, '/api/competitions', { token: resetPasswordLogin.data.token })).status, 200);
        const again = await request(harness, '/api/users/password-policy', {
            token: adminToken, method: 'PATCH', body: { lockEnabled: true }
        });
        assert.equal(again.data.extendedAccounts, 0, 'saving the switch while on does not extend deadlines');
        await harness.database.prepare('UPDATE users SET password_change_deadline = ? WHERE id = ?')
            .bind(new Date(Date.now() - 1000).toISOString(), created.data.id).run();
        for (const [pathname, method] of [['/api/competitions', 'GET'], ['/api/users/me/theme', 'GET'], ['/api/content/updates', 'GET']]) {
            const blocked = await request(harness, pathname, { token: resetPasswordLogin.data.token, method });
            assert.equal(blocked.status, 403, pathname);
            assert.equal(blocked.data.code, 'password_change_required');
        }
        const keepsDefault = await request(harness, '/api/auth/change-password', {
            token: resetPasswordLogin.data.token, body: { password: '123456' }
        });
        assert.equal(keepsDefault.status, 400);

        const identityStillAvailable = await request(harness, '/api/auth/me', { token: resetPasswordLogin.data.token });
        assert.equal(identityStillAvailable.status, 200);
        assert.equal(identityStillAvailable.data.user.passwordChangeRecommended, true);

        const nextLoginStillReminds = await request(harness, '/api/auth/login', {
            body: { username: 'temporary-user', password: reset.data.resetPassword }
        });
        assert.equal(nextLoginStillReminds.status, 200);
        assert.equal(nextLoginStillReminds.data.user.passwordChangeRecommended, true);

        const otherDevice = await request(harness, '/api/auth/login', {
            body: { username: 'temporary-user', password: reset.data.resetPassword }
        });
        assert.equal(otherDevice.status, 200);
        const changed = await request(harness, '/api/auth/change-password', {
            token: resetPasswordLogin.data.token,
            body: { password: 'Permanent-password-2' }
        });
        assert.equal(changed.status, 200);
        assert.ok(changed.data.token, 'the changing tab receives a replacement token');
        for (const staleToken of [resetPasswordLogin.data.token, otherDevice.data.token]) {
            const stale = await request(harness, '/api/auth/me', { token: staleToken });
            assert.equal(stale.status, 401, 'a password change signs out every earlier session');
        }
        const rotated = await request(harness, '/api/auth/me', { token: changed.data.token });
        assert.equal(rotated.status, 200);
        assert.equal(rotated.data.user.passwordChangeRecommended, false);
        assert.equal((await request(harness, '/api/competitions', { token: changed.data.token })).status, 200,
            'the account is unlocked once the password is changed');

        const resetPasswordRejected = await request(harness, '/api/auth/login', {
            body: { username: 'temporary-user', password: reset.data.resetPassword }
        });
        assert.equal(resetPasswordRejected.status, 400);

        const permanentLogin = await request(harness, '/api/auth/login', {
            body: { username: 'temporary-user', password: 'Permanent-password-2' }
        });
        assert.equal(permanentLogin.status, 200);
        assert.equal(permanentLogin.data.user.passwordChangeRecommended, false);

        const signedOut = await request(harness, '/api/auth/logout', { token: permanentLogin.data.token, body: {} });
        assert.equal(signedOut.status, 200);
        const afterLogout = await request(harness, '/api/auth/me', { token: permanentLogin.data.token });
        assert.equal(afterLogout.status, 401, 'logout revokes the token on the server');
        const stillSignedIn = await request(harness, '/api/auth/me', { token: changed.data.token });
        assert.equal(stillSignedIn.status, 200, 'logout only ends the current session');

        await request(harness, `/api/users/${created.data.id}/status`, {
            token: adminToken, method: 'PATCH', body: { is_disabled: true }
        });
        const wrongPasswordDisabled = await request(harness, '/api/auth/login', {
            body: { username: 'temporary-user', password: 'not-the-password' }
        });
        assert.equal(wrongPasswordDisabled.status, 400, 'disabled state is not revealed without the password');
        const rightPasswordDisabled = await request(harness, '/api/auth/login', {
            body: { username: 'temporary-user', password: 'Permanent-password-2' }
        });
        assert.equal(rightPasswordDisabled.status, 403);
    } finally {
        await harness.dispose();
    }
});

test('the saved reset session policy decides when earlier sessions end', async () => {
    const harness = await createProductionHarness();
    try {
        await harness.seedUser({ id: 40, username: 'policy-teacher', role: 'teacher' });
        const before = await harness.issueToken({ id: 40, username: 'policy-teacher', role: 'teacher' });
        const policy = await harness.api('/api/users/me/reset-session-policy', { method: 'PATCH', body: { revokeMode: '1d' } });
        assert.equal(policy.status, 200, policy.text);
        const reset = await harness.api('/api/users/40/reset-password', { method: 'PATCH', body: {} });
        assert.equal(reset.status, 200, reset.text);
        assert.equal(reset.data.revokeMode, '1d');
        assert.ok(Date.parse(reset.data.revokeAt) > Date.now() + 23 * 60 * 60 * 1000);
        assert.equal((await request(harness, '/api/auth/me', { token: before })).status, 200, 'old session survives the grace period');

        await harness.api('/api/users/me/reset-session-policy', { method: 'PATCH', body: { revokeMode: 'immediate' } });
        const immediate = await harness.api('/api/users/40/reset-password', { method: 'PATCH', body: {} });
        assert.equal(immediate.data.revokeMode, 'immediate');
        assert.equal((await request(harness, '/api/auth/me', { token: before })).status, 401);
    } finally {
        await harness.dispose();
    }
});

test('a missing revoked-session table fails closed instead of trusting every session', async () => {
    const harness = await createProductionHarness();
    try {
        await harness.run('DROP TABLE revoked_sessions');
        const me = await harness.api('/api/auth/me');
        assert.equal(me.status, 503);
        assert.equal(me.data.code, 'auth_backend_unavailable');
        assert.equal((await harness.api('/api/ready')).status, 503, 'readiness reports the missing migration');
        assert.equal((await harness.api('/api/auth/logout', { body: {} })).status, 503);
    } finally {
        await harness.dispose();
    }
});
