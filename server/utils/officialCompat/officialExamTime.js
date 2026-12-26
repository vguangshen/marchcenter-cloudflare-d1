import { createOfficialAdapter } from './adapterRegistry.js';
import { validateOfficialTransportAddress } from './cardAddress.js';
import { resolveOfficialPlatform, selectOfficialBaseUrl } from './officialJumpConfig.js';

const LANES = 4;
const TOKEN_INVALID = 10011;

/**
 * Gives each student a later end time on the platform, which also reopens an exam that is over
 * or handed in. Answers one result per name: null once the platform confirmed it, else the reason.
 * `before(index)` runs right ahead of each student and may answer a reason to leave them alone.
 */
export async function extendOfficialStudents(config, context, dependencies, { names, endsAt, before }) {
    validateOfficialTransportAddress(config, context);
    const { method, serviceName } = resolveOfficialPlatform(config.method);
    const credentials = await dependencies.credentialsProvider.getCredentials({ method, config });
    const baseUrl = selectOfficialBaseUrl(config, context);
    const adapter = createOfficialAdapter(serviceName, {
        baseUrl, credentials, fetchImplementation: dependencies.fetchImplementation,
        tokenStore: dependencies.tokenStore, timeoutMs: dependencies.timeoutMs, maxResponseBytes: dependencies.maxResponseBytes
    });
    const extend = name => method === 'java' ? adapter.extendStudent(name, endsAt)
        : adapter.callOperation('ResetStuEndTime', { studentID: name, endTime: String(endsAt) });
    const results = new Array(names.length);
    const waiting = [...names.entries()];
    const work = async () => {
        for (let next; (next = waiting.shift());) {
            const [index, name] = next;
            try {
                const refused = await before?.(index);
                if (refused) {
                    results[index] = refused;
                    continue;
                }
                let result = await extend(name);
                if (method === 'java' && result?.code === TOKEN_INVALID) {
                    dependencies.tokenStore.delete(`${baseUrl}/open`);
                    result = await extend(name);
                }
                results[index] = result?.code === 10000 && result.succ === true ? null
                    : String(result?.message || '').trim().slice(0, 120) || '平台未确认延时';
            } catch { results[index] = '平台没有响应或返回异常'; }
        }
    };
    await Promise.all(Array.from({ length: LANES }, work));
    return results;
}
