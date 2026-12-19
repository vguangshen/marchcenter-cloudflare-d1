import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const previous = { window: globalThis.window, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
globalThis.window = {
    location: { hostname: 'localhost', origin: 'http://localhost' },
    setTimeout, clearTimeout, dispatchEvent() {}
};
globalThis.localStorage = { getItem: () => null };
const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../../src/utils/api.js', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'
});
const { api, apiFetch } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
afterEach(() => { globalThis.fetch = previous.fetch; });
after(() => { globalThis.window = previous.window; globalThis.localStorage = previous.localStorage; });

function stallBody(contentType = 'application/json', firstChunk = '') {
    const observed = { cancelled: false };
    globalThis.fetch = async (_url, options) => {
        observed.signal = options.signal;
        return new Response(new ReadableStream({
            start(controller) {
                if (firstChunk) controller.enqueue(new TextEncoder().encode(firstChunk));
            },
            cancel() { observed.cancelled = true; }
        }), { headers: { 'Content-Type': contentType } });
    };
    return observed;
}

test('a changed storage token cannot authorize a request from the old page', async () => {
    const originalStorage = globalThis.localStorage;
    let requests = 0;
    globalThis.fetch = async () => { requests++; return Response.json({ ok: true }); };
    try {
        await api.get('/public');
        globalThis.localStorage = { getItem: () => 'another-tab-token' };
        await assert.rejects(api.post('/fixture', {}), { code: 'session_changed' });
        assert.equal(requests, 1);
    } finally { globalThis.localStorage = originalStorage; }
});

test('JSON body remains bounded after headers have arrived', { timeout: 2000 }, async () => {
    const observed = stallBody();
    await assert.rejects(api.get('/slow-json', { timeoutMs: 25, retry: 0 }), { code: 'request_timeout' });
    assert.equal(observed.signal.aborted, true);
    assert.equal(observed.cancelled, true);
});

test('blob body remains bounded after headers have arrived', { timeout: 2000 }, async () => {
    const observed = stallBody('image/png');
    await assert.rejects(api.blob('/slow-image', { timeoutMs: 25, retry: 0 }), { code: 'request_timeout' });
    assert.equal(observed.cancelled, true);
});

test('caller can cancel an in-progress body after receiving headers', { timeout: 2000 }, async () => {
    const observed = stallBody();
    const controller = new AbortController();
    const response = await apiFetch('/cancel-body', { signal: controller.signal, timeoutMs: 1000, retry: 0 });
    const reading = response.json();
    controller.abort();
    await assert.rejects(reading, { name: 'AbortError' });
    assert.equal(observed.cancelled, true);
});

test('raw Response consumers retain deadline protection and can explicitly cancel', { timeout: 2000 }, async () => {
    const observed = stallBody('text/plain');
    const response = await apiFetch('/trace', { timeoutMs: 25, retry: 0 });
    await response.body.cancel();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(observed.cancelled, true);
    assert.equal(observed.signal.aborted, false);
});

test('complete JSON and 204 responses finish cleanly without a later abort', { timeout: 2000 }, async () => {
    const signals = [];
    globalThis.fetch = async (_url, options) => {
        signals.push(options.signal);
        return _url.endsWith('/empty') ? new Response(null, { status: 204 }) : Response.json({ ok: true });
    };
    assert.deepEqual(await api.get('/ready', { timeoutMs: 25 }), { ok: true });
    assert.equal(await api.delete('/empty', { timeoutMs: 25 }), null);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(signals.some(signal => signal.aborted), false);
});

test('invalid success JSON is rejected while upstream error messages remain compatible', async () => {
    globalThis.fetch = async () => new Response('not JSON', { headers: { 'Content-Type': 'application/json' } });
    await assert.rejects(api.get('/invalid', { retry: 0 }), { code: 'invalid_response' });
    globalThis.fetch = async () => Response.json({ error: 'upstream failed', code: 'upstream_failure' }, { status: 503 });
    await assert.rejects(api.get('/failure', { retry: 0 }), { message: 'upstream failed', status: 503, code: 'upstream_failure' });
});

test('a non-JSON 5xx page names the MCGo server, not the user network or the caller fallback', async () => {
    for (const status of [500, 502, 503]) {
        globalThis.fetch = async () => new Response('<html>Error 1101</html>', { status, headers: { 'Content-Type': 'text/html' } });
        await assert.rejects(api.get('/page', { retry: 0, fallback: '加载失败' }), {
            status, code: 'server_error_page',
            message: `MCGo 服务器暂时出错（HTTP ${status}）。这不是你的网络问题，请稍后重试`
        });
        await assert.rejects(api.blob('/file', { method: 'POST', fallback: '备份失败' }), { status, code: 'server_error_page' });
    }
    // A non-JSON 4xx keeps the caller fallback.
    globalThis.fetch = async () => new Response('nope', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    await assert.rejects(api.get('/missing', { retry: 0, fallback: '加载失败' }), { status: 404, message: '加载失败', code: '' });
});

test('an internal error carries a short request reference the user can report', async () => {
    globalThis.fetch = async () => Response.json({
        error: '服务器内部错误', code: 'internal_error', requestId: '0123abcd-ef45-6789-abcd-ef0123456789'
    }, { status: 500 });
    await assert.rejects(api.get('/boom', { retry: 0 }), {
        message: '服务器内部错误（编号 0123abcd）', code: 'internal_error',
        requestId: '0123abcd-ef45-6789-abcd-ef0123456789'
    });
    // Other JSON errors are unchanged, even with a request id.
    globalThis.fetch = async () => Response.json({ error: '平台拒绝', code: 'platform_rejected', requestId: 'r1' }, { status: 502 });
    await assert.rejects(api.get('/other', { retry: 0 }), { message: '平台拒绝', code: 'platform_rejected' });
});

test('stream timeout and caller cancellation remain active while reading events', { timeout: 2000 }, async () => {
    let observed = stallBody('text/event-stream', 'event: progress\ndata: {"phase":"loading"}\n\n');
    const events = [];
    await assert.rejects(api.stream('/stream', { timeoutMs: 25 }, event => events.push(event)), { code: 'request_timeout' });
    assert.equal(events.length, 1);
    assert.equal(observed.cancelled, true);
    observed = stallBody('text/event-stream', 'event: progress\ndata: {}\n\n');
    const controller = new AbortController();
    await assert.rejects(api.stream('/stream', { timeoutMs: 1000, signal: controller.signal }, () => controller.abort()), { name: 'AbortError' });
    assert.equal(observed.cancelled, true);
});

test('a successful final stream result and failing event callbacks release the reader', { timeout: 2000 }, async () => {
    globalThis.fetch = async () => new Response('event: result\ndata: {"data":{"ok":true}}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    assert.deepEqual(await api.stream('/stream', { timeoutMs: 1000 }), { ok: true });
    const observed = stallBody('text/event-stream', 'event: progress\ndata: {}\n\n');
    await assert.rejects(api.stream('/stream', {}, () => { throw new Error('callback failed'); }), /callback failed/);
    assert.equal(observed.cancelled, true);
});

test('stream HTTP errors read their message before cleanup and retain the deadline', { timeout: 2000 }, async () => {
    globalThis.fetch = async () => new Response(new ReadableStream({
        start(controller) {
            setTimeout(() => {
                controller.enqueue(new TextEncoder().encode('{"error":"provider unavailable"}'));
                controller.close();
            }, 10);
        }
    }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    await assert.rejects(api.stream('/stream', { timeoutMs: 1000 }), { message: 'provider unavailable', status: 503 });
    const observed = stallBody();
    const fetchBody = globalThis.fetch;
    globalThis.fetch = async (...args) => {
        const response = await fetchBody(...args);
        return new Response(response.body, { status: 503 });
    };
    await assert.rejects(api.stream('/stream', { timeoutMs: 25 }), { code: 'request_timeout' });
    assert.equal(observed.cancelled, true);
});

// The stream route plus the reachability probe a broken stream triggers.
function brokenStream(ready) {
    const probes = [];
    globalThis.fetch = async (url) => {
        if (String(url).endsWith('/api/ready')) {
            probes.push(url);
            if (ready === 'down') throw new TypeError('Failed to fetch');
            // A struggling server still answers: the user's network is fine.
            return ready === 'struggling' ? Response.json({ ready: false }, { status: 503 }) : Response.json({ ready: true });
        }
        return new Response(new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('event: stage\ndata: {"stage":"check_connection"}\n\n'));
                setTimeout(() => controller.error(new TypeError('network error')), 5);
            }
        }), { headers: { 'Content-Type': 'text/event-stream' } });
    };
    return probes;
}

test('a dropped connection to MCGo is named as the user network, mid-stream or before it opens', { timeout: 2000 }, async () => {
    const probes = brokenStream('down');
    const stages = [];
    await assert.rejects(api.stream('/stream', { timeoutMs: 1000 }, event => stages.push(event.event)), {
        code: 'stream_interrupted', message: /与 MCGo 的连接中途断开.*你的网络/
    });
    assert.deepEqual(stages, ['stage']);
    assert.equal(probes.length, 1);

    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(api.stream('/stream', { timeoutMs: 1000 }), { code: 'network_error', message: /连不上 MCGo 服务器.*你的网络/ });
});

test('a stream the server dropped while MCGo is reachable is not blamed on the user', { timeout: 2000 }, async () => {
    for (const state of ['up', 'struggling']) {
        brokenStream(state);
        await assert.rejects(api.stream('/stream', { timeoutMs: 1000 }), {
            code: 'server_interrupted', message: /MCGo 服务器处理途中出错.*这不是你的网络问题/
        });
    }

    // A stream that ended cleanly without an answer was closed by MCGo.
    let probed = false;
    globalThis.fetch = async (url) => {
        if (String(url).endsWith('/api/ready')) { probed = true; throw new TypeError('Failed to fetch'); }
        return new Response('event: stage\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    };
    await assert.rejects(api.stream('/stream', { timeoutMs: 1000 }), {
        code: 'missing_stream_result', message: /MCGo 服务器处理途中出错.*这不是你的网络问题/
    });
    assert.equal(probed, false);

    globalThis.fetch = async () => new Response('<html>Error 1101 Worker threw exception</html>', {
        status: 500, headers: { 'Content-Type': 'text/html' }
    });
    await assert.rejects(api.stream('/stream', { timeoutMs: 1000, fallback: 'SSO 执行失败' }), {
        status: 500, code: 'server_error_page', message: /MCGo 服务器暂时出错（HTTP 500）.*这不是你的网络问题/
    });
});

test('platform failures in the stream keep the server words and whose side they are', { timeout: 2000 }, async () => {
    globalThis.fetch = async () => new Response(
        'event: error\ndata: {"error":"连不上竞赛平台服务器，对方可能暂时宕机或正在维护。这不是你的网络问题，请稍后再试。","status":502,"code":"OFFICIAL_SOAP_TRANSPORT_ERROR","side":"platform"}\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } }
    );
    await assert.rejects(api.stream('/stream', { timeoutMs: 1000 }), {
        status: 502, code: 'OFFICIAL_SOAP_TRANSPORT_ERROR', message: /这不是你的网络问题/
    });
});
