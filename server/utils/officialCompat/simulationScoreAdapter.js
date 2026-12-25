import { createOfficialAdapter } from './adapterRegistry.js';
import { mapMarchCenterToOfficialParameters, resolveOfficialPlatform, selectOfficialBaseUrl } from './officialJumpConfig.js';
import { validateOfficialTransportAddress } from './cardAddress.js';
import { createPaasV2Adapter } from './paasV2/paasV2Adapter.js';
import { parseGroupExistence } from './soap/adapters/resultParsers.js';

function payload(result) {
    if (result?.code !== 10000 || result.succ !== true) throw new Error('产品未确认成绩查询成功');
    const data = result.data;
    if (typeof data !== 'string' || !data.trim()) return data;
    return JSON.parse(data);
}

function score(row, fullScore) {
    if (!row) return { status: 'pending' };
    const value = row.Score ?? row.score ?? row.nScore;
    if (row.finish != null && !['1', 'true'].includes(String(row.finish))) return { status: 'pending' };
    if (value == null || value === '' || [-1, -2, -3].includes(Number(value))) return { status: 'pending' };
    if (!['string', 'number'].includes(typeof value) || !/^\d+(?:\.\d+)?$/.test(String(value).trim())
        || Number(value) > fullScore) return { status: 'invalid' };
    return { status: 'scored', milli: Math.round(Number(value) * 1000) };
}

// SOAP records can be unordered or include the rest of the provider class.
// Never assign a mark by array position, nickname or a partial username.
export function soapScores(result, names, fullScore) {
    const records = payload(result);
    if (!Array.isArray(records)) throw new Error('产品成绩列表格式异常');
    const byName = new Map();
    for (const row of records) {
        const key = row?.StudentID ?? row?.studentID ?? row?.studentId ?? row?.LoginName ?? row?.loginName ?? row?.sName;
        if (typeof key !== 'string') continue;
        const name = key.trim().toLowerCase();
        byName.set(name, byName.has(name) ? null : row);
    }
    return names.map(name => {
        const key = name.toLowerCase();
        if (byName.get(key) === null || (records.length && !byName.size)) return { status: 'invalid' };
        // YX030211 can serialize a default zero for a missing account together with a warning.
        if (/未查到|未找到|未查找到|未分配|无成绩|失败|不存在|没有.*账号|无此/.test(result.message)
            && (result.message.toLowerCase().includes(key) || !names.some(n => result.message.toLowerCase().includes(n.toLowerCase())))) {
            return { status: 'pending' };
        }
        return score(byName.get(key), fullScore);
    });
}

export async function readProductScores(config, context, dependencies, { names, kind, fullScore }) {
    validateOfficialTransportAddress(config, context);
    const { method, serviceName } = resolveOfficialPlatform(config.method);
    const credentials = await dependencies.credentialsProvider.getCredentials({ method, config });
    const adapter = createOfficialAdapter(serviceName, {
        baseUrl: selectOfficialBaseUrl(config, context),
        credentials, fetchImplementation: dependencies.fetchImplementation,
        tokenStore: dependencies.tokenStore, timeoutMs: dependencies.timeoutMs, maxResponseBytes: dependencies.maxResponseBytes
    });
    if (method === 'java') {
        const scores = [];
        for (const name of names) {
            try {
                const result = await adapter.readStudentScore(name, kind, config.flag);
                if (result.code === 10010 && /不存在|未找到|未查找?到/.test(result.message)) {
                    scores.push({ status: 'missing' });
                } else scores.push(score(payload(result), fullScore));
            } catch { scores.push({ status: 'error' }); }
        }
        return scores;
    }
    const operation = kind === 'theory' ? 'GetStuTheoryScore' : 'GetStuTrainScore';
    let params = { studentIDList: names };
    if (kind === 'train' && !['net', 'crossBorderCommerce'].includes(method)) {
        const group = parseGroupExistence(await adapter.callOperation('IsGroupExisted', {
            groupName: context.className, groupID: ''
        }));
        if (group.status === 'failure' || !group.groupID) throw new Error('未找到模拟比赛班级');
        params = { groupID: group.groupID, isMaxRunYear: true };
        if (method !== 'marketing') Object.assign(params, { type: 1, studentIDList: names });
    }
    return soapScores(await adapter.callOperation(operation, params), names, fullScore);
}

// A MCGo agent task reports one 0-100 score per player identity. Each player is
// queried with the race identity used at launch, scaled to the module's full score. One
// request that hangs must not use up the time of the players after it.
const AGENT_REQUEST_MS = 8000;
export async function readAgentScores(config, contexts, dependencies, fullScore, { lanes = 1, until = Infinity } = {}) {
    if (!contexts.length) return [];
    validateOfficialTransportAddress(config, contexts[0]);
    const adapter = createPaasV2Adapter({
        config, tokenStore: dependencies.paasV2TokenStore,
        fetchImplementation: (url, init) => dependencies.fetchImplementation(url, { ...init, signal: AbortSignal.timeout(AGENT_REQUEST_MS) })
    });
    const scores = [];
    const waiting = [...contexts.entries()];
    const work = async () => {
        for (let next; (next = waiting.shift());) scores[next[0]] = await read(next[1]);
    };
    const read = async context => {
        // Work handed in after the cutoff does not count, so nobody is asked about past it.
        if (Date.now() >= until) return { status: 'error' };
        try {
            const parameters = mapMarchCenterToOfficialParameters(config, context, selectOfficialBaseUrl(config, context));
            const { status, score: value } = await adapter.getTaskResult(parameters, context);
            return status === 'completed' && Number.isFinite(value) && value >= 0 && value <= 100
                ? { status: 'scored', milli: Math.round(value * fullScore * 10) }
                : { status: status === 'scoring' ? 'scoring' : 'pending' };
        } catch { return { status: 'error' }; }
    };
    await Promise.all(Array.from({ length: lanes }, work));
    return scores;
}
