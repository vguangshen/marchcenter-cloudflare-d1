import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockPlatform, officialConfig } from '../../e2e/helpers/productionHarness.mjs';
import { readProductScores, soapScores } from '../../../server/utils/officialCompat/simulationScoreAdapter.js';

const ok = data => ({ code: 10000, succ: true, message: 'ok', data });
const deps = platform => ({
    credentialsProvider: { getCredentials: async () => ({ username: 'fixture', password: 'fixture', tokenNum:'fixture' }) },
    tokenStore: { get: () => null, set() {}, delete() {} }, fetchImplementation: (url, init) => platform.fetch(new Request(url, init))
});
test('simulation scores: distinguish missing SOAP placeholders from actual zero, reject ambiguous and invalid values', () => {
    const names = ['a1','a2','a3','a4','a5','a6','a7','a8'];
    const result = ok([0,0,null,-1,120,50,'83.125'].map((Score,i) => ({ StudentID:names[i].toUpperCase(), Score })).reverse());
    result.data.push({ StudentID:'a6', Score:60 }, { StudentID:'other', Score:100 });
    result.message = '未查找到当前账户(a1)的成绩！';
    const values = soapScores(result, names, 100);
    assert.deepEqual(values.map(v => v.status), ['pending','scored','pending','pending','invalid','invalid','scored','pending']);
    assert.equal(values[1].milli, 0);
    assert.equal(values[6].milli, 83125);
});
for (const method of ['net','commerce','marketing','managementAccounting','enterpriseManagement','crossBorderCommerce']) {
    test('simulation scores: ' + method + ' training transport', async () => {
        const platform = createMockPlatform();
        platform.state.groups.set('class', 'g');
        platform.queueSoap('GetStuTrainScore', ok([{ StudentID:'test', Score:80 }]));
        const scores = await readProductScores(officialConfig(method), { className:'class' }, deps(platform),
            { kind:'train', names:['test'], fullScore:100 });
        assert.deepEqual(scores, [{ status:'scored', milli:80000 }]);
    });
}
test('simulation scores: Java missing login and unfinished work are unranked', async () => {
    const platform = createMockPlatform();
    platform.queueJava('getStudentTheoreticalScore', [
        { code:10011, succ:false, message:'expired' }, { code:10010, succ:false, message:'账号不存在' }, ok({ finish:0, score:80 }), ok({ finish:1, score:0 })
    ]);
    const scores = await readProductScores(officialConfig('java'), {}, deps(platform),
        { kind:'theory', names:['first','second','third'], fullScore:100 });
    assert.deepEqual(scores, [{status:'missing'}, {status:'pending'}, {status:'scored',milli:0}]);
});
