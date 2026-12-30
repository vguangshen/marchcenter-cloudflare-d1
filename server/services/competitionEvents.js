import { createHash } from 'node:crypto';
import pool from '../config/db.js';
import { ACCOUNT_CAPABLE_METHODS } from '../utils/competitionMaintenance.js';
import { COMPETITION_STUDENT_SUFFIX } from '../utils/competitionStudentAccounts.js';
import { readAccessibleCompetitionIds } from '../utils/accessControl.js';
import { describePlatformFailure } from '../utils/officialCompat/failureCause.js';
import { validateOfficialDirectUrl, validateOfficialPaasV2Address } from '../utils/officialCompat/officialJumpConfig.js';
import { PAAS_V2_ANSWER_TYPE } from '../utils/officialCompat/paasV2/paasV2Adapter.js';
import { officialDependencyOverrides, resolvePlatformConfig } from '../utils/ssoPlatformConfig.js';
import { competitionSsoSelector, hasCardSsoBinding, readCompetitionSsoProfiles } from './competitionSsoSelection.js';

const BOUND_METHOD = "CASE WHEN json_valid(config.config_data) THEN json_extract(config.config_data, '$.method') END";
const BOUND_CANARY = "CASE WHEN json_valid(config.config_data) THEN json_extract(config.config_data, '$.canaryOnly') END";
const LEGACY_METHOD = `CASE WHEN NULLIF(card.sso_method, '') IS NULL THEN (${BOUND_METHOD}) END`;
const LEGACY_CANARY = `CASE WHEN NULLIF(card.sso_method, '') IS NULL THEN (${BOUND_CANARY}) END`;
const CARD_FIELDS = `card.url, card.created_by AS card_created_by, card.sso_method, card.sso_config_id, card.class_type, card.paas_v2_plug_flag, card.paas_v2_software_unique,
    ${BOUND_CANARY} AS bound_canary_only,
    ${LEGACY_METHOD} AS fallback_sso_method, ${LEGACY_CANARY} AS fallback_canary_only`;
const CONFIG_JOIN = 'LEFT JOIN sso_configs config ON config.id = card.sso_config_id';
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLATFORM_IDENTITY = /^(?:ev[cts][0-9a-f]{22}|MCBS[0-9]{17}|(?:BJ|JS|XS)-.+-[a-f0-9]{12})$/i;
const PREPARATION_STEPS = new Map([
    ['IsGroupExisted', '检查班级'],
    ['AddTrainGroup', '创建班级'],
    ['AddAppraisalGroup', '创建班级'],
    ['AddMegagameGroup', '创建竞赛班级'],
    ['AddGroup', '创建班级'],
    ['IsTeacherExisted', '检查教师账号'],
    ['AddTeacher', '创建教师账号'],
    ['getLoginTeacherName', '创建教师账号'],
    ['IsStuExisted', '检查学生账号'],
    ['AddStudent', '创建学生账号'],
    ['getUserName', '准备班级和学生账号']
]);

export function isCompetitionEventId(value) {
    return typeof value === 'string' && EVENT_ID.test(value);
}

export async function hasCompetitionPlatformIdentity({ loginName, className, teacherUserName, studentList }) {
    const names = [loginName, className, teacherUserName, ...(Array.isArray(studentList) ? studentList : [])]
        .filter(name => typeof name === 'string');
    if (names.some(name => PLATFORM_IDENTITY.test(name.normalize('NFKC').trim()))) return true;
    const keys = names.map(studentAccountKey).filter(name => name.endsWith(COMPETITION_STUDENT_SUFFIX.toLowerCase()));
    if (!keys.length) return false;
    const [[{ reserved }]] = await pool.query(`SELECT EXISTS (
        SELECT 1 FROM competition_event_teachers WHERE platform_student_key IN (SELECT value FROM json_each(?))
    ) AS reserved`, [JSON.stringify(keys)]);
    return Boolean(reserved);
}

function competitionError(status, message) {
    return Object.assign(new Error(message), { status });
}

// What a failed preparation tells the organiser: the step, whose side failed
// and the platform's own reason. `failure` is log-only (platformDetail).
function describePreparationFailure(row, error, startedAt) {
    const described = describePlatformFailure(error);
    const operation = error?.operationName || error?.details?.operationName || described?.operationName;
    const step = PREPARATION_STEPS.get(operation);
    const resultCode = Number.isSafeInteger(error?.details?.resultCode) ? error.details.resultCode : null;
    const failure = described?.cause === 'platform_unknown' ? null : described;
    console.warn('[simulation] preparation failed', {
        moduleId: row.id, competitionId: row.competition_id, method: isolatedMethod(row),
        operation: operation || null, resultCode, code: described?.code || error?.code || null,
        elapsedMs: Date.now() - startedAt, ...(described ? { failure: described } : { message: error?.message })
    });
    const reply = (message, status = 502) => ({ message, status, failure });
    const resultHint = resultCode === null ? '' : `（平台返回码 ${resultCode}）`;
    const reason = failure?.platformMessage ? `：${failure.platformMessage}。` : '，';
    if (failure && failure.cause !== 'platform_rejected') {
        return reply(`${step ? `「${step}」未完成：` : ''}${failure.message}`, Math.max(failure.status, 502));
    }
    if (!step) return reply(`平台未能完成比赛班级或账号准备${resultHint}${reason}可从比赛记录重试`);
    return reply(`竞赛平台未确认「${step}」成功${resultHint}${reason}可从比赛记录重试`);
}

// A MCGo agent task card launches with its own bound paasV2 profile and task.
// It never provisions classes or accounts.
function isAgentCard(card) {
    return card.sso_method === 'paasV2' && Boolean(card.sso_config_id)
        && typeof card.paas_v2_plug_flag === 'string' && Boolean(card.paas_v2_plug_flag.trim());
}

function isolatedMethod(card) {
    const agent = isAgentCard(card);
    const method = agent ? 'paasV2' : hasCardSsoBinding(card)
        ? card.sso_method || card.fallback_sso_method
        : card.platform_sso_method;
    if ((!agent && !ACCOUNT_CAPABLE_METHODS.has(method)) || card.bound_canary_only === 1) return null;
    try { (agent ? validateOfficialPaasV2Address : validateOfficialDirectUrl)(card.url); }
    catch { return null; }
    return method;
}

function fingerprint(values) {
    return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function storedCardBinding(card) {
    const values = [card.url, card.sso_method, card.sso_config_id, card.class_type, card.fallback_sso_method, card.fallback_canary_only];
    // Only agent cards bind their task, so every other stored fingerprint stays unchanged.
    if (card.sso_method === 'paasV2') values.push(card.paas_v2_plug_flag, card.paas_v2_software_unique);
    return fingerprint(values);
}

function currentBinding(row) {
    if (!isolatedMethod(row) || row.card_binding !== storedCardBinding(row)) return false;
    // A bound card follows the card's live system configuration, exactly like
    // its ordinary entry. Only an unbound card depends on the pinned profile.
    if (hasCardSsoBinding(row)) return true;
    return row.platform_sso_method === row.saved_platform_sso_method && row.platform_sso_canary_only !== 1;
}

function isolatedIdentity(row) {
    if (row.platform_names) return JSON.parse(row.platform_names);
    const suffix = row.id.replaceAll('-', '').slice(0, 22);
    return { className: `evc${suffix}`, teacherUserName: `evt${suffix}` };
}

function studentAccountKey(name) {
    return name.normalize('NFKC').trim().toLowerCase();
}

function isolatedStudentName(eventId, teacherId, savedName) {
    return savedName ?? `evs${fingerprint([eventId, teacherId]).slice(0, 22)}`;
}

async function readCompetitionCardCatalog() {
    const [[rows], profiles] = await Promise.all([
        pool.query(`SELECT card.id, card.title, card.category, ${CARD_FIELDS}
            FROM competitions card ${CONFIG_JOIN} ORDER BY card.title COLLATE NOCASE, card.id`),
        readCompetitionSsoProfiles()
    ]);
    return { rows, profiles };
}

// Launchable agent task cards: a live paasV2 profile, a task and no card check in progress.
async function readSimulationAgentCards() {
    const [rows] = await pool.query(`SELECT card.id, card.title, card.category, config.name AS profile_name,
            COALESCE((SELECT name FROM paas_v2_platforms WHERE id = card.agent_display_platform_id),
                (SELECT title FROM agent_display_groups WHERE id = card.agent_group_id),
                (SELECT name FROM paas_v2_platforms WHERE software_unique = card.paas_v2_software_unique COLLATE NOCASE LIMIT 1)
            ) AS agent_group_title,
            COALESCE((SELECT sort_order FROM paas_v2_platforms WHERE id = card.agent_display_platform_id),
                CASE WHEN card.agent_group_id IS NOT NULL THEN 20000 END,
                (SELECT sort_order FROM paas_v2_platforms WHERE software_unique = card.paas_v2_software_unique COLLATE NOCASE LIMIT 1),
                10000) AS agent_group_sort, ${CARD_FIELDS}
        FROM competitions card ${CONFIG_JOIN}
        WHERE card.sso_method = 'paasV2' AND (${BOUND_METHOD}) = 'paasV2'
          AND COALESCE(card.sso_check_state, '') NOT IN ('new', 'testing')
        ORDER BY card.title COLLATE NOCASE, card.id`);
    return rows.filter(row => isolatedMethod(row) === 'paasV2');
}

function agentCardDto(row) {
    return {
        id: row.id, title: row.title, category: row.category, loginMode: 'student_sso', kind: 'agent',
        agentGroupTitle: row.agent_group_title || '智能体', agentGroupSort: Number(row.agent_group_sort ?? 10000),
        ssoSelection: { mode: 'auto', profile: { id: row.sso_config_id, name: row.profile_name, method: 'paasV2' } }
    };
}

/** Cards an organiser can use as race modules: an administrator only the ones granted to them. */
export async function readRaceCards(user) {
    const [{ rows, profiles }, agents, accessible] = await Promise.all([
        readCompetitionCardCatalog(), readSimulationAgentCards(), readAccessibleCompetitionIds(user)
    ]);
    const select = competitionSsoSelector(user, profiles, rows);
    const cards = rows.flatMap(row => {
        const ssoSelection = select(row);
        return ssoSelection
            ? [{ id: row.id, title: row.title, category: row.category, loginMode: 'student_sso', ssoSelection }]
            : [];
    });
    return [...cards, ...agents.map(agentCardDto)].filter(card => !accessible || accessible.has(card.id));
}

/**
 * Resolve the platform exactly as the card's ordinary free-login entry does
 * (系统设置 → 免密登录配置). The shared token cache is keyed only by platform
 * address, so it is used only when the credentials are those same card ones.
 */
async function resolveEventPlatform(row, context) {
    const method = isolatedMethod(row);
    const cardBound = hasCardSsoBinding(row);
    const { effectiveConfig } = cardBound
        ? await resolvePlatformConfig({ configId: row.sso_config_id, method: row.sso_method, classType: row.class_type }, context)
        : await resolvePlatformConfig({ configId: row.platform_sso_config_id, method, classType: row.class_type },
            context, { preferBoundConfig: true });
    if (effectiveConfig.method !== method) {
        throw competitionError(409, '竞赛卡片配置已更新，请重新编排比赛');
    }
    if (method === 'paasV2') {
        // PT001 updates the player's example permission on every token issue, including score sync.
        effectiveConfig.mode = 2;
        // The card's own task, exactly like its ordinary agent entry (routes/sso.js).
        effectiveConfig.plugFlag = row.paas_v2_plug_flag;
        effectiveConfig.answerType = PAAS_V2_ANSWER_TYPE;
        if (row.paas_v2_software_unique) effectiveConfig.softwareUnique = row.paas_v2_software_unique;
        if (context.returnUrl) effectiveConfig.returnUrl = context.returnUrl;
    }
    return { effectiveConfig, dependencies: cardBound ? officialDependencyOverrides() : {} };
}

function eventContext(row, role, startTime, endTime, user) {
    const identity = isolatedIdentity(row);
    return {
        cardUrl: row.url,
        loginRole: role,
        loginName: role === 'teacher' ? identity.teacherUserName : isolatedStudentName(row.id, user.id, row.platform_student_name),
        className: identity.className,
        teacherUserName: identity.teacherUserName,
        startTime,
        endTime,
        startExam: false,
        // Java entry with flag 1 wipes the student's answers and exam log; 2 keeps them,
        // so a contestant can leave and come back. Contest accounts start out empty anyway.
        flag: '2',
        studentList: [],
        ...(user ? { user, userName: user.username } : {})
    };
}

// Shared platform binding and isolated identities for multi-product simulations.
export { CARD_FIELDS, CONFIG_JOIN, currentBinding, describePreparationFailure, eventContext,
    isolatedStudentName, readCompetitionCardCatalog, readSimulationAgentCards, resolveEventPlatform, storedCardBinding };
