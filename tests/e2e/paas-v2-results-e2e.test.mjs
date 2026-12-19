import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';

const success = data => ({ code: '10000', data });

test('presentation edits preserve entry and score, and rebinding expires both', async () => {
    const harness = await createProductionHarness();
    try {
        const url = 'https://example.invalid/result-task';
        const configId = await harness.seedConfig({ method: 'paasV2', jumpBaseUrl: url });
        const data = { title: 'Example task', url, ssoMethod: 'paasV2', paasV2SoftwareUnique: 'fixture', paasV2PlugFlag: 'original-task' };
        const created = await harness.api('/api/competitions', { body: data });
        assert.equal(created.status, 200, created.text);
        const id = created.data.id;
        const update = values => harness.api(`/api/competitions/${id}`, { method: 'PUT', body: { ...data, ...values } });
        const current = async () => (await harness.api('/api/competitions')).data.find(card => card.id === id);
        await harness.run("UPDATE competitions SET paas_v2_answer_type = '2' WHERE id = ?", id);
        assert.equal((await harness.api(`/api/competitions/${id}/complete`, { body: {} })).status, 200);
        await harness.run(`INSERT INTO user_agent_task_results (user_id, competition_id, sso_config_id, target_url,
            task_id, answer_type, software_unique, status, score) VALUES (1, ?, ?, ?, ?, '1', ?, 'completed', 88)`,
        id, configId, url, data.paasV2PlugFlag, data.paasV2SoftwareUnique);
        await harness.run(`INSERT INTO user_agent_task_best_scores (user_id, competition_id, sso_config_id, target_url,
            task_id, software_unique, best_score) VALUES (1, ?, ?, ?, ?, ?, 91)`,
        id, configId, url, data.paasV2PlugFlag, data.paasV2SoftwareUnique);
        assert.deepEqual((await current()).agentResult, { status: 'completed', score: 88 });
        assert.equal((await current()).agentBestScore, 91);
        const edited = await update({ title: 'New title', description: 'Task introduction' });
        assert.equal(edited.status, 200, edited.text);
        assert.equal(edited.data.has_executed, 1);
        assert.deepEqual((await current()).agentResult, { status: 'completed', score: 88 });
        assert.equal((await current()).agentBestScore, 91);
        const rebound = await update({ paasV2PlugFlag: 'new-task' });
        assert.equal(rebound.status, 200, rebound.text);
        assert.equal(rebound.data.has_executed, 0);
        assert.equal((await current()).agentResult, null);
        assert.equal((await current()).agentBestScore, null);
        assert.equal((await update({ paasV2PlugFlag: 'original-task' })).status, 200);
        assert.equal((await current()).agentBestScore, null, 'rebinding discards the earlier best score');
        assert.equal((await update({ paasV2PlugFlag: 'new-task' })).status, 200);
        assert.equal((await update({})).status, 200);
        const restoredBinding = await current();
        assert.equal(restoredBinding.has_executed, 0);
        assert.equal(restoredBinding.agentResult, null);
    } finally { await harness.dispose(); }
});

test('agent task scores refresh, persist per user and clear after reset', async () => {
    const harness = await createProductionHarness({ officialTokenCacheScope: 'isolate' });
    try {
        const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
        const pem = publicKey.export({ type: 'spki', format: 'pem' });
        const apiBaseUrl = 'https://localhost:9289/agent-results';
        const jumpBaseUrl = `${apiBaseUrl}/enter`;
        const config = {
            method: 'paasV2', apiBaseUrl, jumpBaseUrl, externalPublicKey: pem, publicKey: pem,
            productId: 'E2E', softwareUnique: 'agent-fixture', plugFlag: 'fixture-task', answerType: '1'
        };
        const configId = await harness.seedConfig(config);
        const competitionId = await harness.seedCompetition({
            configId, method: 'paasV2', url: jumpBaseUrl
        });
        await harness.run(
            'UPDATE competitions SET paas_v2_plug_flag = ?, paas_v2_answer_type = ?, paas_v2_software_unique = ? WHERE id = ?',
            config.plugFlag, config.answerType, config.softwareUnique, competitionId
        );
        await harness.seedConfig({ ...config, apiBaseUrl: 'https://localhost:9289/unrelated' });

        const other = { id: 2, username: 'fixture-other', role: 'student' };
        await harness.seedUser(other);
        await harness.run('INSERT INTO user_access_policies (user_id, configured) VALUES (?, 1)', other.id);
        const otherHeaders = { Authorization: `Bearer ${await harness.issueToken(other)}` };
        const query = (headers = {}) => harness.api('/api/paas-v2/result', { body: { competitionId }, headers });
        const listCard = async (headers = {}) => {
            const response = await harness.api('/api/competitions', { headers });
            assert.equal(response.status, 200, response.text);
            return response.data.find(card => card.id === competitionId);
        };
        const listResult = async (headers = {}) => (await listCard(headers)).agentResult;

        const denied = await query(otherHeaders);
        assert.equal(denied.status, 403);
        assert.equal(harness.platform.state.requests.length, 0);
        await harness.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (?, ?)', other.id, competitionId);

        harness.platform.queueJava('GetTokenInfo', [success('mock-token'), success('mock-reset-token'), success('mock-reset-retry-token'),
            success('mock-reset-second-token'), success('mock-reset-third-token')]);
        harness.platform.queueJava('GetTaskState', [
            success({ finish: 3 }),
            success(JSON.stringify({ finish: 1 })),
            { code: '50000', message: 'mock-error-body token=mock-token' },
            success({ finish: 1 })
        ]);
        harness.platform.queueJava('GetTrainingScore', [
            success({ objScore: '70.25', subScore: 11.5 }),
            success({ objScore: 0, subScore: 0 })
        ]);
        harness.platform.queueJava('ResetTaskData', [{ code: '50000' }, success(null), success(null), success(null)]);

        const launch = await harness.api('/api/sso/execute', { body: { competitionId } });
        assert.equal(launch.status, 200, launch.text);
        assert.equal(launch.data.postForm.action, jumpBaseUrl);
        assert.equal(harness.platform.state.requests[0].path, '/agent-results/GetTokenInfo');

        await harness.run(
            `INSERT INTO user_agent_task_results (user_id, competition_id, sso_config_id, target_url,
                task_id, answer_type, software_unique, status)
             SELECT id, ?, ?, ?, ?, ?, ?, 'in_progress' FROM users WHERE id <> ?`,
            competitionId, configId, jumpBaseUrl, config.plugFlag, config.answerType, config.softwareUnique, other.id
        );
        const beforeEntry = await listCard();
        assert.equal(beforeEntry.has_executed, 0);
        assert.deepEqual(beforeEntry.agentResult, { status: 'in_progress', score: null });
        const markEntered = () => harness.api(`/api/competitions/${competitionId}/complete`, { body: {} });
        const entered = await markEntered();
        assert.equal(entered.status, 200, entered.text);
        const afterEntry = await listCard();
        assert.equal(afterEntry.has_executed, 1);
        assert.equal(afterEntry.agentResult, null);

        const pending = await query();
        assert.equal(pending.status, 200, pending.text);
        assert.match(pending.response.headers.get('cache-control') || '', /no-store/);
        // While grading, both answers also carry the estimated score time.
        const { wait: pendingWait, ...pendingResult } = pending.data;
        assert.deepEqual(pendingResult, { status: 'scoring', score: null });
        assert.equal(pendingWait.basis, 'default');
        const { wait: listedWait, ...listedResult } = await listResult();
        assert.deepEqual(listedResult, pendingResult);
        assert.ok(listedWait.expectedInMs > 0 && listedWait.expectedInMs <= pendingWait.expectedInMs);
        assert.equal(await listResult(otherHeaders), null);

        const completed = await query();
        assert.deepEqual(completed.data, { status: 'completed', score: 81.75 });
        assert.deepEqual(await listResult(), completed.data);
        assert.equal((await markEntered()).status, 200);
        assert.deepEqual(await listResult(), completed.data);
        const failure = await query();
        assert.equal(failure.status, 502);
        // The issuer's reason is shown with credential-looking values masked;
        // the full answer (platformDetail) stays in the server log.
        assert.equal(failure.data.cause, 'platform_rejected');
        assert.equal(failure.data.side, 'platform');
        assert.match(failure.data.error, /^成绩暂时无法查询：mock-error-body token=\[已隐藏\]/);
        assert.doesNotMatch(failure.text, /mock-token|platformDetail/);
        // The super-admin log gets the specific title and the platform's full words.
        let logged;
        for (let attempt = 0; attempt < 50 && !logged; attempt += 1) {
            [logged] = await harness.rows("SELECT message, details FROM system_logs WHERE source = 'POST /api/paas-v2/result'");
            if (!logged) await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.equal(logged?.message, '竞赛平台拒绝请求');
        assert.match(JSON.parse(logged.details).failure.platformDetail, /mock-error-body token=mock-token/);
        assert.deepEqual(await listResult(), completed.data);

        const zero = await query();
        assert.deepEqual(zero.data, { status: 'completed', score: 0 });
        assert.deepEqual(await listResult(), zero.data);

        const resetTask = () => harness.api('/api/paas-v2/reset', { body: { competitionId } });
        const unsuccessfulReset = await resetTask();
        assert.equal(unsuccessfulReset.status, 502);
        assert.equal(unsuccessfulReset.data.cause, 'platform_rejected');
        assert.equal(unsuccessfulReset.data.side, 'platform');
        assert.match(unsuccessfulReset.data.error, /^重置智能体任务失败：竞赛平台拒绝了请求，没有说明原因/);
        assert.deepEqual(await listResult(), zero.data);
        const reset = await resetTask();
        assert.equal(reset.status, 200, reset.text);
        const afterReset = await listCard();
        assert.equal(afterReset.has_executed, 0);
        assert.equal(afterReset.agentResult, null);
        assert.equal(afterReset.agentBestScore, 0, 'the reset round keeps its score as the best so far');
        assert.equal((await listCard(otherHeaders)).agentBestScore, null);

        // Each reset keeps the higher of the earlier best and the round it ends.
        const finishRound = score => harness.run(`INSERT INTO user_agent_task_results (user_id, competition_id, sso_config_id,
            target_url, task_id, answer_type, software_unique, status, score) VALUES (1, ?, ?, ?, ?, ?, ?, 'completed', ?)`,
        competitionId, configId, jumpBaseUrl, config.plugFlag, config.answerType, config.softwareUnique, score);
        await finishRound(64.5);
        const secondRound = await listCard();
        assert.deepEqual(secondRound.agentResult, { status: 'completed', score: 64.5 });
        assert.equal(secondRound.agentBestScore, 0);
        assert.equal((await resetTask()).status, 200);
        assert.equal((await listCard()).agentBestScore, 64.5);
        await finishRound(30);
        assert.equal((await resetTask()).status, 200);
        const thirdRound = await listCard();
        assert.equal(thirdRound.agentResult, null);
        assert.equal(thirdRound.agentBestScore, 64.5);
        assert.deepEqual(
            harness.platform.state.requests.map(request => request.operationName),
            ['GetTokenInfo', 'GetTaskState', 'GetTaskState', 'GetTrainingScore', 'GetTaskState',
                'GetTaskState', 'GetTrainingScore', 'GetTokenInfo', 'ResetTaskData', 'GetTokenInfo', 'ResetTaskData',
                'GetTokenInfo', 'ResetTaskData', 'GetTokenInfo', 'ResetTaskData']
        );
    } finally {
        await harness.dispose();
    }
});

test('a grading task gets a planned next check, early automatic checks skip the platform, and the wait is learned', async () => {
    const harness = await createProductionHarness({ officialTokenCacheScope: 'isolate' });
    try {
        const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
        const pem = publicKey.export({ type: 'spki', format: 'pem' });
        const apiBaseUrl = 'https://localhost:9289/agent-wait';
        const jumpBaseUrl = `${apiBaseUrl}/enter`;
        const config = {
            method: 'paasV2', apiBaseUrl, jumpBaseUrl, externalPublicKey: pem, publicKey: pem,
            productId: 'E2E', softwareUnique: 'wait-fixture', plugFlag: 'wait-task', answerType: '1'
        };
        const configId = await harness.seedConfig(config);
        const competitionId = await harness.seedCompetition({ configId, method: 'paasV2', url: jumpBaseUrl });
        await harness.run(
            'UPDATE competitions SET paas_v2_plug_flag = ?, paas_v2_answer_type = ?, paas_v2_software_unique = ? WHERE id = ?',
            config.plugFlag, config.answerType, config.softwareUnique, competitionId
        );
        harness.platform.queueJava('GetTokenInfo', [success('wait-token'), success('wait-token-2')]);
        harness.platform.queueJava('GetTaskState', [success({ finish: 3 }), success({ finish: 1 })]);
        harness.platform.queueJava('GetTrainingScore', [success({ objScore: 80, subScore: 6 })]);
        const query = body => harness.api('/api/paas-v2/result', { body: { competitionId, ...body } });
        const platformCalls = () => harness.platform.state.requests.filter(request => request.operationName === 'GetTaskState').length;

        const grading = await query();
        assert.equal(grading.status, 200, grading.text);
        assert.equal(grading.data.status, 'scoring');
        const { wait } = grading.data;
        assert.equal(wait.basis, 'default');
        assert.ok(wait.expectedInMs > 115_000 && wait.expectedInMs <= 120_000, JSON.stringify(wait));
        assert.ok(wait.nextCheckInMs >= 105_000 && wait.nextCheckInMs <= 132_000, JSON.stringify(wait));
        assert.equal(platformCalls(), 1);

        // An automatic check before the planned time is answered without the platform.
        const early = await query({ reason: 'auto' });
        assert.equal(early.data.status, 'scoring');
        assert.ok(early.data.wait.nextCheckInMs > 100_000);
        assert.equal(platformCalls(), 1);
        const listed = (await harness.api('/api/competitions')).data.find(card => card.id === competitionId);
        assert.equal(listed.agentResult.status, 'scoring');
        assert.ok(listed.agentResult.wait.expectedInMs > 100_000);

        // Grading began 90s ago and was last seen 10s ago; the check is now due.
        const now = Date.now();
        await harness.run(`UPDATE user_agent_task_results SET scoring_started_at = ?, last_checked_at = ?, next_check_at = ?
            WHERE competition_id = ?`, now - 90_000, now - 10_000, now - 1, competitionId);
        const done = await query({ reason: 'auto' });
        assert.deepEqual(done.data, { status: 'completed', score: 86 });
        assert.equal(platformCalls(), 2);
        const [row] = await harness.rows('SELECT scoring_started_at, next_check_at FROM user_agent_task_results WHERE competition_id = ?', competitionId);
        assert.deepEqual(row, { scoring_started_at: null, next_check_at: null });
        const stats = await harness.rows('SELECT scope, srtt_ms, rttvar_ms, samples FROM agent_score_wait_stats ORDER BY scope');
        assert.deepEqual(stats.map(stat => [stat.scope, stat.samples]),
            [['global', 1], ['platform:wait-fixture', 1], ['task:wait-fixture:wait-task', 1]]);
        for (const stat of stats) {
            // The score arrived between the last check (80s in) and now (90s in).
            assert.ok(Math.abs(stat.srtt_ms - 85_000) < 3_000, JSON.stringify(stat));
            assert.ok(Math.abs(stat.rttvar_ms - stat.srtt_ms / 2) < 1, JSON.stringify(stat));
        }
    } finally {
        await harness.dispose();
    }
});

test('a catalog module refresh says whose side failed and why', async () => {
    const harness = await createProductionHarness({ bindings: { DAYU_COVER_USERNAME: '', DAYU_COVER_PASSWORD: '' } });
    try {
        let answer = () => new Response('', { status: 503 });
        harness.platform.fetch = async () => answer();
        const refresh = () => harness.api('/api/paas-v2/catalog/modules/refresh', { body: { softwareUnique: 'dzswcjrh' } });
        const broken = await refresh();
        assert.equal(broken.status, 502, broken.text);
        assert.equal(broken.data.cause, 'platform_error');
        assert.equal(broken.data.side, 'platform');
        assert.match(broken.data.error, /^云端任务目录读取失败，已保留现有分类。竞赛平台服务器出错了（HTTP 503）/);

        answer = () => Response.json({ code: 1, msg: '软件标识已停用 secret=fixture-secret' });
        const refused = await refresh();
        assert.equal(refused.status, 502, refused.text);
        assert.equal(refused.data.cause, 'platform_rejected');
        assert.match(refused.data.error, /^云端任务目录读取失败，已保留现有分类：软件标识已停用 secret=\[已隐藏\]/);
        assert.doesNotMatch(refused.text, /fixture-secret/);

        answer = () => Response.json({ code: 0, data: null });
        assert.equal((await refresh()).status, 404, 'an unknown software stays a 404');
    } finally { await harness.dispose(); }
});
