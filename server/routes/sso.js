import { launchSimulation } from '../services/simulationRaces.js';
import express from '../compat/express.js';
import pool from '../config/db.js';
import { authMiddleware } from '../middleware/auth.js';
import {
    buildManualCredentialTarget,
    currentManualCredentialLoginUrl
} from '../utils/officialCompat/manualCredentialTarget.js';
import { PAAS_V2_ANSWER_TYPE } from '../utils/officialCompat/paasV2/paasV2Adapter.js';
import { deletePlatformStudent } from '../utils/platformJumpDispatcher.js';
import {
    deletePlatformClass,
    executePlatformJump, preflightPlatformJump
} from '../utils/platformJumpDispatcher.js';
import {
    mapMarchCenterToOfficialParameters,
    selectOfficialBaseUrl
} from '../utils/officialCompat/officialJumpConfig.js';
import { assertCompetitionAccess, isTimeRuleActive } from '../utils/accessControl.js';
import { storedTimeToEpochMs } from '../utils/accessWindow.js';
import { isSuperAdmin, normalizeRole, ROLES } from '../utils/roleAccess.js';
import { decryptSecretValue, encryptSecretValue } from '../utils/configSecrets.js';
import { withD1Lock } from '../utils/d1Lock.js';
import { getEnv, getRuntime, waitUntil } from '../config/runtime.js';
import { allowedOrigins } from '../config/allowedOrigins.js';
import { createRequestDeadline } from '../utils/requestDeadline.js';
import { isItmcOfficial } from '../../src/utils/cardPreparation.js';
import { BRAND_NAME } from '../../src/constants/brand.js';
import { SSO_LAUNCH_TIMEOUT_MS, SSO_REPAIR_TIMEOUT_MS } from '../../src/constants/ssoTiming.js';
import {
    classOwnerOf, isPlatformAccountReady, markPlatformAccountReady
} from '../utils/platformAccountStatus.js';
import { resyncClassAccounts } from '../services/accountClassCleanup.js';
import { issueManualCredential, restoreOriginalPassword, deletePlatformClass as deleteManagedPlatformClass } from '../utils/accountManagementApi.js';
import { readAccountManagementConfig } from '../utils/accountManagementStore.js';
import { ACCOUNT_CAPABLE_METHODS, readJavaClassDeleteBinding, teacherDeleteReason } from '../utils/competitionMaintenance.js';
import { ALLOWED_METHODS, officialDependencyOverrides, resolvePlatformConfig } from '../utils/ssoPlatformConfig.js';
import { validateOfficialCardAddress, validateOfficialTransportAddress } from '../utils/officialCompat/cardAddress.js';
import { normalizeExpertName } from '../utils/officialCompat/java/expertJump.js';
import { normalizeNetExpertName } from '../utils/officialCompat/net/expertJump.js';
import { buildNetAdminLoginPreparation } from '../utils/officialCompat/net/adminLogin.js';
import { buildJavaAdminLoginPreparation } from '../utils/officialCompat/java/adminLogin.js';
import {
    consumeAdminEntryLaunchToken,
    issueAdminEntryLaunchToken
} from '../utils/adminEntryLaunchToken.js';
import { getExpertEntryContract } from '../utils/officialCompat/expertEntryContract.js';
import {
    buildExpertStudentBindingUrl,
    resolveNetExpertTicket
} from '../utils/officialCompat/expertStudentBinding.js';
import { attachSsoModuleInitRoutes, platformFailureReply } from './ssoModuleInit.js';
import { hasCompetitionPlatformIdentity } from '../services/competitionEvents.js';
import { REMOTE_CLASS_ACCOUNTS } from '../services/competitionExpiryCleanup.js';
import { recordServerError } from '../services/systemLogs.js';
import { describePlatformFailure } from '../utils/officialCompat/failureCause.js';

const router = express.Router();

const CLASS_DELETE_METHODS = ACCOUNT_CAPABLE_METHODS;
// A cold .NET class lookup can take 18s. Keep the overall launch deadline
// and allow each SOAP call to finish without retrying account creation.
const NET_LAUNCH_CALL_TIMEOUT_MS = 30_000;
// The platform derives the shared class name from its teacher's username;
// REMOTE_CLASS_ACCOUNTS matches that teacher and their students on one card.

async function withNamedLock(name, action, signal) {
    return withD1Lock(name, action, { waitMs: 10000, leaseMs: 6 * 60 * 1000, signal });
}

// What a failed launch tells the user and the log: platform failures are
// named by their cause and whose side it is; other errors keep their words.
function launchFailure(failure) {
    const described = describePlatformFailure(failure);
    const status = described?.status || failure?.status || 500;
    return {
        status,
        described,
        body: {
            error: described?.message || failure?.message || '免密登录执行失败',
            status,
            code: failure?.code,
            ...(described ? { cause: described.cause, side: described.side } : {})
        }
    };
}

function launchDeadline(req) {
    const configured = Number(getEnv('SSO_LAUNCH_TIMEOUT_MS', SSO_LAUNCH_TIMEOUT_MS));
    const timeoutMs = Number.isSafeInteger(configured) && configured > 0
        ? Math.min(configured, SSO_LAUNCH_TIMEOUT_MS) : SSO_LAUNCH_TIMEOUT_MS;
    const error = Object.assign(new Error('平台响应超时，请重试进入'), { status: 504, code: 'sso_timeout' });
    return createRequestDeadline(timeoutMs, req.raw?.signal, error);
}

// Evaluator targets belong to one concrete competition platform. They must be
// built from the primary platform identity plus that card's successfully
// synchronized additional accounts; MarchCenter class membership is not a
// reliable description of the remote platform roster.
async function readPlatformExpertTargets(actor, competitionId, effectiveConfig, cardUrl) {
    const baseContext = { user: actor, cardUrl, loginRole: 'student', studentIndex: null };
    const primaryIdentity = mapMarchCenterToOfficialParameters(effectiveConfig, baseContext, cardUrl);
    const [additionalStudents] = await pool.query(
        `SELECT student_index AS studentIndex, account_name AS accountName
         FROM user_competition_student_accounts
         WHERE user_id = ? AND competition_id = ? AND status = 'ready'
         ORDER BY student_index`,
        [actor.id, competitionId]
    );
    return [
        {
            rosterIndex: 1,
            displayName: primaryIdentity.loginName,
            accountName: primaryIdentity.loginName,
            context: baseContext
        },
        ...additionalStudents
            .map(row => ({
                rosterIndex: Number(row.studentIndex),
                displayName: String(row.accountName || '').trim(),
                accountName: String(row.accountName || '').trim(),
                context: {
                    ...baseContext,
                    studentIndex: Number(row.studentIndex),
                    accountName: String(row.accountName || '').trim(),
                    loginName: String(row.accountName || '').trim()
                }
            }))
            .filter(target => Number.isInteger(target.rosterIndex)
                && target.rosterIndex > 1 && target.accountName)
    ];
}

async function prepareExpertStudentTarget(target, competitionId, effectiveConfig) {
    const alreadyReady = await isPlatformAccountReady(
        target.context.user.id, competitionId, 'student', target.rosterIndex
    );
    if (alreadyReady) return false;
    await executePlatformJump(effectiveConfig, target.context, officialDependencyOverrides());
    await markPlatformAccountReady(
        target.context.user.id, competitionId, 'student', target.rosterIndex, undefined, classOwnerOf(target.context.user)
    );
    return true;
}

function dashboardUrl(req) {
    const source = req.headers?.origin;
    const origins = allowedOrigins(getRuntime().env);
    return new URL('/', source && origins.has(source) && /^https?:\/\//i.test(source) ? source : req.url);
}

function buildAgentTaskReturnUrl(req, cardId, configuredReturnUrl) {
    const dashboard = dashboardUrl(req);
    if (typeof configuredReturnUrl === 'string' && URL.canParse(configuredReturnUrl, dashboard)) {
        const configured = new URL(configuredReturnUrl, dashboard);
        if (configured.origin === dashboard.origin && !configured.username && !configured.password
            && ['/', '/index.html', '/dashboard'].includes(configured.pathname)) {
            dashboard.search = configured.search;
        }
    }
    dashboard.searchParams.set('agentTaskId', String(cardId));
    return dashboard.href;
}

async function executeSsoRequest(req, body = {}, { onStage, signal, forceAccountSync = false, prepareOnly = false, includeStudents = false } = {}) {
    const { configId, method, competitionId, competitionEventId, context = {}, dryRun = false } = body || {};
    const standalone = body?.testPlatform;
    if (standalone !== undefined) {
        if (!standalone || !isSuperAdmin(req.user) || competitionId != null || competitionEventId !== undefined || configId != null
            || !['teacher', 'student'].includes(standalone.loginRole)
            || !standalonePlatforms().some(item => item.method === method && item.url === standalone.url)) {
            throw Object.assign(new Error('未授权的独立测试平台'), { status: 403 });
        }
    }
    if (competitionEventId !== undefined) {
        if (dryRun) throw Object.assign(new Error('竞赛入口参数无效'), { status: 400 });
        if (typeof competitionEventId !== 'string' || !competitionEventId.startsWith('sim:')) {
            throw Object.assign(new Error('竞赛入口不存在或已关闭'), { status: 404 });
        }
        return launchSimulation(req.user, competitionEventId.slice(4), competitionId, { onStage, signal, dashboard: dashboardUrl(req) });
    }
    if (competitionId && body.recheckAccount === true) forceAccountSync = true;
    const emittedStages = new Set();
    let dedupeStageCallbacks = false;
    const reportStage = async (stage, message = '') => {
        signal?.throwIfAborted();
        if (dedupeStageCallbacks && emittedStages.has(stage)) return;
        emittedStages.add(stage);
        if (typeof onStage === 'function') await onStage(stage, message);
    };
    let trustedConfig = { configId, method };
    // Super administrators may specify ordinary accounts for diagnostics.
    const requestedContext = standalone
        ? { cardUrl: standalone.url, loginRole: standalone.loginRole }
        : isSuperAdmin(req.user) ? context : { studentIndex: context?.studentIndex };
    const trustedContext = { ...requestedContext, user: req.user, onStage: reportStage, soapReturnUrl: dashboardUrl(req).href };
    let accountWasReady = false;
    let batchStudents;
    let restoreCard = null;
    let manualCredentialActive = false;
    const accountRole = normalizeRole(req.user.role);
    trustedContext.loginRole = accountRole === ROLES.STUDENT
        ? 'student'
        : ((standalone || context)?.loginRole === 'teacher' ? 'teacher' : 'student');

    await reportStage('check_connection', '正在检查平台连接与配置…');

    if (competitionId) {
        await assertCompetitionAccess(req.user, competitionId);
        const [cards] = await pool.query(
            `SELECT id, url, category, source_competition_id AS reusesLogin, unlock_time AS unlockTime, lock_time AS lockTime,
                    sso_method AS ssoMethod, sso_config_id AS ssoConfigId, class_type AS classType,
                    account_api_id AS accountApiId, account_db_name AS accountDbName,
                    account_table_name AS accountTableName,
                    account_username_column AS accountUsernameColumn,
                    account_password_column AS accountPasswordColumn,
                    account_password_algorithm AS accountPasswordAlgorithm,
                    manual_credential_enabled AS manualCredentialEnabled,
                    restore_original_password_before_sso AS restoreOriginalPasswordBeforeSso,
                    restore_original_password_ciphertext AS restoreOriginalPasswordCiphertext,
                    paas_v2_plug_flag AS paasV2PlugFlag,
                    paas_v2_software_unique AS paasV2SoftwareUnique
             FROM competitions WHERE id = ?`,
            [competitionId]
        );
        if (!cards.length) {
            const error = new Error('竞赛卡片不存在');
            error.status = 404;
            throw error;
        }
        const card = cards[0];
        if (isItmcOfficial(card) && ACCOUNT_CAPABLE_METHODS.has(card.ssoMethod)) {
            if (prepareOnly) throw Object.assign(new Error('ITMC官方卡片仅在点击时检查'), { status: 409 });
            forceAccountSync = true;
        }
        if (prepareOnly) {
            if (!ACCOUNT_CAPABLE_METHODS.has(card.ssoMethod) || !isTimeRuleActive(card)) {
                throw Object.assign(new Error('当前卡片不支持预检查'), { status: 409 });
            }
            const [opened] = await pool.query(
                `SELECT 1 FROM user_workflow_status w
                 WHERE w.user_id = ? AND w.competition_id = ?
                 AND NOT EXISTS (SELECT 1 FROM user_class_removals r
                     WHERE r.competition_id = w.competition_id AND (r.user_id = w.user_id
                        OR r.user_id = (SELECT id FROM users WHERE username = ?))) LIMIT 1`,
                [req.user.id, competitionId, req.user.classTeacherUsername || null]
            );
            if (!opened.length) throw Object.assign(new Error('卡片未打开或已移除'), { status: 409 });
        }
        if (card.ssoMethod === 'paasV2') trustedContext.loginRole = 'student';
        restoreCard = card;
        trustedConfig = {
            configId: card.ssoConfigId,
            method: card.ssoMethod,
            classType: card.classType,
            plugFlag: card.paasV2PlugFlag || null,
            answerType: card.ssoMethod === 'paasV2' ? PAAS_V2_ANSWER_TYPE : null,
            softwareUnique: card.paasV2SoftwareUnique || null
        };
        trustedContext.cardUrl = card.url;
        // The official adapters take Java long milliseconds, not the stored ISO text.
        trustedContext.startTime = storedTimeToEpochMs(card.unlockTime);
        trustedContext.endTime = storedTimeToEpochMs(card.lockTime);
        const requestedStudentIndex = Number(trustedContext.studentIndex);
        if (Number.isInteger(requestedStudentIndex) && requestedStudentIndex > 1) {
            const [accounts] = await pool.query(
                `SELECT id, account_name AS accountName FROM user_competition_student_accounts
                 WHERE user_id = ? AND competition_id = ? AND student_index = ? AND status = 'ready'`,
                [req.user.id, competitionId, requestedStudentIndex]
            );
            if (!accounts.length) {
                const error = new Error('学生子账号不存在或尚未就绪');
                error.status = 403;
                throw error;
            }
            trustedContext.accountName = accounts[0].accountName;
            accountWasReady = !prepareOnly && await isPlatformAccountReady(
                req.user.id, competitionId, 'student', requestedStudentIndex
            );
        } else {
            trustedContext.studentIndex = null;
            accountWasReady = !prepareOnly && await isPlatformAccountReady(
                req.user.id, competitionId, trustedContext.loginRole, 1
            );
        }
        trustedContext.accountWasReady = accountWasReady && !forceAccountSync;
        trustedContext.showLaunchProgress = !prepareOnly && ACCOUNT_CAPABLE_METHODS.has(card.ssoMethod)
            && (!trustedContext.accountWasReady || body.prepared !== true);
        if (Number(card.manualCredentialEnabled) === 1 && card.restoreOriginalPasswordBeforeSso) {
            const [manualRows] = await pool.query(
                `SELECT username FROM user_manual_teacher_credentials
                 WHERE user_id = ? AND competition_id = ? LIMIT 1`,
                [req.user.id, competitionId]
            );
            manualCredentialActive = manualRows.length > 0;
        }
    } else if (!isSuperAdmin(req.user)) {
        const error = new Error('普通用户必须通过竞赛卡片执行免密登录');
        error.status = 403;
        throw error;
    }

    const { config, effectiveConfig } = await resolvePlatformConfig(trustedConfig, trustedContext);
    if (trustedConfig.method === 'paasV2') {
        if (restoreCard) {
            const returnUrl = buildAgentTaskReturnUrl(req, restoreCard.id, effectiveConfig.returnUrl);
            effectiveConfig.returnUrl = returnUrl;
            trustedContext.returnUrl = returnUrl;
        }
        for (const field of ['plugFlag', 'answerType', 'softwareUnique']) {
            if (trustedConfig[field] !== null && trustedConfig[field] !== undefined) {
                effectiveConfig[field] = trustedConfig[field];
                config[field] = trustedConfig[field];
            }
        }
    }
    dedupeStageCallbacks = true;

    if (!config.method || !ALLOWED_METHODS.has(config.method)) {
        const error = new Error('该配置未绑定新版免密登录接口');
        error.status = 400;
        throw error;
    }
    if (prepareOnly && trustedContext.loginRole === 'teacher' && config.method !== 'java') {
        // The caller selects a card only. Derive all identities from this user
        // before checking for reserved competition accounts.
        trustedContext.studentList = [];
        if (includeStudents) {
            const primary = mapMarchCenterToOfficialParameters(effectiveConfig,
                { ...trustedContext, loginRole: 'student' }, trustedContext.cardUrl);
            const [others] = await pool.query(
                `SELECT student_index AS studentIndex, account_name AS accountName
                 FROM user_competition_student_accounts WHERE user_id = ? AND competition_id = ?
                 AND status = 'ready' AND student_index >= 2 ORDER BY student_index`,
                [req.user.id, competitionId]
            );
            batchStudents = [{ studentIndex: 1, accountName: primary.loginName }, ...others];
            trustedContext.studentList = batchStudents.map(student => student.accountName);
        }
    }
    if (ACCOUNT_CAPABLE_METHODS.has(config.method)) {
        const identity = mapMarchCenterToOfficialParameters(effectiveConfig, trustedContext, selectOfficialBaseUrl(effectiveConfig, trustedContext));
        if (standalone && standalone.accountName !== identity.loginName) {
            throw Object.assign(new Error('账号与当前用户的授权身份不匹配'), { status: 403 });
        }
        if (await hasCompetitionPlatformIdentity(identity)) {
            throw Object.assign(new Error('独立竞赛账号须通过对应的竞赛入口登录'), { status: 403 });
        }
    }
    if (dryRun) {
        const preflight = await preflightPlatformJump(effectiveConfig, trustedContext);
        const checks = Array.isArray(preflight)
            ? preflight
            : [
                `已选择 ${preflight.adapter}`,
                `已匹配服务：${preflight.serviceName}`,
                `目标地址校验通过：${preflight.target.protocol}//${preflight.target.host}${preflight.target.path}`,
                `最终地址规则：${preflight.urlRule}`
            ];
        await reportStage('prepare_entry', '配置检查完成');
        return { success: true, checks, accountWasReady };
    }
    let passwordRestored = false;
    const executeJump = async (locked = false) => {
        signal?.throwIfAborted();
        if (locked && !forceAccountSync) {
            // An earlier request may have finished syncing while this request waited.
            accountWasReady = await isPlatformAccountReady(
                req.user.id, competitionId, trustedContext.loginRole, trustedContext.studentIndex || 1
            );
            trustedContext.accountWasReady = accountWasReady;
        }
        if (
            !prepareOnly && competitionId
            && manualCredentialActive
            && Number(restoreCard?.manualCredentialEnabled) === 1
            && restoreCard?.restoreOriginalPasswordBeforeSso
        ) {
            const [pendingRows] = await pool.query(
                `SELECT username, saved_original FROM user_manual_teacher_credentials
                 WHERE user_id = ? AND competition_id = ? LIMIT 1`,
                [req.user.id, competitionId]
            );
            if (pendingRows.length) {
                await reportStage('create_account', '正在恢复平台账号的免密状态…');
                const restoreContext = {
                    ...trustedContext,
                    loginRole: 'teacher',
                    studentIndex: null
                };
                const target = buildManualCredentialTarget(effectiveConfig, restoreContext);
                if (target.username !== pendingRows[0].username) {
                    throw Object.assign(new Error('教师账号已变化，无法恢复旧账号密码'), { status: 409 });
                }
                const accountApiConfig = await readAccountManagementConfig(restoreCard.accountApiId || '');
                if (!accountApiConfig) {
                    const error = new Error('无法恢复免密登录：竞赛卡片绑定的账号管理 API 不可用');
                    error.status = 409;
                    throw error;
                }
                await restoreOriginalPassword(
                    accountApiConfig,
                    target.system,
                    target.username,
                    restoreCard.url,
                    restoreCard.accountDbName,
                    restoreCard.accountTableName,
                    restoreCard.accountUsernameColumn,
                    restoreCard.accountPasswordColumn,
                    restoreCard.accountPasswordAlgorithm,
                    pendingRows[0].saved_original ? decryptSecretValue(pendingRows[0].saved_original) : restoreCard.restoreOriginalPasswordCiphertext || '',
                    { signal }
                );
                await pool.query(
                    `DELETE FROM user_manual_teacher_credentials
                     WHERE user_id = ? AND competition_id = ?`,
                    [req.user.id, competitionId]
                );
                passwordRestored = true;
            }
        }
        signal?.throwIfAborted();
        trustedContext.prepareOnly = prepareOnly;
        trustedContext.justPrepared = body.prepared === true && trustedContext.accountWasReady && !forceAccountSync;
        const result = await executePlatformJump(effectiveConfig, trustedContext, {
            ...officialDependencyOverrides(),
            official: { signal, ...(effectiveConfig.method === 'net' ? { timeoutMs: NET_LAUNCH_CALL_TIMEOUT_MS } : {}) }
        });
        if (competitionId) {
            const saved = await markPlatformAccountReady(
                req.user.id, competitionId, trustedContext.loginRole, trustedContext.studentIndex || 1, restoreCard,
                classOwnerOf(trustedContext.user), batchStudents
            );
            if (!saved) throw Object.assign(new Error('竞赛入口已更新，请重新进入'), { status: 409 });
        }
        return result;
    };
    const executed = competitionId && (forceAccountSync || !accountWasReady || manualCredentialActive)
        ? await withNamedLock(
            manualCredentialActive
                ? `mc-sso-${req.user.id}-${competitionId}-password-restore`
                : `mc-sso-${req.user.id}-${competitionId}-${trustedContext.loginRole}-${trustedContext.studentIndex || 1}`,
            () => executeJump(true),
            signal
        )
        : await executeJump();
    if (prepareOnly) return batchStudents
        ? { success: true, studentIndexes: batchStudents.map(student => student.studentIndex) }
        : { success: true };
    const redirectUrl = typeof executed === 'string' ? executed : null;
    const postForm = executed && typeof executed === 'object' && executed.postForm ? executed.postForm : null;
    await reportStage('prepare_entry', '入口已准备完成');
    return { success: true, redirectUrl, postForm, adapter: effectiveConfig.serviceName, accountWasReady, passwordRestored };
}

// Reuse the ordinary account identity and access checks. Never accept a client
// supplied platform address, account name, event or credential in this route.
router.post('/prepare', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { competitionId, loginRole, studentIndex = 1 } = req.body || {};
    if (!Number.isSafeInteger(competitionId) || competitionId < 1
        || !['student', 'teacher'].includes(loginRole)
        || !Number.isSafeInteger(studentIndex) || studentIndex < 1
        || (loginRole === 'teacher' && studentIndex !== 1)) {
        return res.status(400).json({ error: '无效的卡片或账号' });
    }
    if (normalizeRole(req.user.role) === ROLES.STUDENT && (loginRole !== 'student' || studentIndex !== 1)) {
        return res.status(403).json({ error: '只能检查本人的学生账号' });
    }
    const deadline = launchDeadline(req);
    try {
        const prepared = await executeSsoRequest(req, { competitionId, context: { loginRole, studentIndex } },
            { signal: deadline.signal, forceAccountSync: true, prepareOnly: true,
                includeStudents: req.body.includeStudents === true });
        return res.json(prepared);
    } catch (error) {
        const failure = deadline.signal.aborted ? deadline.signal.reason : error;
        const own = Number(failure?.status) || 502;
        // A business answer (403, 409...) keeps its status; a platform failure
        // says whose side it is, and its full description goes to the log.
        const described = own >= 500 ? describePlatformFailure(failure) : null;
        if (described) req.systemLog = { message: described.title, details: { failure: described } };
        return res.status(described ? Math.max(described.status, 502) : own).json({
            error: '平台账号检查未完成',
            ...(described ? { cause: described.cause, side: described.side } : {})
        });
    } finally {
        deadline.dispose();
    }
});

router.post('/execute/stream', authMiddleware, async (req, res) => {
    const encoder = new TextEncoder();
    const deadline = launchDeadline(req);
    let closed = false;
    const stream = new ReadableStream({
        start(controller) {
            const send = (event, data) => {
                if (closed) return;
                try {
                    controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
                } catch { closed = true; }
            };
            (async () => {
                try {
                    const result = await executeSsoRequest(req, req.body, {
                        signal: deadline.signal,
                        onStage: (stage, message) => send('stage', { stage, message })
                    });
                    send('result', { data: result });
                } catch (error) {
                    const failure = deadline.signal.aborted ? deadline.signal.reason : error;
                    // The browser went away (tab closed, launch cancelled or the
                    // user's own connection dropped): nobody is left to answer and
                    // nothing on the server or platform failed.
                    const clientGone = closed || (deadline.signal.aborted && failure?.code !== 'sso_timeout');
                    if (clientGone) return;
                    const { status, described, body } = launchFailure(failure);
                    send('error', body);
                    // The stream already answered 200, so the router's 5xx hook
                    // never sees this failure: log it here.
                    if (status >= 500) {
                        recordServerError({
                            req, route: '/api/sso/execute/stream', requestId: null, status,
                            message: described?.title || failure?.message || '免密登录执行失败', error: failure,
                            // One open row per card and platform reason, so two cards
                            // failing differently are not folded into one entry.
                            ...(described ? {
                                details: { failure: described },
                                key: `${req.body?.competitionId ?? ''}|${described.code ?? ''}`
                            } : {})
                        });
                    }
                } finally {
                    deadline.dispose();
                    if (!closed) {
                        closed = true;
                        try { controller.close(); } catch { /* client disconnected */ }
                    }
                }
            })();
        },
        cancel(reason) {
            closed = true;
            deadline.cancel(reason);
            deadline.dispose();
        }
    });
    return res.stream(stream, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no'
    });
});

router.post('/execute', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const deadline = launchDeadline(req);
    try {
        return res.json(await executeSsoRequest(req, req.body, { signal: deadline.signal }));
    } catch (error) {
        const failure = deadline.signal.aborted ? deadline.signal.reason : error;
        console.error('[SSO] 执行失败：', failure?.message);
        const described = describePlatformFailure(failure);
        if (described) req.systemLog = { message: described.title, details: { failure: described } };
        return res.status(failure?.status || 500).json({ error: failure?.message || '免密登录执行失败', code: failure?.code });
    } finally {
        deadline.dispose();
    }
});

router.post('/account-readiness/:competitionId/repair', authMiddleware, async (req, res) => {
    if (normalizeRole(req.user.role) === ROLES.STUDENT) {
        return res.status(403).json({ error: '学生账号不能操作系统维护入口' });
    }
    const competitionId = Number(req.params.competitionId);
    if (!Number.isInteger(competitionId) || competitionId < 1) {
        return res.status(400).json({ error: '竞赛卡片无效' });
    }
    const timeoutError = Object.assign(new Error('账号同步超时，请继续修复剩余账号'), { status: 504 });
    const deadline = createRequestDeadline(SSO_REPAIR_TIMEOUT_MS, req.raw?.signal, timeoutError);
    try {
        await assertCompetitionAccess(req.user, competitionId);
        const [cards] = await pool.query(
            'SELECT sso_method AS ssoMethod FROM competitions WHERE id = ? LIMIT 1',
            [competitionId]
        );
        const card = cards[0];
        if (!card) return res.status(404).json({ error: '竞赛卡片不存在' });
        if (!ACCOUNT_CAPABLE_METHODS.has(card.ssoMethod)) {
            return res.status(409).json({ error: '当前平台不支持账号同步维护' });
        }
        const { repaired, failed } = await withNamedLock(`mc-login-repair-${req.user.id}-${competitionId}`, async () => {
            const [accounts] = await pool.query(`SELECT student_index AS studentIndex
                FROM user_competition_student_accounts
                WHERE user_id = ? AND competition_id = ? AND status = 'ready' AND student_index >= 2
                ORDER BY student_index`, [req.user.id, competitionId]);
            const available = [
                { loginRole: 'teacher', studentIndex: 1 },
                { loginRole: 'student', studentIndex: 1 },
                ...accounts.map(({ studentIndex }) => ({ loginRole: 'student', studentIndex }))
            ];
            const targetKey = ({ loginRole, studentIndex }) => `${loginRole}:${studentIndex}`;
            const requested = req.body?.targets;
            let targets = available;
            if (requested !== undefined) {
                if (!Array.isArray(requested) || !requested.length || requested.length > available.length
                    || requested.some(target => !target || !['teacher', 'student'].includes(target.loginRole)
                        || !Number.isSafeInteger(target.studentIndex))) {
                    throw Object.assign(new Error('修复账号列表无效'), { status: 400 });
                }
                const keys = new Set(requested.map(targetKey));
                targets = available.filter(target => keys.has(targetKey(target)));
                if (targets.length !== requested.length) throw Object.assign(new Error('修复账号列表已变化，请重新打开维护面板'), { status: 400 });
            }
            const repaired = [];
            const failed = [];
            for (const target of targets) {
                try {
                    await executeSsoRequest(req, { competitionId, context: target }, { forceAccountSync: true, signal: deadline.signal });
                    if (target.loginRole === 'student') {
                        await pool.query(`DELETE FROM user_competition_expert_student_bindings
                            WHERE user_id = ? AND competition_id = ? AND student_index = ?`,
                            [req.user.id, competitionId, target.studentIndex]);
                    }
                    repaired.push(target);
                } catch (error) {
                    req.raw?.signal?.throwIfAborted();
                    const message = deadline.signal.aborted ? timeoutError.message
                        : describePlatformFailure(error)?.message || error.message || '账号同步失败';
                    failed.push({ ...target, message });
                }
            }
            return { repaired, failed };
        }, deadline.signal);
        return res.json({
            success: failed.length === 0,
            mode: card.ssoMethod === 'java' ? 'java_repaired' : 'soap_repaired',
            repaired,
            failed
        });
    } catch (error) {
        const status = Number(error.statusCode || error.status) || 500;
        return res.status(status >= 400 && status < 600 ? status : 500).json({
            error: error.message || '重新校验准备失败'
        });
    } finally {
        deadline.dispose();
    }
});

/**
 * Prepare the original evaluator entry for Java and .NET platforms.
 *
 * The recovered Java platform decrypts expertuserdata at /open/toExpertPage;
 * getExpertName() then creates/reuses a type-4 evaluator and initializes its
 * student/module association before returning the evaluator page. The legacy
 * .NET/e-commerce branch first asks the vendor's loaduserscore endpoint for
 * the selected student's remote evaluator ticket, then opens
 * /login.aspx?op=expertlogin with that returned ticket. MarchCenter only
 * prepares the student prerequisite and the vendor-native browser entry; it
 * never treats the student account as the evaluator account.
 */
router.post('/expert-accounts/:competitionId', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');

    // The judge entry belongs to administrators and super administrators only.
    if (![ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(normalizeRole(req.user.role))) {
        return res.status(403).json({ error: '只有管理员可以进入评委端' });
    }

    const competitionId = Number(req.params.competitionId);
    if (!Number.isInteger(competitionId) || competitionId < 1) {
        return res.status(400).json({ error: '竞赛卡片无效' });
    }

    try {
        await assertCompetitionAccess(req.user, competitionId);
        const [cards] = await pool.query(
            `SELECT id, url, sso_method AS ssoMethod, sso_config_id AS ssoConfigId, class_type AS classType
             FROM competitions WHERE id = ? LIMIT 1`,
            [competitionId]
        );
        const card = cards[0];
        if (!card) return res.status(404).json({ error: '竞赛卡片不存在' });
        if (!['java', 'net'].includes(card.ssoMethod)) {
            return res.status(400).json({ error: '当前竞赛平台暂不支持评委端' });
        }

        const baseContext = {
            user: req.user,
            cardUrl: card.url,
            loginRole: 'student',
            studentIndex: null
        };
        const { effectiveConfig } = await resolvePlatformConfig({
            configId: card.ssoConfigId,
            method: card.ssoMethod,
            classType: card.classType
        }, baseContext);
        await validateOfficialTransportAddress(effectiveConfig, baseContext);

        const prepared = await withNamedLock(
            `mc-expert-${req.user.id}-${competitionId}`,
            async () => {
                const [existingRows] = await pool.query(
                    `SELECT account_name AS accountName
                     FROM user_competition_expert_accounts
                     WHERE user_id = ? AND competition_id = ? LIMIT 1`,
                    [req.user.id, competitionId]
                );
                // The evaluator name belongs to this account (its stored or default
                // name); a name from the request could take over another user's evaluator.
                const defaultName = `${String(effectiveConfig.expertPrefix ?? 'mcpw').trim() || 'mcpw'}${req.user.username}`;
                const expertName = (card.ssoMethod === 'java'
                    ? normalizeExpertName
                    : normalizeNetExpertName)(
                    existingRows[0]?.accountName || defaultName,
                    defaultName
                );

                const targets = await readPlatformExpertTargets(
                    req.user, competitionId, effectiveConfig, card.url
                );
                if (!targets.length) {
                    const error = new Error('目标平台还没有可评审的学生账号');
                    error.status = 409;
                    throw error;
                }

                const requestedStudentIndex = Number(req.body?.studentIndex ?? 1);
                const selectedStudent = targets.find(
                    target => target.rosterIndex === requestedStudentIndex
                );
                if (!selectedStudent) {
                    const error = new Error('未找到目标平台中的对应学生账号');
                    error.status = 404;
                    throw error;
                }
                // Same per-student lock as a normal launch and the background warm-up,
                // so one remote student account is never prepared twice at once.
                const studentLock = target => `mc-sso-${req.user.id}-${competitionId}-student-${target.rosterIndex}`;
                const newlyPrepared = await withNamedLock(studentLock(selectedStudent),
                    () => prepareExpertStudentTarget(selectedStudent, competitionId, effectiveConfig));

                // 用户只等待当前选择的学生。其余班级账号在响应后尽力预热，
                // 下一次点击对应标签时通常可以直接取得评委票据。
                const remainingTargets = targets.filter(target => target !== selectedStudent);
                if (remainingTargets.length) {
                    waitUntil((async () => {
                        for (const target of remainingTargets) {
                            try {
                                await withNamedLock(
                                    studentLock(target),
                                    () => prepareExpertStudentTarget(target, competitionId, effectiveConfig)
                                );
                            } catch (error) {
                                console.warn('[SSO] 评委学生后台预热失败：', {
                                    competitionId,
                                    studentIndex: target.rosterIndex,
                                    message: error.message
                                });
                            }
                        }
                    })());
                }
                const redirectUrl = card.ssoMethod === 'net'
                    ? await resolveNetExpertTicket({
                        baseUrl: card.url,
                        config: effectiveConfig,
                        expertName,
                        studentAccountName: selectedStudent.accountName
                    })
                    : buildExpertStudentBindingUrl(
                        card.ssoMethod,
                        card.url,
                        effectiveConfig,
                        expertName,
                        selectedStudent.accountName
                    );
                await pool.query(
                    `INSERT INTO user_competition_expert_accounts
                        (user_id, competition_id, account_name, status, updated_at)
                     VALUES (?, ?, ?, 'entry_ready', CURRENT_TIMESTAMP)
                     ON CONFLICT(user_id, competition_id) DO UPDATE SET
                        account_name = excluded.account_name,
                        status = 'entry_ready',
                        updated_at = CURRENT_TIMESTAMP`,
                    [req.user.id, competitionId, expertName]
                );
                return {
                    expertName,
                    studentLoginName: selectedStudent.accountName,
                    studentLoginNames: targets.map(target => target.accountName),
                    selectedStudentIndex: selectedStudent.rosterIndex,
                    newlyBoundStudentCount: newlyPrepared ? 1 : 0,
                    redirectUrl,
                    entryContract: getExpertEntryContract(
                        card.ssoMethod,
                        effectiveConfig.expertEntryMode
                    )
                };
            }
        );

        return res.json({
            success: true,
            account: {
                accountName: prepared.expertName,
                studentAccountName: prepared.studentLoginName,
                studentAccountNames: prepared.studentLoginNames,
                selectedStudentIndex: prepared.selectedStudentIndex,
                boundStudentCount: prepared.studentLoginNames.length,
                newlyBoundStudentCount: prepared.newlyBoundStudentCount
            },
            remoteProvisioning: prepared.entryContract,
            redirectUrl: prepared.redirectUrl
        });
    } catch (error) {
        console.error('[SSO] 评委入口失败：', error.message);
        const described = describePlatformFailure(error);
        if (described) req.systemLog = { message: described.title, details: { failure: described } };
        const status = described?.status || Number(error.statusCode || error.status) || 500;
        return res.status(status >= 400 && status < 600 ? status : 500).json({
            error: described?.message || error.message || '评委入口准备失败',
            ...(described ? { cause: described.cause, side: described.side } : {})
        });
    }
});

router.get('/admin-credential/:competitionId', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    if (!isSuperAdmin(req.user)) {
        return res.status(403).json({ error: '仅超级管理员可查看平台管理员账户' });
    }
    const competitionId = Number(req.params.competitionId);
    if (!Number.isInteger(competitionId) || competitionId < 1) {
        return res.status(400).json({ error: '竞赛卡片无效' });
    }

    try {
        await assertCompetitionAccess(req.user, competitionId);
        const [cards] = await pool.query(
            `SELECT url, sso_method AS ssoMethod,
                    admin_entry_enabled AS adminEntryEnabled,
                    admin_entry_credentials AS adminEntryCredentials
             FROM competitions WHERE id = ? LIMIT 1`,
            [competitionId]
        );
        const card = cards[0];
        if (!card) return res.status(404).json({ error: '竞赛卡片不存在' });
        if (!['java', 'net'].includes(card.ssoMethod) || Number(card.adminEntryEnabled) !== 1 || !card.adminEntryCredentials) {
            return res.status(409).json({ error: '该竞赛卡片尚未配置管理员接口账户服务' });
        }
        const credential = JSON.parse(decryptSecretValue(card.adminEntryCredentials));
        return res.json({
            success: true,
            credential: {
                label: card.ssoMethod === 'java' ? 'Admin' : 'Root',
                loginUrl: card.url,
                username: String(credential.username || ''),
                password: String(credential.password || '')
            }
        });
    } catch (error) {
        const status = Number(error.statusCode || error.status) || 500;
        console.error('[SSO] 读取平台管理员账户失败：', error.message);
        return res.status(status >= 400 && status < 600 ? status : 500).json({
            error: error.message || '读取平台管理员账户失败'
        });
    }
});

router.post('/admin-entry/:competitionId/prepare', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    if (!isSuperAdmin(req.user)) {
        return res.status(403).json({ error: '仅超级管理员可使用平台管理员自动登录' });
    }
    const competitionId = Number(req.params.competitionId);
    if (!Number.isInteger(competitionId) || competitionId < 1) {
        return res.status(400).json({ error: '竞赛卡片无效' });
    }

    try {
        await assertCompetitionAccess(req.user, competitionId);
        const [cards] = await pool.query(
            `SELECT url, sso_method AS ssoMethod,
                    admin_entry_enabled AS adminEntryEnabled,
                    admin_entry_credentials AS adminEntryCredentials
             FROM competitions WHERE id = ? LIMIT 1`,
            [competitionId]
        );
        const card = cards[0];
        if (!card) return res.status(404).json({ error: '竞赛卡片不存在' });
        if (!['java', 'net'].includes(card.ssoMethod)) {
            return res.status(409).json({ error: '管理员自动登录仅适用于 Java 或 .NET 平台' });
        }
        if (Number(card.adminEntryEnabled) !== 1 || !card.adminEntryCredentials) {
            return res.status(409).json({ error: '该竞赛卡片尚未配置管理员账户服务' });
        }

        // Validate the stored target and credentials before issuing the relay
        // ticket, but never send credential-derived fields to the HTTPS app.
        const credential = JSON.parse(decryptSecretValue(card.adminEntryCredentials));
        const preparation = card.ssoMethod === 'java'
            ? buildJavaAdminLoginPreparation(card.url, credential)
            : buildNetAdminLoginPreparation(card.url, credential);
        const launch = await issueAdminEntryLaunchToken({
            userId: req.user.id,
            competitionId
        });
        return res.json({
            success: true,
            preparation: {
                relayPath: `/api/sso/admin-entry/relay/${launch.token}`,
                redirectUrl: preparation.redirectUrl,
                expiresAt: launch.expiresAt
            }
        });
    } catch (error) {
        const status = Number(error.statusCode || error.status) || 500;
        console.error('[SSO] 管理员自动登录准备失败：', error.message);
        return res.status(status >= 400 && status < 600 ? status : 500).json({
            error: error.message || '管理员自动登录准备失败'
        });
    }
});

router.get('/admin-entry/relay/:token', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
        const launch = await consumeAdminEntryLaunchToken(req.params.token);
        if (!launch) {
            return res.status(410).send(`管理员登录链接已使用或已过期，请返回 ${BRAND_NAME} 重试。`);
        }
        const [cards] = await pool.query(
            `SELECT url, sso_method AS ssoMethod,
                    admin_entry_enabled AS adminEntryEnabled,
                    admin_entry_credentials AS adminEntryCredentials
             FROM competitions WHERE id = ? LIMIT 1`,
            [launch.competitionId]
        );
        const card = cards[0];
        if (!card || !['java', 'net'].includes(card.ssoMethod) || Number(card.adminEntryEnabled) !== 1 || !card.adminEntryCredentials) {
            return res.status(409).send('该竞赛卡片的管理员账户服务已停用。');
        }
        const credential = JSON.parse(decryptSecretValue(card.adminEntryCredentials));
        const preparation = card.ssoMethod === 'java'
            ? buildJavaAdminLoginPreparation(card.url, credential)
            : buildNetAdminLoginPreparation(card.url, credential);
        const loginUrl = new URL(preparation.actionUrl);
        for (const [name, value] of Object.entries(preparation.fields)) {
            loginUrl.searchParams.set(name, String(value ?? ''));
        }
        res.setHeader('Location', loginUrl.toString());
        return res.status(302).send('');
    } catch (error) {
        console.error('[SSO] 管理员登录中转失败：', error.message);
        return res.status(500).send(`管理员登录中转失败，请返回 ${BRAND_NAME} 重试。`);
    }
});

router.get('/manual-credential/:competitionId', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const competitionId = Number(req.params.competitionId);
    if (!Number.isInteger(competitionId) || competitionId < 1) {
        return res.status(400).json({ error: '竞赛卡片无效' });
    }

    try {
        await assertCompetitionAccess(req.user, competitionId);
        if (normalizeRole(req.user.role) === ROLES.STUDENT) {
            return res.status(403).json({ error: '学生账号不提供教师主账号登录信息' });
        }
        const [cards] = await pool.query(
            `SELECT url, sso_method AS ssoMethod, manual_credential_enabled AS manualCredentialEnabled
             FROM competitions WHERE id = ?`,
            [competitionId]
        );
        if (!cards.length) return res.status(404).json({ error: '竞赛卡片不存在' });
        if (Number(cards[0].manualCredentialEnabled) !== 1) {
            return res.status(409).json({ error: '该竞赛卡片未启用提取账号信息' });
        }
        const [rows] = await pool.query(
            `SELECT username, login_url AS loginUrl, encrypted_password AS encryptedPassword
             FROM user_manual_teacher_credentials
             WHERE user_id = ? AND competition_id = ?`,
            [req.user.id, competitionId]
        );
        if (!rows.length) return res.json({ success: true, credential: null });

        return res.json({
            success: true,
            credential: {
                loginUrl: currentManualCredentialLoginUrl(cards[0].ssoMethod, cards[0].url, rows[0].loginUrl),
                username: rows[0].username,
                password: decryptSecretValue(rows[0].encryptedPassword),
                passwordPolicy: 'persistent_until_changed'
            }
        });
    } catch (error) {
        const status = Number(error.statusCode || error.status) || 500;
        console.error('[SSO] 读取教师长期密码失败：', error.message);
        return res.status(status >= 400 && status < 600 ? status : 500).json({
            error: error.message || '读取教师长期密码失败'
        });
    }
});

router.post('/manual-credential', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const competitionId = Number(req.body?.competitionId);
    if (!Number.isInteger(competitionId) || competitionId < 1) {
        return res.status(400).json({ error: '竞赛卡片无效' });
    }

    try {
        await assertCompetitionAccess(req.user, competitionId);
        const accountRole = normalizeRole(req.user.role);
        if (accountRole === ROLES.STUDENT) {
            return res.status(403).json({ error: '学生账号不提供教师主账号登录信息' });
        }

        const [cards] = await pool.query(
            `SELECT id, url, sso_method AS ssoMethod, sso_config_id AS ssoConfigId, class_type AS classType,
                    account_api_id AS accountApiId, account_db_provider AS accountDbProvider, account_db_name AS accountDbName,
                    account_table_name AS accountTableName,
                    account_username_column AS accountUsernameColumn,
                    account_password_column AS accountPasswordColumn,
                    account_password_algorithm AS accountPasswordAlgorithm,
                    manual_credential_enabled AS manualCredentialEnabled,
                    restore_original_password_ciphertext AS restoreOriginalPasswordCiphertext
             FROM competitions WHERE id = ?`,
            [competitionId]
        );
        if (!cards.length) return res.status(404).json({ error: '竞赛卡片不存在' });
        const card = cards[0];
        if (Number(card.manualCredentialEnabled) !== 1) {
            return res.status(409).json({ error: '该竞赛卡片未启用提取账号信息' });
        }
        if (!ACCOUNT_CAPABLE_METHODS.has(card.ssoMethod)) {
            return res.status(400).json({ error: '当前接入方式不支持提取账号密码' });
        }
        if (!card.accountDbName) {
            return res.status(409).json({ error: '请先在竞赛卡片中选择该软件对应的数据库' });
        }
        if (!card.accountTableName) {
            return res.status(409).json({ error: '请先在竞赛卡片中选择该软件对应的账号数据表' });
        }
        if (!card.accountUsernameColumn || !card.accountPasswordColumn) {
            return res.status(409).json({ error: '请先在竞赛卡片中选择用户名字段和密码字段' });
        }
        if (!card.accountPasswordAlgorithm) {
            return res.status(409).json({ error: '请先在竞赛卡片中选择该软件使用的密码加密算法' });
        }

        const ready = await isPlatformAccountReady(req.user.id, competitionId, 'teacher', 1);
        if (!ready) {
            return res.status(409).json({ error: '请先通过教师端完成教师主账号的首次创建' });
        }

        const context = {
            user: req.user,
            cardUrl: card.url,
            loginRole: 'teacher',
            studentIndex: null
        };
        const { effectiveConfig } = await resolvePlatformConfig({
            configId: card.ssoConfigId,
            method: card.ssoMethod,
            classType: card.classType
        }, context);
        const target = buildManualCredentialTarget(effectiveConfig, context);
        const accountApiConfig = await readAccountManagementConfig(card.accountApiId || '');
        if (!accountApiConfig) return res.status(409).json({ error: '该竞赛卡片尚未绑定可用的账号管理 API' });
        const credential = await issueManualCredential(
            accountApiConfig,
            target.system,
            target.username,
            card.url,
            card.accountDbName,
            card.accountTableName,
            card.accountUsernameColumn,
            card.accountPasswordColumn,
            card.accountPasswordAlgorithm
        );
        if (!card.restoreOriginalPasswordCiphertext && credential.originalPasswordCiphertext) {
            await pool.query(
                `UPDATE competitions
                 SET restore_original_password_ciphertext = ?
                 WHERE id = ?
                   AND (restore_original_password_ciphertext IS NULL OR restore_original_password_ciphertext = '')`,
                [credential.originalPasswordCiphertext, competitionId]
            );
        }
        await pool.query(
            `INSERT INTO user_manual_teacher_credentials
                (user_id, competition_id, username, login_url, encrypted_password, saved_original, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT(user_id, competition_id) DO UPDATE SET
                username = excluded.username,
                login_url = excluded.login_url,
                encrypted_password = excluded.encrypted_password,
                saved_original = CASE WHEN username = excluded.username THEN COALESCE(saved_original, excluded.saved_original) ELSE excluded.saved_original END,
                updated_at = CURRENT_TIMESTAMP`,
            [req.user.id, competitionId, credential.username, target.loginUrl, encryptSecretValue(credential.password),
                credential.originalPasswordCiphertext ? encryptSecretValue(credential.originalPasswordCiphertext) : null]
        );
        return res.json({
            success: true,
            credential: {
                loginUrl: target.loginUrl,
                username: credential.username,
                password: credential.password,
                passwordPolicy: 'persistent_until_changed'
            }
        });
    } catch (error) {
        const status = Number(error.statusCode || error.status) || 500;
        console.error('[SSO] 提取手动登录信息失败：', error.message);
        return res.status(status >= 400 && status < 600 ? status : 500).json({
            error: error.message || '提取手动登录信息失败'
        });
    }
});

// The operator binds destinations to existing adapters independently of competition cards.
function standalonePlatforms() {
    const raw = getEnv('SSO_TEST_PLATFORMS', '[]');
    const entries = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return entries.map(({ method, url }) => {
        if (!ACCOUNT_CAPABLE_METHODS.has(method) || typeof url !== 'string') throw new Error('测试平台配置无效');
        validateOfficialCardAddress(method, url);
        return { method, url };
    });
}

router.get('/test-platforms', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isSuperAdmin(req.user)) return res.status(403).json({ error: '仅超级管理员可使用测试模式' });
    try {
        const platforms = standalonePlatforms();
        const methods = [...new Set(platforms.map(item => item.method))];
        const names = new Map(await Promise.all(methods.map(async method => {
            const { effectiveConfig } = await resolvePlatformConfig({ method });
            return [method, ['teacher', 'student'].map(loginRole => ({
                loginRole, accountName: mapMarchCenterToOfficialParameters(effectiveConfig,
                    { user: req.user, loginRole }).loginName
            }))];
        })));
        return res.json({ platforms: platforms.map(item => ({ ...item, identities: names.get(item.method) })) });
    } catch {
        return res.status(503).json({ error: '无法读取独立测试平台配置' });
    }
});

// Preview only the signed-in user's identities. No remote lookup or provisioning.
router.get('/test-identities/:competitionId', authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isSuperAdmin(req.user)) return res.status(403).json({ error: '仅超级管理员可使用测试模式' });
    const id = Number(req.params.competitionId);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: '卡片无效' });
    try {
        await assertCompetitionAccess(req.user, id);
        const [[card]] = await pool.query(
            'SELECT url, sso_method AS method, sso_config_id AS configId, class_type AS classType FROM competitions WHERE id = ?', [id]);
        if (!card || !['java', 'net'].includes(card.method)) return res.status(404).json({ error: '没有可用的单点登录卡片' });
        const context = { user: req.user, cardUrl: card.url };
        const { effectiveConfig } = await resolvePlatformConfig(card, context);
        const identities = ['teacher', 'student'].map(loginRole => ({
            loginRole, studentIndex: null,
            accountName: mapMarchCenterToOfficialParameters(effectiveConfig, { ...context, loginRole }, card.url).loginName
        }));
        const [students] = await pool.query(
            `SELECT student_index AS studentIndex, account_name AS accountName
             FROM user_competition_student_accounts WHERE user_id = ? AND competition_id = ?
             AND status = 'ready' AND student_index > 1 ORDER BY student_index`, [req.user.id, id]);
        return res.json({ identities: [...identities, ...students.map(row => ({ ...row, loginRole: 'student' }))] });
    } catch (error) {
        return res.status(error.status || 500).json({ error: '无法读取当前用户的单点登录账号' });
    }
});

router.get('/student-accounts', authMiddleware, async (req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT usa.competition_id AS competitionId, usa.student_index AS studentIndex,
                    usa.account_name AS accountName, usa.created_at AS createdAt,
                    EXISTS(
                        SELECT 1 FROM user_platform_account_status pas
                        WHERE pas.user_id = usa.user_id
                          AND pas.competition_id = usa.competition_id
                          AND pas.login_role = 'student'
                          AND pas.student_index = usa.student_index
                    ) AS platformReady
             FROM user_competition_student_accounts usa
             WHERE usa.user_id = ? AND usa.status = 'ready'
             ORDER BY usa.competition_id, usa.student_index`,
            [req.user.id]
        );
        return res.json(rows);
    } catch (error) {
        return res.status(500).json({ error: error.message || '学生账号读取失败' });
    }
});

router.post('/student-accounts/:competitionId', authMiddleware, async (req, res) => {
    if (normalizeRole(req.user.role) === ROLES.STUDENT) {
        return res.status(403).json({ error: '学生账号不能创建学生子账号' });
    }
    const competitionId = Number(req.params.competitionId);
    if (!Number.isInteger(competitionId) || competitionId < 1) return res.status(400).json({ error: '竞赛卡片无效' });

    let reservationId = null;
    try {
        const [cards] = await pool.query(
            `SELECT id, url, sso_method AS ssoMethod, sso_config_id AS ssoConfigId, class_type AS classType
             FROM competitions WHERE id = ?`,
            [competitionId]
        );
        if (!cards.length) return res.status(404).json({ error: '竞赛卡片不存在' });
        const card = cards[0];
        await assertCompetitionAccess(req.user, competitionId);
        if (!ACCOUNT_CAPABLE_METHODS.has(card.ssoMethod)) {
            return res.status(400).json({ error: '当前接入方式不支持新增学生账号' });
        }

        const context = { user: req.user, cardUrl: card.url, loginRole: 'student', forceProvision: true };
        const { effectiveConfig } = await resolvePlatformConfig({
            configId: card.ssoConfigId,
            method: card.ssoMethod,
            classType: card.classType
        }, context);

        let studentIndex;
        let accountName;
        await withD1Lock(`mc-student-${req.user.id}-${competitionId}`, async () => {
            const [maxRows] = await pool.query(
                'SELECT COALESCE(MAX(student_index), 1) AS maxIndex FROM user_competition_student_accounts WHERE user_id = ? AND competition_id = ?',
                [req.user.id, competitionId]
            );
            studentIndex = Number(maxRows[0].maxIndex) + 1;
            accountName = `${effectiveConfig.studentPrefix ?? 'mcs'}${req.user.username}${studentIndex}`;
            const [insertResult] = await pool.query(
                `INSERT INTO user_competition_student_accounts
                    (user_id, competition_id, student_index, account_name, status)
                 VALUES (?, ?, ?, ?, 'creating')`,
                [req.user.id, competitionId, studentIndex, accountName]
            );
            reservationId = insertResult.insertId;
        }, { waitMs: 5000, leaseMs: 30000 });

        const redirectUrl = await executePlatformJump(effectiveConfig, {
            ...context,
            soapReturnUrl: dashboardUrl(req).href,
            studentIndex
        }, officialDependencyOverrides());
        await pool.query("UPDATE user_competition_student_accounts SET status = 'ready' WHERE id = ?", [reservationId]);
        await markPlatformAccountReady(req.user.id, competitionId, 'student', studentIndex, undefined, classOwnerOf(context.user || req.user));
        return res.json({
            success: true,
            account: { competitionId, studentIndex, accountName, platformReady: 1, launchUrl: redirectUrl },
            redirectUrl
        });
    } catch (error) {
        if (reservationId) {
            await pool.query("DELETE FROM user_competition_student_accounts WHERE id = ? AND status = 'creating'", [reservationId]).catch(() => {});
        }
        console.error('[SSO] 新增学生失败：', error.message);
        const { status, body } = platformFailureReply(req, error, '新增学生账号失败');
        return res.status(status).json(body);
    }
});

router.delete('/student-accounts/:competitionId/:studentIndex', authMiddleware, async (req, res) => {
    if (normalizeRole(req.user.role) === ROLES.STUDENT) {
        return res.status(403).json({ error: '学生账号不能删除学生子账号' });
    }
    const competitionId = Number(req.params.competitionId);
    const studentIndex = Number(req.params.studentIndex);
    if (!Number.isInteger(competitionId) || competitionId < 1 || !Number.isInteger(studentIndex) || studentIndex < 2) {
        return res.status(400).json({ error: '学生账号参数无效' });
    }

    try {
        const [accounts] = await pool.query(
            `SELECT id, account_name AS accountName
             FROM user_competition_student_accounts
             WHERE user_id = ? AND competition_id = ? AND student_index = ? AND status = 'ready'`,
            [req.user.id, competitionId, studentIndex]
        );
        if (!accounts.length) return res.status(404).json({ error: '学生账号不存在或已删除' });

        const [cards] = await pool.query(
            `SELECT id, url, sso_method AS ssoMethod, sso_config_id AS ssoConfigId, class_type AS classType
             FROM competitions WHERE id = ?`,
            [competitionId]
        );
        if (!cards.length) return res.status(404).json({ error: '竞赛卡片不存在' });
        const card = cards[0];
        await assertCompetitionAccess(req.user, competitionId);
        if (!ACCOUNT_CAPABLE_METHODS.has(card.ssoMethod)) {
            return res.status(400).json({ error: '当前接入方式不支持删除学生账号' });
        }

        const context = { user: req.user, cardUrl: card.url, loginRole: 'student' };
        const { effectiveConfig } = await resolvePlatformConfig({
            configId: card.ssoConfigId,
            method: card.ssoMethod,
            classType: card.classType
        }, context);

        await deletePlatformStudent(
            effectiveConfig,
            context,
            accounts[0].accountName,
            officialDependencyOverrides()
        );
        await pool.query(
            `DELETE FROM user_platform_account_status
             WHERE user_id = ? AND competition_id = ? AND login_role = 'student' AND student_index = ?`,
            [req.user.id, competitionId, studentIndex]
        );
        await pool.query(
            `DELETE FROM user_competition_expert_student_bindings
             WHERE user_id = ? AND competition_id = ? AND student_index = ?`,
            [req.user.id, competitionId, studentIndex]
        );
        await pool.query(
            'DELETE FROM user_competition_student_accounts WHERE id = ? AND user_id = ?',
            [accounts[0].id, req.user.id]
        );
        return res.json({ success: true, accountName: accounts[0].accountName, studentIndex });
    } catch (error) {
        console.error('[SSO] 删除学生失败：', error.message);
        const { status, body } = platformFailureReply(req, error, '删除学生账号失败');
        return res.status(status).json(body);
    }
});

// 远端删除当前用户在指定卡片平台上的班级，并在本地标记虚影状态。
// JAVA 平台在下方按 method 分支改走账号管理 API 直删（open-API 删班在真实平台
// 不可靠：YX030505 的 markGroupDeleted 302、YT00123 的 checkClassName 硬编码
// uc_mode=5 导致班级不可见）；.NET/沙盘类 SOAP 平台走 IsGroupExisted + DelGroup。
router.post('/class/remove', authMiddleware, async (req, res) => {
    // 学生账号的认证信息里带有所属教师用户名（classTeacherUsername），
    // 身份映射会优先使用它，导致学生删除的是教师共享班级而非自己的
    // 独立资源；前端隐藏按钮不能替代服务器端权限控制。
    if (normalizeRole(req.user.role) === ROLES.STUDENT) {
        return res.status(403).json({ error: '学生无权删除远程班级' });
    }
    try {
        const competitionId = Number(req.body?.competitionId);
        if (!Number.isInteger(competitionId) || competitionId < 1) {
            return res.status(400).json({ error: '竞赛卡片无效' });
        }
        await assertCompetitionAccess(req.user, competitionId);
        const [cards] = await pool.query(
            `SELECT id, url, sso_method AS ssoMethod, sso_config_id AS ssoConfigId, class_type AS classType,
                    account_api_id AS accountApiId, account_db_name AS accountDbName,
                    account_table_name AS accountTableName, account_username_column AS accountUsernameColumn,
                    class_delete_mapping AS classDeleteMapping
             FROM competitions WHERE id = ?`,
            [competitionId]
        );
        if (!cards.length) return res.status(404).json({ error: '竞赛卡片不存在' });
        const card = cards[0];
        if (!CLASS_DELETE_METHODS.has(card.ssoMethod)) {
            return res.status(400).json({ error: '当前接入方式不支持远端删除班级' });
        }

        const context = { user: req.user, cardUrl: card.url, loginRole: 'teacher', studentIndex: null };
        const { effectiveConfig } = await resolvePlatformConfig({
            configId: card.ssoConfigId,
            method: card.ssoMethod,
            classType: card.classType
        }, context);
        const baseUrl = selectOfficialBaseUrl(effectiveConfig, context);
        const identity = mapMarchCenterToOfficialParameters(effectiveConfig, context, baseUrl);
        const [studentRows] = await pool.query(
            `SELECT account_name FROM user_competition_student_accounts
             WHERE user_id = ? AND competition_id = ? ORDER BY student_index`,
            [req.user.id, competitionId]
        );
        const studentAccountList = studentRows.length > 0
            ? studentRows.map(row => row.account_name)
            : (Array.isArray(identity.studentList) && identity.studentList.length > 0 ? identity.studentList : []);
        let outcome;
        if (card.ssoMethod === 'java') {
            // JAVA 平台改走账号管理 API 直删：open-API 删班在真实平台不可靠
            // （YX030505 markGroupDeleted 302、YT00123 checkClassName 按 uc_mode=5
            // 过滤导致班级不可见），直删数据库班级行绕过全部失效接口。
            const storedMapping = card.classDeleteMapping ? JSON.parse(card.classDeleteMapping) : null;
            const { reason, mapping, accountApiConfig } = await readJavaClassDeleteBinding(storedMapping);
            if (reason) return res.status(409).json({ error: reason });
            const teacherReason = teacherDeleteReason(card, mapping);
            if (teacherReason) return res.status(409).json({ error: teacherReason });
            if (classOwnerOf(req.user) !== req.user.username || await hasCompetitionPlatformIdentity(identity)) {
                return res.status(403).json({ error: '只能删除本人普通实训班级及教师账号' });
            }
            const result = await deleteManagedPlatformClass(accountApiConfig, {
                system: card.ssoMethod,
                platformUrl: card.url,
                databaseName: mapping.databaseName,
                className: identity.className,
                teacher: {
                    table: card.accountTableName, column: card.accountUsernameColumn,
                    username: identity.teacherUserName
                },
                mapping
            });
            outcome = { deleted: result.deleted, teacherDeleted: result.teacherDeleted };
        } else {
            outcome = await deletePlatformClass(effectiveConfig, context, {
                className: identity.className,
                teacherUserName: identity.teacherUserName,
                studentAccountList
            }, officialDependencyOverrides());
        }
        const scope = [req.user.id, competitionId];
        const owner = req.user.classTeacherUsername || req.user.username;
        const accounts = [competitionId, owner, owner];
        await pool.batch([
            [`INSERT INTO user_class_removals (user_id, competition_id, removed_at)
             VALUES (?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(user_id, competition_id) DO UPDATE SET removed_at = CURRENT_TIMESTAMP`, scope],
            [`DELETE FROM user_platform_account_status WHERE ${REMOTE_CLASS_ACCOUNTS}`, accounts],
            [`DELETE FROM user_competition_expert_student_bindings WHERE ${REMOTE_CLASS_ACCOUNTS}`, accounts],
            ...(card.ssoMethod === 'java' ? [[
                'DELETE FROM user_manual_teacher_credentials WHERE user_id = ? AND competition_id = ?',
                scope
            ]] : []),
            // Students who moved out of this class sync into their new class on their next entry.
            ...resyncClassAccounts(classOwnerOf(req.user), competitionId)
        ]);
        return res.json({
            success: true,
            deleted: outcome.deleted,
            ...(card.ssoMethod === 'java' ? { teacherDeleted: outcome.teacherDeleted } : {}),
            className: identity.className,
            ...(outcome.groupID ? { groupID: outcome.groupID } : {})
        });
    } catch (error) {
        console.error('[SSO] 删除班级失败：', error.message);
        const { status, body } = platformFailureReply(req, error, '删除班级失败');
        return res.status(status).json(body);
    }
});

// 恢复卡片：清除本地虚影标记；远端班级由下一次正常跳转自动重建。
router.post('/class/restore', authMiddleware, async (req, res) => {
    try {
        const competitionId = Number(req.body?.competitionId);
        if (!Number.isInteger(competitionId) || competitionId < 1) {
            return res.status(400).json({ error: '竞赛卡片无效' });
        }
        await assertCompetitionAccess(req.user, competitionId);
        const scope = [req.user.id, competitionId];
        const owner = req.user.classTeacherUsername || req.user.username;
        // Older removals may still have ready rows. Only invalidate them when restoring a removed class.
        await pool.batch([
            [`DELETE FROM user_platform_account_status WHERE ${REMOTE_CLASS_ACCOUNTS}
              AND EXISTS (SELECT 1 FROM user_class_removals WHERE user_id = ? AND competition_id = ?)`,
                [competitionId, owner, owner, ...scope]],
            ['DELETE FROM user_class_removals WHERE user_id = ? AND competition_id = ?', scope]
        ]);
        return res.json({ success: true });
    } catch (error) {
        console.error('[SSO] 恢复班级失败：', error.message);
        const { status, body } = platformFailureReply(req, error, '恢复班级失败');
        return res.status(status).json(body);
    }
});

// Keep the high-risk destructive flow isolated from ordinary launch/account
// routes while sharing the same platform configuration resolver.
attachSsoModuleInitRoutes(router, { resolvePlatformConfig, officialDependencyOverrides });

export default router;
