import assert from 'node:assert/strict';
import test from 'node:test';
import {
    deletePlatformClass,
    issueManualCredential,
    normalizeAccountManagementConfig
} from '../../../server/utils/accountManagementApi.js';

// Manual credential extraction showed only "服务器内部错误": the executor's 500
// was passed through as 500, which the Worker response layer replaces with a
// generic message. Executor failures must reach routes as non-500 statuses
// that keep the real message and request id.

function executorConfig(overrides = {}) {
    return normalizeAccountManagementConfig({
        id: 'svc', name: 'executor', enabled: true,
        endpointUrl: 'http://executor.invalid', authMode: 'hmac',
        signingSecret: 'test-hmac-secret', ...overrides
    });
}

const MAPPING = {
    enabled: true, apiId: 'svc', databaseName: 'cloud_training', classTable: 'user_class',
    classNameColumn: 'uc_name', classIdColumn: 'id', userTable: 'user_info', userClassColumn: 'class_id'
};

const callExecutor = () => deletePlatformClass(executorConfig(), { className: 'c1', mapping: MAPPING });

function stubFetch(respond) {
    const original = globalThis.fetch;
    globalThis.fetch = async (url, options = {}) => respond(String(url), options);
    return () => { globalThis.fetch = original; };
}

function json(body, status) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('an executor 500 becomes 502 and keeps its message and request id', async () => {
    const restore = stubFetch(() => json({
        error: '数据库操作失败（阶段 update_password）：Invalid column name',
        code: 'internal_error',
        requestId: 'abc123'
    }, 500));
    try {
        await assert.rejects(callExecutor(), error => {
            assert.equal(error.statusCode, 502);
            assert.equal(error.upstreamStatus, 500);
            assert.equal(error.code, 'internal_error');
            assert.equal(error.requestId, 'abc123');
            assert.match(error.message, /数据库操作失败.*请求编号：abc123/);
            return true;
        });
    } finally { restore(); }
});

test('executor 4xx statuses keep their meaning', async () => {
    const restore = stubFetch(() => json({ error: '账号不存在', code: 'account_not_found', requestId: 'r1' }, 404));
    try {
        await assert.rejects(callExecutor(), error => {
            assert.equal(error.statusCode, 404);
            assert.equal(error.code, 'account_not_found');
            return true;
        });
    } finally { restore(); }
});

test('a non-JSON executor response is reported with its HTTP status', async () => {
    const restore = stubFetch(() => new Response('<html>Service Unavailable</html>', {
        status: 503, headers: { 'Content-Type': 'text/html' }
    }));
    try {
        await assert.rejects(callExecutor(), error => {
            assert.equal(error.statusCode, 502);
            assert.equal(error.code, 'account_api_invalid_response');
            assert.match(error.message, /HTTP 503/);
            return true;
        });
    } finally { restore(); }
});

test('an unreachable executor is a gateway error, not an internal error', async () => {
    const restore = stubFetch(() => { throw new TypeError('fetch failed'); });
    try {
        await assert.rejects(callExecutor(), error => {
            assert.ok([502, 504].includes(error.statusCode), `status ${error.statusCode}`);
            assert.match(error.message, /无法连接账号管理 API/);
            return true;
        });
    } finally { restore(); }
});

test('manual extraction without saved database connections explains what to do', async () => {
    let called = false;
    const restore = stubFetch(() => { called = true; return json({}, 200); });
    try {
        await assert.rejects(issueManualCredential(executorConfig(), 'net', 'teacher01'), error => {
            assert.equal(error.statusCode, 409);
            assert.equal(error.code, 'database_config_missing');
            assert.match(error.message, /保存数据库配置/);
            return true;
        });
        assert.equal(called, false, '未保存数据库配置时不应请求执行端');
    } finally { restore(); }
});
