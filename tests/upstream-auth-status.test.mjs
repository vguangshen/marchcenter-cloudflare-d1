// The browser logs out on any 401, so only the McGo login's own rejections may
// be 401; one passed on from an outside platform becomes 502.
import test from 'node:test';
import assert from 'node:assert/strict';
import express, { SESSION_REJECTED_HEADER } from '../server/compat/express.js';

function appWith(handler) {
    const app = express();
    app.get('/api/probe', handler);
    return app;
}

const call = app => app.handle(new Request('http://local/api/probe'));

test('a 401 from an outside platform is sent as 502', async () => {
    const response = await call(appWith((_req, res) => res.status(401).json({ error: '平台密钥无效' })));
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.error, '平台密钥无效');
    assert.equal(body.code, 'upstream_auth_failed');
});

test('a plain-text 401 is sent as 502 too', async () => {
    assert.equal((await call(appWith((_req, res) => res.status(401).send('denied')))).status, 502);
});

test('the login\'s own 401 stays 401', async () => {
    const response = await call(appWith((_req, res) => res.status(401).setHeader(SESSION_REJECTED_HEADER, '1').json({ error: '未登录' })));
    assert.equal(response.status, 401);
});
