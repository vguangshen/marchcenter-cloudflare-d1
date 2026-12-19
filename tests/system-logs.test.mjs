import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { runWithRuntime } from '../server/config/runtime.js';
import { categoryForRoute, pruneSystemLogs, sanitizeLogDetails } from '../server/services/systemLogs.js';

test('log details never keep secrets and stay bounded', () => {
    const details = sanitizeLogDetails({
        competitionId: 3,
        password: 'hunter2',
        signingSecret: 'abc',
        headers: { Authorization: 'Bearer x', 'content-type': 'json', Cookie: 'sid=1' },
        nested: { accessToken: 't', restoreOriginalPasswordCiphertext: 'c', className: 'mcteacher', SOAPPassword: 'p' },
        long: 'x'.repeat(5000),
        list: Array.from({ length: 30 }, (_, index) => index)
    });
    assert.equal(details.competitionId, 3);
    assert.equal(details.password, '[已隐藏]');
    assert.equal(details.signingSecret, '[已隐藏]');
    assert.equal(details.headers.Authorization, '[已隐藏]');
    assert.equal(details.headers.Cookie, '[已隐藏]');
    assert.equal(details.headers['content-type'], 'json');
    assert.equal(details.nested.accessToken, '[已隐藏]');
    assert.equal(details.nested.restoreOriginalPasswordCiphertext, '[已隐藏]');
    assert.equal(details.nested.SOAPPassword, '[已隐藏]');
    assert.equal(details.nested.className, 'mcteacher');
    assert.equal(details.long.length, 2000);
    assert.equal(details.list.length, 21);
    assert.match(details.list.at(-1), /另有 10 项/);
});

test('fields that only contain a secret-like word stay readable', () => {
    const details = sanitizeLogDetails({
        passRate: 0.8,
        bypass: true,
        tokenExpiresAt: '2026-12-31',
        cipherAlgorithm: 'aes-256-gcm',
        manualCredentialEnabled: true,
        signatureMode: 'hmac',
        credentials: { username: 'mcteacher', password: 'secret-value' },
        token: { expiresAt: 123, value: 'abc' }
    });
    assert.equal(details.passRate, 0.8);
    assert.equal(details.bypass, true);
    assert.equal(details.tokenExpiresAt, '2026-12-31');
    assert.equal(details.cipherAlgorithm, 'aes-256-gcm');
    assert.equal(details.manualCredentialEnabled, true);
    assert.equal(details.signatureMode, 'hmac');
    // A container is searched rather than blanked: its secrets stay hidden.
    assert.deepEqual(details.credentials, { username: 'mcteacher', password: '[已隐藏]' });
    assert.deepEqual(details.token, { expiresAt: 123, value: 'abc' });
});

test('errors keep their stack and cause chain', () => {
    const root = Object.assign(new Error('getaddrinfo ENOTFOUND platform.example'), { code: 'ENOTFOUND' });
    const middle = new TypeError('fetch failed', { cause: root });
    const error = Object.assign(new Error('平台请求失败', { cause: middle }), { code: 'PLATFORM_DOWN', status: 502 });
    const details = sanitizeLogDetails(error);
    assert.equal(details.name, 'Error');
    assert.equal(details.message, '平台请求失败');
    assert.equal(details.code, 'PLATFORM_DOWN');
    assert.equal(details.status, 502);
    assert.match(details.stack, /平台请求失败/);
    assert.ok(details.stack.length <= 2000);
    assert.deepEqual(details.cause, [
        { name: 'TypeError', message: 'fetch failed' },
        { name: 'Error', code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND platform.example' }
    ]);

    const looped = new Error('a');
    looped.cause = looped;
    assert.equal(sanitizeLogDetails(looped).cause, undefined);
    let deep = new Error('e0');
    for (let index = 1; index <= 8; index += 1) deep = new Error(`e${index}`, { cause: deep });
    assert.equal(sanitizeLogDetails(deep).cause.length, 5);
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

// Just enough of the D1 binding for pool.query and pool.batch.
function fakeD1(database) {
    const statement = (sql, params = []) => ({
        bind: (...values) => statement(sql, values),
        all: async () => ({ results: database.prepare(sql).all(...params) }),
        run: async () => {
            const result = database.prepare(sql).run(...params);
            return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
        }
    });
    return {
        prepare: sql => statement(sql),
        batch: async statements => Promise.all(statements.map(item => item.run()))
    };
}

async function logDatabase() {
    const database = new DatabaseSync(':memory:');
    database.exec(await readFile(new URL('../migrations/0067_system_logs.sql', import.meta.url), 'utf8'));
    const insert = database.prepare(`INSERT INTO system_logs (fingerprint, level, category, source, message, last_seen_at, resolved_at)
        VALUES (?, ?, 'api', 'GET /x', ?, datetime('now', ?), ?)`);
    return { database, insert };
}

test('trimming to the row cap drops handled entries, then warnings, before open errors', async () => {
    const { database, insert } = await logDatabase();
    // Open errors are the oldest, so a plain newest-first cap would drop them.
    insert.run('e1', 'error', 'open error 1', '-5 days', null);
    insert.run('e2', 'error', 'open error 2', '-4 days', null);
    insert.run('w1', 'warning', 'open warning', '-1 days', null);
    insert.run('i1', 'info', 'open info', '-2 days', null);
    insert.run('r1', 'error', 'handled', '-1 hours', new Date().toISOString().slice(0, 19).replace('T', ' '));
    const env = { DB: fakeD1(database), SYSTEM_LOG_MAX_ROWS: '3' };
    await runWithRuntime(env, {}, () => pruneSystemLogs());
    const kept = database.prepare('SELECT fingerprint FROM system_logs ORDER BY fingerprint').all().map(row => row.fingerprint);
    assert.deepEqual(kept, ['e1', 'e2', 'w1']);
});

test('retention windows come from Worker variables with the old defaults', async () => {
    const { database, insert } = await logDatabase();
    insert.run('old', 'error', 'old open', '-60 days', null);
    insert.run('handled', 'error', 'handled', '-1 days', 'resolved below');
    database.exec("UPDATE system_logs SET resolved_at = datetime('now', '-10 days') WHERE fingerprint = 'handled'");
    await runWithRuntime({ DB: fakeD1(database) }, {}, () => pruneSystemLogs());
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM system_logs').get().n, 2, 'defaults keep 60-day open and 10-day handled rows');

    await runWithRuntime({
        DB: fakeD1(database), SYSTEM_LOG_MAX_RETENTION_DAYS: '30', SYSTEM_LOG_RESOLVED_RETENTION_DAYS: '7'
    }, {}, () => pruneSystemLogs());
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM system_logs').get().n, 0);

    // Invalid values fall back to the defaults.
    insert.run('again', 'error', 'old open', '-60 days', null);
    await runWithRuntime({ DB: fakeD1(database), SYSTEM_LOG_MAX_RETENTION_DAYS: 'zero' }, {}, () => pruneSystemLogs());
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM system_logs').get().n, 1);
});
