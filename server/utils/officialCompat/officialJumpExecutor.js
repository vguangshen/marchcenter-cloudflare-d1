import { createTrainingEntrance } from './trainingEntrance.js';
import {
    buildDirectJumpUrl,
    buildJavaJumpUrl,
    buildJavaTeacherJumpUrl,
    buildSoapJumpUrl
} from './jumpUrlBuilder.js';
import {
    mapMarchCenterToOfficialParameters,
    resolveOfficialPlatform,
    selectOfficialBaseUrl,
    selectOfficialCommonMethod,
    validateConfirmedOfficialBaseUrl,
    validateOfficialPaasV2Address
} from './officialJumpConfig.js';
import { OfficialJumpExecutionError } from './errors.js';
import { buildCiphertext } from './ticketCodec.js';
import { createPaasV2Adapter } from './paasV2/paasV2Adapter.js';

const SOAP_METHODS = new Set([
    'net', 'marketing', 'commerce', 'managementAccounting',
    'crossBorderCommerce', 'enterpriseManagement'
]);
const MAX_LOG_TEXT = 2000;
const MAX_LOG_RAW = 4096;
const MAX_CAUSE_CHAIN = 8;
// Values shorter than this are too common to mask without wrecking the log.
const MIN_MASKED_SECRET = 4;
const MASKED = '[已隐藏]';
const SECRET_CONFIG_FIELDS = ['tokenNumber', 'tokenPassword', 'soapPassword', 'secretKey', 'password'];
const SECRET_CREDENTIAL_FIELDS = ['password', 'tokenNum', 'tokenNumber', 'token', 'secret'];
const HTTP_ERROR_CODES = new Set(['OFFICIAL_SOAP_HTTP_ERROR', 'OFFICIAL_JAVA_HTTP_ERROR']);
const LIFTED_DETAILS = new Set([
    'httpStatus', 'timedOut', 'resultCode', 'resultSucc', 'resultMessage', 'operationName', 'endpoint', 'url', 'raw',
    'adapter', 'method', 'serviceName', 'commonMethod', 'targetHost', 'code'
]);

function targetHost(value) {
    try { return new URL(value).hostname; }
    catch { return '[invalid-host]'; }
}

// Masks before cutting, so a cut can never leave part of a secret behind.
function clip(value, max, secrets = []) {
    if (value === null || value === undefined) return null;
    let text = value;
    if (typeof text !== 'string') {
        try { text = JSON.stringify(text); } catch { text = String(text); }
    }
    if (typeof text !== 'string' || !text) return null;
    text = maskSecrets(text, secrets);
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

function detailsOf(error) {
    return error?.details && typeof error.details === 'object' ? error.details : {};
}

function chainOf(error) {
    const chain = [];
    for (let link = error; link && typeof link === 'object' && chain.length < MAX_CAUSE_CHAIN; link = link.cause) {
        if (chain.includes(link)) break;
        chain.push(link);
    }
    return chain;
}

function firstOf(chain, read) {
    for (const link of chain) {
        const value = read(link);
        if (value !== null && value !== undefined && value !== '') return value;
    }
    return null;
}

// Only the exact credential values MCGo itself injected are masked; the
// platform's own words stay readable for diagnosis.
function injectedSecrets(config, credentials) {
    const values = [
        ...SECRET_CONFIG_FIELDS.map(key => config?.[key]),
        ...(credentials && typeof credentials === 'object'
            ? SECRET_CREDENTIAL_FIELDS.map(key => credentials[key]) : [])
    ];
    return [...new Set(values.filter(value => typeof value === 'string' && value.length >= MIN_MASKED_SECRET))]
        .sort((a, b) => b.length - a.length);
}

function maskSecrets(value, secrets) {
    if (!secrets.length) return value;
    if (typeof value === 'string') {
        return secrets.reduce((text, secret) => text.split(secret).join(MASKED), value);
    }
    if (Array.isArray(value)) return value.map(item => maskSecrets(item, secrets));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, maskSecrets(item, secrets)]));
    }
    return value;
}

function scalarDetails(details, secrets) {
    const entries = Object.entries(details)
        .filter(([, value]) => value !== undefined && value !== null && typeof value !== 'function')
        .map(([key, value]) => [key, typeof value === 'object' || typeof value === 'string'
            ? clip(value, MAX_LOG_TEXT, secrets) : value]);
    return Object.fromEntries(entries);
}

/** Full diagnostic record for the server log (never a response body). */
function failureLog({ method, serviceName, baseUrl, commonMethod, error, secrets }) {
    const chain = chainOf(error);
    const read = key => firstOf(chain, link => link?.[key] ?? detailsOf(link)[key] ?? null);
    const code = error?.code || 'OFFICIAL_JUMP_EXECUTION_ERROR';
    const httpStatus = firstOf(chain, link => {
        const value = Number(detailsOf(link).httpStatus ?? (HTTP_ERROR_CODES.has(link.code) ? link.status : null));
        return Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
    });
    const timedOut = firstOf(chain, link => (typeof detailsOf(link).timedOut === 'boolean' ? detailsOf(link).timedOut : null));
    const resultCode = read('resultCode');
    const resultSucc = read('resultSucc');
    const resultMessage = read('resultMessage');
    const operationName = read('operationName');
    const endpoint = firstOf(chain, link => detailsOf(link).endpoint || detailsOf(link).url || null);
    const raw = firstOf(chain, link => link?.raw ?? detailsOf(link).raw ?? null);
    // Every link's details, outer links winning, minus the fields lifted above.
    const details = scalarDetails(Object.fromEntries(Object.entries(
        Object.assign({}, ...[...chain].reverse().map(detailsOf))
    ).filter(([key]) => !LIFTED_DETAILS.has(key))), secrets);
    const log = {
        adapter: 'official-compat',
        method,
        serviceName,
        operationStage: error?.stage || 'jump-execution',
        targetHost: targetHost(baseUrl),
        targetUrl: baseUrl,
        ...(endpoint ? { endpoint: clip(endpoint, MAX_LOG_TEXT, secrets) } : {}),
        commonMethod,
        code,
        message: clip(error?.message, MAX_LOG_TEXT, secrets),
        ...(typeof operationName === 'string' ? { operationName: clip(operationName, 200, secrets) } : {}),
        ...(httpStatus !== null ? { httpStatus } : {}),
        ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
        ...(timedOut !== null ? { timedOut } : {}),
        ...(resultCode !== null ? { resultCode } : {}),
        ...(resultSucc !== null ? { resultSucc } : {}),
        ...(resultMessage !== null ? { resultMessage: clip(resultMessage, MAX_LOG_TEXT, secrets) } : {}),
        causes: chain.map(link => ({
            name: link.name || null,
            ...(link.code ? { code: link.code } : {}),
            message: clip(link.message, MAX_LOG_TEXT, secrets)
        })),
        ...(raw !== null ? { raw: clip(raw, MAX_LOG_RAW, secrets) } : {}),
        ...(Object.keys(details).length ? { details } : {})
    };
    // Catches the fields not clipped above (URL, names).
    return maskSecrets(log, secrets);
}

function assertSuccessfulResult(result, metadata, prepareOnly) {
    // The retry policy hands back null after the platform answered "token
    // expired" (10011) on every attempt.
    if (result === null) {
        throw new OfficialJumpExecutionError('official-compat 令牌连续失效', {
            code: 'OFFICIAL_JUMP_TOKEN_EXHAUSTED',
            details: metadata
        });
    }
    if (!result || typeof result !== 'object' || Number(result.code) !== 10000 || result.succ !== true) {
        throw new OfficialJumpExecutionError('official-compat 返回非成功 Result', {
            code: 'OFFICIAL_JUMP_RESULT_FAILURE',
            details: {
                ...metadata,
                resultCode: result && typeof result === 'object' ? result.code : null,
                resultSucc: result && typeof result === 'object' ? result.succ : null,
                resultMessage: result && typeof result === 'object' ? result.message : null,
                operationName: result && typeof result === 'object' ? result.operationName : null
            }
        });
    }
    if (prepareOnly) return null;
    if (typeof result.data !== 'string' || result.data.length === 0) {
        throw new OfficialJumpExecutionError('official-compat 成功 Result 缺少登录 data', {
            code: 'OFFICIAL_JUMP_DATA_MISSING',
            details: metadata
        });
    }
    return result.data;
}

export async function executeOfficialJump(config, context = {}, dependencies, { strictAccountSync = false } = {}) {
    if (!dependencies) throw new TypeError('official dependencies 必须显式注入');
    const { method, serviceName } = resolveOfficialPlatform(config.method);
    const suppliedBaseUrl = selectOfficialBaseUrl(config, context);
    const reportStage = async (stage, message) => {
        if (typeof context?.onStage === 'function') await context.onStage(stage, message);
    };
    if (method === 'direct') {
        await reportStage('check_connection', '正在校验 official-compat 平台配置…');
        const directUrl = buildDirectJumpUrl(suppliedBaseUrl);
        await reportStage('prepare_entry', '连接检查完成，正在准备入口…');
        return directUrl;
    }

    if (method === 'paasV2') {
        const mappedParameters = mapMarchCenterToOfficialParameters(config, context, suppliedBaseUrl);
        const adapter = createPaasV2Adapter({
            config,
            fetchImplementation: dependencies.fetchImplementation,
            tokenStore: dependencies.paasV2TokenStore
        });
        await reportStage('check_connection', '正在获取大渔智能体平台 token…');
        const postForm = await adapter.buildJumpForm(mappedParameters, context);
        await reportStage('prepare_entry', '大渔智能体入口已就绪，正在准备免密跳转…');
        return { postForm };
    }

    const baseUrl = validateConfirmedOfficialBaseUrl(suppliedBaseUrl);
    const commonMethod = selectOfficialCommonMethod(config, context);
    const mappedParameters = mapMarchCenterToOfficialParameters(config, context, baseUrl);
    const parameters = method === 'java' && context.accountWasReady === true && context.forceProvision !== true
        ? Object.freeze({ ...mappedParameters, accountWasReady: true })
        : mappedParameters;
    const soapUrl = ticket => buildSoapJumpUrl(baseUrl, ticket, 'itmc', {
        includeNeedTheoryScore: commonMethod === 'commonReturnTeacherBaseInfo',
        returnUrl: context.soapReturnUrl
    });
    const metadata = {
        adapter: 'official-compat', method, serviceName,
        commonMethod, targetHost: targetHost(baseUrl)
    };
    let credentials = null;
    try {
        await reportStage('check_connection', '正在校验 official-compat 平台配置…');
        if (SOAP_METHODS.has(method) && context.accountWasReady === true && context.forceProvision !== true) {
            // SOAP platform tickets are generated locally. Once MarchCenter
            // has positively provisioned this exact role/account, entering it
            // again does not need three remote existence checks. Administrators
            // can clear that readiness marker from the card maintenance panel
            // to force the full verify-and-repair workflow next time.
            const ticket = buildCiphertext({
                studentID: parameters.loginName,
                password: '',
                nickName: ''
            }, 'itmc');
            await reportStage('prepare_entry', '账号已就绪，正在通过快速通道准备入口…');
            return soapUrl(ticket);
        }
        credentials = await dependencies.credentialsProvider.getCredentials({ method, config });
        const entrance = dependencies.trainingEntrance || createTrainingEntrance();
        if (context.showLaunchProgress) await reportStage('check_class', '正在核对平台班级…');
        const result = await entrance.executeNew({
            serviceName,
            methodName: commonMethod,
            parameters,
            url: baseUrl,
            ...(strictAccountSync && method === 'java' ? { strictAccountSync } : {}),
            ...(context.prepareOnly ? { prepareOnly: true } : {}),
            ...(context.justPrepared && parameters.accountWasReady ? { justPrepared: true } : {}),
            adapterOptions: {
                ...(context.showLaunchProgress ? {
                    onAccountCheck: () => reportStage('create_account', '正在检查账号，缺失时自动创建…')
                } : {}),
                fetchImplementation: dependencies.fetchImplementation,
                tokenStore: dependencies.tokenStore,
                credentials,
                timeoutMs: dependencies.timeoutMs,
                maxResponseBytes: dependencies.maxResponseBytes
            }
        });
        const resultData = assertSuccessfulResult(result, metadata, context.prepareOnly);
        if (context.prepareOnly) return { success: true };
        await reportStage('check_class', '远端班级检查已成功完成');
        await reportStage('create_account', '远端账号检查与必要创建已成功完成');
        const redirectUrl = method === 'java'
            ? (commonMethod === 'commonReturnTeacherBaseInfo'
                ? buildJavaTeacherJumpUrl(baseUrl, resultData)
                : buildJavaJumpUrl(baseUrl, resultData, context.returnUrl))
            : soapUrl(resultData);
        await reportStage('prepare_entry', '账号与班级已就绪，正在准备入口…');
        return redirectUrl;
    } catch (cause) {
        dependencies.logger.error(failureLog({
            method, serviceName, baseUrl, commonMethod, error: cause,
            secrets: injectedSecrets(config, credentials)
        }));
        if (cause instanceof OfficialJumpExecutionError) throw cause;
        // The adapter's own details stay; routing metadata rides alongside.
        const code = cause?.code || 'OFFICIAL_JUMP_EXECUTION_ERROR';
        const stage = cause?.stage || 'jump-execution';
        throw new OfficialJumpExecutionError('official-compat 执行失败', {
            cause,
            code,
            stage,
            details: {
                ...detailsOf(cause),
                adapter: 'official-compat', method, serviceName, commonMethod,
                operationStage: stage, targetHost: targetHost(baseUrl), code
            }
        });
    }
}

function plannedSteps(method, commonMethod, parameters) {
    if (method === 'direct') return ['validateUrl', 'returnDirectUrl'];
    if (method === 'paasV2') return ['validateUrl', 'getPlatformToken', 'buildEncryptedJumpData', 'buildPostForm'];
    if (method === 'java') {
        if (commonMethod === 'commonReturnTeacherBaseInfo') {
            return [
                'tokenInfo(cache-or-fetch)',
                'getLoginTeacherName',
                'getUserName(each student)',
                'buildJavaTeacherJumpUrl'
            ];
        }
        return [
            'tokenInfo(cache-or-fetch)',
            'getUserName',
            parameters.trainOrExam === 'exam' ? 'trainingExamPaperV2' : 'trainingExamPaper',
            'buildJavaJumpUrl'
        ];
    }
    const groupStep = method === 'crossBorderCommerce'
        ? 'AddGroup|AddMegagameGroup(if missing)'
        : 'AddTrainGroup|AddAppraisalGroup|AddMegagameGroup(if missing)';
    if (commonMethod === 'commonReturnTeacherBaseInfo') {
        return ['IsGroupExisted', groupStep, 'IsTeacherExisted', 'AddTeacher(if missing)', 'IsStuExisted', 'AddStudent(if missing)', 'buildTicket', 'buildSoapJumpUrl'];
    }
    return ['IsGroupExisted', groupStep, 'IsStuExisted', 'AddStudent(if missing)', 'buildTicket', 'buildSoapJumpUrl'];
}

/** Pure planning only: no credentials, ticket generation, adapter invocation or network. */
export function planOfficialJump(config, context = {}) {
    const { method, serviceName } = resolveOfficialPlatform(config.method);
    const suppliedBaseUrl = selectOfficialBaseUrl(config, context);
    const baseUrl = method === 'direct' ? suppliedBaseUrl
        : method === 'paasV2' ? validateOfficialPaasV2Address(suppliedBaseUrl, 'paasV2 apiBaseUrl/trainPath')
        : validateConfirmedOfficialBaseUrl(suppliedBaseUrl);
    const commonMethod = method === 'direct' || method === 'paasV2' ? null : selectOfficialCommonMethod(config, context);
    const parameters = mapMarchCenterToOfficialParameters(config, context, baseUrl);
    const urlRule = method === 'direct'
        ? 'return input URL unchanged'
        : method === 'paasV2'
            ? 'POST trainJumpPath with data + platformToken'
            : method === 'java'
            ? (commonMethod === 'commonReturnTeacherBaseInfo'
                ? 'baseUrl + /open/teacherIndex?needTheoryScore=1& + result.data'
                : 'baseUrl + /open/enterIndex + ?|& + result.data')
            : (commonMethod === 'commonReturnTeacherBaseInfo'
                ? 'baseUrl + /Login.aspx?type=itmc&data= + result.data + &needTheoryScore=1'
                : 'baseUrl + /Login.aspx?type=itmc&data= + result.data');
    return Object.freeze({
        adapter: 'official-compat',
        platform: method,
        serviceName,
        commonMethod,
        parameters,
        expectedSteps: Object.freeze(plannedSteps(method, commonMethod, parameters)),
        urlRule
    });
}
