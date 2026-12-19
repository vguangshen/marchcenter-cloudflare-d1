// A 500 keeps its real reason for the super administrator only;
// administrators, teachers and students see the generic text and the request id.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from '../server/compat/express.js';

function appAs(role, handler) {
    const app = express();
    app.use((req, _res, next) => {
        req.user = role ? { id: 1, role } : null;
        next();
    });
    app.get('/api/probe', handler);
    return app;
}

const call = async app => {
    const response = await app.handle(new Request('http://local/api/probe'));
    return { status: response.status, body: await response.json() };
};

const answers500 = (_req, res) => res.status(500).json({ error: '数据库连接失败：D1_ERROR timeout' });
const throws = () => { throw new Error('读取配置失败：no such column x'); };
const throws503 = () => { throw Object.assign(new Error('上游执行器不可用'), { status: 503 }); };

for (const role of ['super_admin']) {
    test(`${role} sees the real reason of a 500`, async () => {
        const { status, body } = await call(appAs(role, answers500));
        assert.equal(status, 500);
        assert.equal(body.error, '数据库连接失败：D1_ERROR timeout');
        assert.equal(body.code, 'internal_error');
        assert.match(body.requestId, /^[0-9a-f-]{36}$/);
    });

    test(`${role} sees the message of a thrown error`, async () => {
        assert.equal((await call(appAs(role, throws))).body.error, '读取配置失败：no such column x');
        const unavailable = await call(appAs(role, throws503));
        assert.equal(unavailable.status, 503);
        assert.equal(unavailable.body.error, '上游执行器不可用');
    });
}

for (const role of ['admin', 'teacher', 'student', null]) {
    test(`${role || 'anonymous'} gets the masked 500 with a request id`, async () => {
        for (const handler of [answers500, throws, throws503]) {
            const { body } = await call(appAs(role, handler));
            assert.equal(body.error, '服务器内部错误');
            assert.equal(body.code, 'internal_error');
            assert.ok(body.requestId);
        }
    });
}

test('the error hook still receives the real reason', async () => {
    const seen = [];
    const app = appAs('student', answers500);
    await app.handle(new Request('http://local/api/probe'), { onServerError: info => seen.push(info.message) });
    assert.deepEqual(seen, ['数据库连接失败：D1_ERROR timeout']);
});
