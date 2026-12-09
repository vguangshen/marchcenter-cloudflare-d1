import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryForRoute, sanitizeLogDetails } from '../server/services/systemLogs.js';

test('log details never keep secrets and stay bounded', () => {
    const details = sanitizeLogDetails({
        competitionId: 3,
        password: 'hunter2',
        signingSecret: 'abc',
        headers: { Authorization: 'Bearer x', 'content-type': 'json' },
        nested: { accessToken: 't', restoreOriginalPasswordCiphertext: 'c', className: 'mcteacher' },
        long: 'x'.repeat(5000),
        list: Array.from({ length: 30 }, (_, index) => index)
    });
    assert.equal(details.competitionId, 3);
    assert.equal(details.password, '[已隐藏]');
    assert.equal(details.signingSecret, '[已隐藏]');
    assert.equal(details.headers.Authorization, '[已隐藏]');
    assert.equal(details.headers['content-type'], 'json');
    assert.equal(details.nested.accessToken, '[已隐藏]');
    assert.equal(details.nested.restoreOriginalPasswordCiphertext, '[已隐藏]');
    assert.equal(details.nested.className, 'mcteacher');
    assert.ok(details.long.length <= 600);
    assert.equal(details.list.length, 21);
    assert.match(details.list.at(-1), /另有 10 项/);
    assert.deepEqual(sanitizeLogDetails(new Error('boom')), { name: 'Error', message: 'boom' });
});

test('API routes map to the log categories the page filters by', () => {
    assert.equal(categoryForRoute('/api/sso/class/remove'), 'class_delete');
    assert.equal(categoryForRoute('/api/sso/module/init'), 'class_delete');
    assert.equal(categoryForRoute('/api/sso/execute/stream'), 'sso');
    assert.equal(categoryForRoute('/api/sso-config/:id'), 'sso');
    assert.equal(categoryForRoute('/api/paas-v2/result'), 'agent');
    assert.equal(categoryForRoute('/api/account-management/services'), 'account_api');
    assert.equal(categoryForRoute('/api/auth/login'), 'auth');
    assert.equal(categoryForRoute('/api/users/:id'), 'api');
});
