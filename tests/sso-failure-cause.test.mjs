import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    OfficialJavaHttpError,
    OfficialJavaResponseError,
    OfficialJavaTimeoutError,
    OfficialJavaTokenError,
    OfficialJavaTransportError,
    OfficialJumpConfigError,
    OfficialJumpExecutionError,
    OfficialSoapFaultError,
    OfficialSoapHttpError,
    OfficialSoapTransportError
} from '../server/utils/officialCompat/errors.js';
import { cleanPlatformMessage, describePlatformFailure } from '../server/utils/officialCompat/failureCause.js';

// executeOfficialJump wraps the adapter error and copies its code.
const wrapped = (cause, details = {}) => new OfficialJumpExecutionError('official-compat 执行失败', {
    cause, code: cause.code, details: { targetHost: 'train.example.edu', ...details }
});

test('an unreachable platform is named as the platform side, not the user network', () => {
    const failure = describePlatformFailure(wrapped(new OfficialSoapTransportError('IsStuExisted 网络请求失败', {
        cause: new TypeError('fetch failed')
    })));
    assert.equal(failure.cause, 'platform_unreachable');
    assert.equal(failure.side, 'platform');
    assert.equal(failure.sideLabel, '对方平台');
    assert.equal(failure.status, 502);
    assert.equal(failure.title, '竞赛平台连接失败');
    assert.match(failure.message, /连不上竞赛平台服务器/);
    assert.match(failure.message, /这不是你的网络问题/);
    assert.equal(failure.targetHost, 'train.example.edu');
    assert.doesNotMatch(failure.message, /official-compat/);
});

test('a bare fetch TypeError from the platform call counts as unreachable', () => {
    const failure = describePlatformFailure(new TypeError('Network connection lost.'));
    assert.equal(failure.cause, 'platform_unreachable');
    // Programming errors are not dressed up as network failures.
    assert.equal(describePlatformFailure(new TypeError("Cannot read properties of undefined (reading 'id')")), null);
    assert.equal(describePlatformFailure(new TypeError("Cannot read properties of undefined (reading 'socket')")), null);
});

test('timeouts, server errors and unreadable replies each get their own words', () => {
    const timeout = describePlatformFailure(wrapped(new OfficialJavaTimeoutError('tokenInfo 请求超时')));
    assert.equal(timeout.cause, 'platform_timeout');
    assert.equal(timeout.status, 504);
    assert.match(timeout.message, /长时间没有响应/);

    // The whole-launch deadline also covers MCGo's own waits: no side is named.
    const launchDeadline = describePlatformFailure(Object.assign(new Error('平台响应超时，请重试进入'), { status: 504, code: 'sso_timeout' }));
    assert.equal(launchDeadline.cause, 'launch_timeout');
    assert.equal(launchDeadline.side, null);
    assert.equal(launchDeadline.status, 504);
    assert.match(launchDeadline.message, /竞赛平台或 MCGo 处理较慢/);

    const http = describePlatformFailure(wrapped(new OfficialSoapHttpError('HTTP 502', { status: 502 })));
    assert.equal(http.cause, 'platform_error');
    assert.equal(http.httpStatus, 502);
    assert.match(http.message, /HTTP 502/);

    const javaHttp = describePlatformFailure(wrapped(new OfficialJavaHttpError('HTTP 500', { status: 500 })));
    assert.equal(javaHttp.httpStatus, 500);

    const empty = describePlatformFailure(wrapped(new OfficialJavaResponseError('getUserName 返回空字符串', {
        code: 'OFFICIAL_JAVA_EMPTY_RESPONSE'
    })));
    assert.equal(empty.cause, 'platform_bad_response');
    assert.match(empty.message, /无法识别/);
});

test('a platform refusal shows the platform reason, decoded and with secrets masked', () => {
    const refusal = new OfficialJumpExecutionError('official-compat 返回非成功 Result', {
        code: 'OFFICIAL_JUMP_RESULT_FAILURE',
        details: { targetHost: 'train.example.edu', resultCode: 10010, resultMessage: encodeURIComponent('该班级已到期，请联系管理员 password=abc123') }
    });
    const failure = describePlatformFailure(refusal);
    assert.equal(failure.cause, 'platform_rejected');
    assert.equal(failure.title, '竞赛平台拒绝请求');
    assert.equal(failure.platformMessage, '该班级已到期，请联系管理员 password=[已隐藏]');
    assert.equal(failure.message, '竞赛平台拒绝了这次登录：该班级已到期，请联系管理员 password=[已隐藏]');
    assert.doesNotMatch(JSON.stringify(failure), /abc123/);

    const silent = describePlatformFailure(new OfficialJumpExecutionError('official-compat 返回非成功 Result', {
        code: 'OFFICIAL_JUMP_RESULT_FAILURE', details: { resultMessage: '' }
    }));
    assert.match(silent.message, /没有说明原因/);

    const sync = describePlatformFailure(wrapped(new OfficialJavaResponseError('用户名已被占用', {
        operationName: 'getUserName', code: 'OFFICIAL_JAVA_USER_SYNC_FAILURE'
    })));
    assert.equal(sync.platformMessage, '用户名已被占用');
    assert.equal(sync.operationName, 'getUserName');
});

test('the deepest cause wins: exhausted token retries over a network failure is a network failure', () => {
    const refusedToken = new OfficialJavaTokenError('获取实训软件 token 三次失败', {
        code: 'OFFICIAL_JAVA_TOKEN_RETRIES_EXHAUSTED',
        cause: new OfficialJavaTokenError('获取实训软件 token 失败: 签名错误', { code: 'OFFICIAL_JAVA_TOKEN_RESULT_FAILURE' })
    });
    const credentials = describePlatformFailure(wrapped(refusedToken));
    assert.equal(credentials.cause, 'platform_credentials');
    assert.match(credentials.message, /接口凭证/);

    const unreachableToken = new OfficialJavaTokenError('获取实训软件 token 三次失败', {
        code: 'OFFICIAL_JAVA_TOKEN_RETRIES_EXHAUSTED',
        cause: new OfficialJavaTransportError('tokenInfo 网络请求失败')
    });
    assert.equal(describePlatformFailure(wrapped(unreachableToken)).cause, 'platform_unreachable');
});

test('configuration problems point to the administrator; unrelated errors are left alone', () => {
    const config = describePlatformFailure(new OfficialJumpConfigError('缺少平台地址', { code: 'OFFICIAL_BASE_URL_UNSUPPORTED' }));
    assert.equal(config.side, 'config');
    assert.equal(config.sideLabel, '平台配置');
    assert.match(config.message, /联系管理员/);

    const paasHttp = describePlatformFailure(new OfficialJumpConfigError('paasV2 GetTokenInfo 请求失败', {
        code: 'PAAS_V2_TOKEN_HTTP_FAILURE', details: { httpStatus: 503 }
    }));
    assert.equal(paasHttp.cause, 'platform_error');
    assert.equal(paasHttp.httpStatus, 503);

    assert.equal(describePlatformFailure(Object.assign(new Error('竞赛入口已更新，请重新进入'), { status: 409 })), null);
    assert.equal(describePlatformFailure(null), null);
});

test('platform reasons are cut to one short line', () => {
    assert.equal(cleanPlatformMessage('<b>账号\n不存在</b>'), '账号 不存在');
    assert.equal(cleanPlatformMessage('x'.repeat(300)).length, 121);
    assert.equal(cleanPlatformMessage('   '), null);
    assert.equal(cleanPlatformMessage(42), null);
});

test('slow platforms read as timeouts even when the transport layer reports them', () => {
    const soapTimeout = new OfficialSoapTransportError('SOAP 请求超时', {
        cause: new DOMException('This operation was aborted', 'AbortError'),
        details: { operationName: 'AddStudent', timedOut: true }
    });
    assert.equal(describePlatformFailure(wrapped(soapTimeout)).cause, 'platform_timeout');

    const rawDeadline = new OfficialJavaTransportError('getUserName 网络请求失败', { cause: new Error('远程平台请求超时') });
    assert.equal(describePlatformFailure(wrapped(rawDeadline)).cause, 'platform_timeout');

    const paasTimeout = new OfficialJumpConfigError('paasV2 平台请求超时', { code: 'PAAS_V2_TIMEOUT' });
    assert.equal(describePlatformFailure(paasTimeout).cause, 'platform_timeout');
    const paasDown = new OfficialJumpConfigError('paasV2 平台网络请求失败', { code: 'PAAS_V2_TRANSPORT_ERROR' });
    assert.equal(describePlatformFailure(paasDown).cause, 'platform_unreachable');
});

test('a SOAP fault is the platform server erroring; its exception text stays in the log', () => {
    const fault = new OfficialSoapFaultError('Server was unable to process request.', {
        faultString: "System.Data.SqlClient.SqlException: Login failed for user 'sa'."
    });
    const failure = describePlatformFailure(wrapped(fault));
    assert.equal(failure.cause, 'platform_error');
    assert.equal(failure.platformMessage, "System.Data.SqlClient.SqlException: Login failed for user 'sa'.");
    assert.equal(failure.message, '竞赛平台服务器出错了。这不是你的网络问题，请稍后再试；一直出现请联系管理员。');
    assert.doesNotMatch(failure.message, /SqlException|sa/);
});

test('Cloudflare origin errors in front of a platform are read as down or slow', () => {
    const down = describePlatformFailure(wrapped(new OfficialJavaHttpError('HTTP 522', { status: 522 })));
    assert.equal(down.cause, 'platform_unreachable');
    const slow = describePlatformFailure(wrapped(new OfficialJavaHttpError('HTTP 524', { status: 524 })));
    assert.equal(slow.cause, 'platform_timeout');
});

test('token rejected three times and unclassified platform errors get their own plain words', () => {
    const exhausted = new OfficialJumpExecutionError('official-compat 令牌连续失效', { code: 'OFFICIAL_JUMP_TOKEN_EXHAUSTED' });
    const token = describePlatformFailure(exhausted);
    assert.equal(token.cause, 'platform_token_expired');
    assert.match(token.message, /连续三次.*令牌失效/);

    const refusedToken = new OfficialJavaTokenError('获取实训软件 token 失败: 签名错误', {
        code: 'OFFICIAL_JAVA_TOKEN_RESULT_FAILURE', details: { resultMessage: '签名错误' }
    });
    assert.match(describePlatformFailure(refusedToken).message, /接口凭证（签名错误）/);

    const unknown = describePlatformFailure(new OfficialJumpExecutionError('official-compat 执行失败', {
        code: 'OFFICIAL_TICKET_ERROR', cause: new Error('cipher failed')
    }));
    assert.equal(unknown.cause, 'platform_unknown');
    assert.equal(unknown.side, null);
    assert.equal(unknown.sideLabel, undefined);
    assert.equal(unknown.message, '进入平台失败（错误代码 OFFICIAL_TICKET_ERROR），请稍后再试；一直出现请联系管理员。');
    assert.doesNotMatch(unknown.message, /official-compat/);
});
