import { createHash } from 'node:crypto';
import pool from '../config/db.js';
import { assertCompetitionAccess, readAccessibleCompetitionIds } from '../utils/accessControl.js';
import { ACCOUNT_CAPABLE_METHODS } from '../utils/competitionMaintenance.js';
import { competitionName, platformNames, COMPETITION_STUDENT_SUFFIX, isNamedCompetitionStudentAccount } from '../utils/competitionStudentAccounts.js';
import { withD1Lock } from '../utils/d1Lock.js';
import { describePlatformFailure } from '../utils/officialCompat/failureCause.js';
import { validateOfficialDirectUrl, validateOfficialPaasV2Address } from '../utils/officialCompat/officialJumpConfig.js';
import { PAAS_V2_ANSWER_TYPE } from '../utils/officialCompat/paasV2/paasV2Adapter.js';
import { executePlatformCompetitionEntry, preparePlatformCompetition } from '../utils/platformJumpDispatcher.js';
import { createRequestDeadline } from '../utils/requestDeadline.js';
import { ROLES } from '../utils/roleAccess.js';
import { officialDependencyOverrides, resolvePlatformConfig } from '../utils/ssoPlatformConfig.js';
import {
    competitionSsoSelector, currentCardLaunchProfile, hasCardSsoBinding, readCompetitionSsoProfiles
} from './competitionSsoSelection.js';

const BOUND_METHOD = "CASE WHEN json_valid(config.config_data) THEN json_extract(config.config_data, '$.method') END";
const BOUND_CANARY = "CASE WHEN json_valid(config.config_data) THEN json_extract(config.config_data, '$.canaryOnly') END";
const LEGACY_METHOD = `CASE WHEN NULLIF(card.sso_method, '') IS NULL THEN (${BOUND_METHOD}) END`;
const LEGACY_CANARY = `CASE WHEN NULLIF(card.sso_method, '') IS NULL THEN (${BOUND_CANARY}) END`;
const CARD_FIELDS = `card.url, card.created_by AS card_created_by, card.sso_method, card.sso_config_id, card.class_type, card.paas_v2_plug_flag, card.paas_v2_software_unique,
    ${BOUND_CANARY} AS bound_canary_only,
    ${LEGACY_METHOD} AS fallback_sso_method, ${LEGACY_CANARY} AS fallback_canary_only`;
const CONFIG_JOIN = 'LEFT JOIN sso_configs config ON config.id = card.sso_config_id';
const EVENT_FIELDS = `event.id, event.competition_id, event.card_binding, event.title, event.class_name, event.duration_hours,
    event.created_by, event.created_at, event.opened_at, event.scheduled_start_at, event.expires_at, event.closed_at, event.preparation_failed_at,
    event.platform_names, event.platform_identity_at, event.student_account_scope, event.platform_sso_config_id, event.platform_sso_method,
    event_config.name AS platform_sso_name,
    CASE WHEN json_valid(event_config.config_data) THEN json_extract(event_config.config_data, '$.method') END AS saved_platform_sso_method,
    CASE WHEN json_valid(event_config.config_data) THEN json_extract(event_config.config_data, '$.canaryOnly') END AS platform_sso_canary_only,
    card.title AS card_title, ${CARD_FIELDS}`;
const EVENT_JOINS = `FROM competition_events event JOIN competitions card ON card.id = event.competition_id
    ${CONFIG_JOIN} LEFT JOIN sso_configs event_config ON event_config.id = event.platform_sso_config_id`;
const ACTIVE_EVENT = 'event.closed_at IS NULL AND event.opened_at <= ? AND event.expires_at > ?';
const VISIBLE_INVITATION = 'event.closed_at IS NULL AND event.opened_at IS NOT NULL AND event.expires_at > ?';
const STUDENT_ACCOUNT_CONFLICT = `SELECT 1 FROM competition_events existing
    JOIN competition_event_teachers reserved ON reserved.event_id = existing.id
    WHERE existing.student_account_scope = ? AND existing.closed_at IS NULL
      AND ((existing.opened_at IS NULL AND existing.scheduled_start_at IS NULL) OR existing.expires_at > ?)
      AND (reserved.platform_student_key IN (SELECT value FROM json_each(?)) OR reserved.teacher_id IN (SELECT value FROM json_each(?)))`;
const MANAGER_ROLES = "('admin', 'super_admin')";
const TEACHER_PAGE_SIZE = 30;
const PREPARE_TIMEOUT_MS = 90_000;
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLATFORM_IDENTITY = /^(?:ev[cts][0-9a-f]{22}|MCBS[0-9]{17}|(?:BJ|JS|XS)-.+-[a-f0-9]{12})$/i;
const platformClock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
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
    ['VerifyCompetitionStudentGroup', '确认学生账号班级'],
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

// What a failed preparation tells the manager: the step, whose side failed
// and the platform's own reason. `failure` is log-only (platformDetail).
function describePreparationFailure(row, error, startedAt) {
    const described = describePlatformFailure(error);
    const operation = error?.operationName || error?.details?.operationName || described?.operationName;
    const step = PREPARATION_STEPS.get(operation);
    const resultCode = Number.isSafeInteger(error?.details?.resultCode) ? error.details.resultCode : null;
    const failure = described?.cause === 'platform_unknown' ? null : described;
    console.warn('[competition-events] preparation failed', {
        eventId: row.id, competitionId: row.competition_id, method: isolatedMethod(row),
        operation: operation || null, resultCode, code: described?.code || error?.code || null,
        elapsedMs: Date.now() - startedAt, ...(described ? { failure: described } : { message: error?.message })
    });
    const reply = (message, status = 502) => ({ message, status, failure });
    if (operation === 'VerifyCompetitionStudentGroup') return reply('平台已有同名学生账号，无法确认它属于本场竞赛班级');
    const resultHint = resultCode === null ? '' : `（平台返回码 ${resultCode}）`;
    const reason = failure?.platformMessage ? `：${failure.platformMessage}。` : '，';
    if (failure && failure.cause !== 'platform_rejected') {
        return reply(`${step ? `「${step}」未完成：` : ''}${failure.message}`, Math.max(failure.status, 502));
    }
    if (!step) return reply(`平台未能完成竞赛班级或账号准备${resultHint}${reason}可从竞赛记录重试`);
    return reply(`竞赛平台未确认「${step}」成功${resultHint}${reason}可从竞赛记录重试`);
}

// A MCGo agent task card launches with its own bound paasV2 profile and task.
// It never provisions classes, so only a simulation race can select it.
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

function platformIdentityTime(now) {
    const parts = Object.fromEntries(platformClock.formatToParts(now).map(({ type, value }) => [type, Number(value)]));
    // Encode Beijing wall time as an integer so D1 can reserve each millisecond atomically.
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, now % 1000);
}

function isolatedIdentity(row) {
    if (row.platform_names) return JSON.parse(row.platform_names);
    if (row.platform_identity_at != null) {
        const name = `MCBS${new Date(row.platform_identity_at).toISOString().replace(/\D/g, '')}`;
        return { className: name, teacherUserName: name };
    }
    const suffix = row.id.replaceAll('-', '').slice(0, 22);
    return { className: `evc${suffix}`, teacherUserName: `evt${suffix}` };
}

function studentAccountKey(name) {
    return name.normalize('NFKC').trim().toLowerCase();
}

function isolatedStudentName(eventId, teacherId, savedName) {
    return savedName ?? `evs${fingerprint([eventId, teacherId]).slice(0, 22)}`;
}

function studentAccountLock(scope, key) {
    return `mc-event-student:${fingerprint([scope, key])}`;
}

function dateString(value) {
    return value == null ? null : new Date(value).toISOString();
}

function eventStatus(row, now) {
    if (row.closed_at != null) return 'closed';
    if (!row.class_name || !currentBinding(row)) return 'inactive';
    if (row.scheduled_start_at != null && row.expires_at <= now) return 'expired';
    if (row.opened_at == null) return row.preparation_failed_at == null ? 'preparing' : 'failed';
    if (row.opened_at > now) return 'scheduled';
    return row.expires_at <= now ? 'expired' : 'open';
}

function eventDto(row, now) {
    return {
        id: row.id,
        competitionId: row.competition_id,
        cardTitle: row.card_title,
        title: row.title,
        className: row.class_name,
        loginMode: row.class_name ? 'student_sso' : null,
        startedAt: dateString(row.opened_at ?? row.scheduled_start_at),
        scheduled: row.scheduled_start_at != null,
        createdAt: dateString(row.created_at),
        expiresAt: row.opened_at == null && row.scheduled_start_at == null ? null : dateString(row.expires_at),
        closedAt: dateString(row.closed_at),
        status: eventStatus(row, now)
    };
}

function teacherEventDto(row, now) {
    return { ...eventDto(row, now), seenAt: dateString(row.seen_at), enteredAt: dateString(row.entered_at) };
}

export function canManageCompetitionEvents(user) {
    return user?.role === ROLES.ADMIN || user?.role === ROLES.SUPER_ADMIN;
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

export async function readCompetitionEventCards(user, { simulation = false } = {}) {
    const [{ rows, profiles }, accessible] = await Promise.all([readCompetitionCardCatalog(), readAccessibleCompetitionIds(user)]);
    const select = competitionSsoSelector(user, profiles, rows);
    // An administrator can only open competitions on cards granted to them.
    const cards = rows.filter(row => !accessible || accessible.has(Number(row.id))).flatMap(row => {
        const ssoSelection = select(row);
        return ssoSelection
            ? [{ id: row.id, title: row.title, category: row.category, loginMode: 'student_sso', ssoSelection }]
            : [];
    });
    // Agents are simulation race modules only: an ordinary competition event never offers them.
    if (!simulation || user?.role !== ROLES.SUPER_ADMIN) return cards;
    return [...cards, ...(await readSimulationAgentCards()).map(agentCardDto)];
}

// An administrator only invites teachers from its own group (teachers it created).
function groupScope(user) {
    return user?.role === ROLES.ADMIN
        ? { sql: ' AND class_id IN (SELECT id FROM classes WHERE created_by = ?)', params: [user.id] }
        : { sql: '', params: [] };
}

export async function searchCompetitionEventTeachers(query, requestedPage, user) {
    const scope = groupScope(user);
    const filter = `role = 'teacher' AND is_disabled = 0 AND instr(lower(username), lower(?)) > 0${scope.sql}`;
    const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM users WHERE ${filter}`, [query, ...scope.params]);
    const totalPages = Math.max(1, Math.ceil(total / TEACHER_PAGE_SIZE));
    const page = Math.min(requestedPage, totalPages);
    const [teachers] = await pool.query(`
        SELECT id, username FROM users WHERE ${filter}
        ORDER BY username COLLATE NOCASE, id LIMIT ? OFFSET ?`,
        [query, ...scope.params, TEACHER_PAGE_SIZE, (page - 1) * TEACHER_PAGE_SIZE]);
    return { teachers, total, page, totalPages };
}

const HISTORY_PAGE_SIZE = 20;

async function managedRows(user, { eventId, className, from, until, cursor, status }, limit) {
    const where = [];
    const params = [];
    const add = (sql, ...values) => { where.push(sql); params.push(...values); };
    if (user.role !== ROLES.SUPER_ADMIN) add('event.created_by = ?', user.id);
    if (eventId) add('event.id = ?', eventId);
    if (className) add("instr(lower(COALESCE(event.class_name, '')), lower(?)) > 0", className);
    const starts = 'COALESCE(event.scheduled_start_at, event.opened_at, event.created_at)';
    if (from != null) add(`${starts} >= ?`, from);
    if (until != null) add(`${starts} < ?`, until);
    if (cursor) add('(event.created_at, event.id) < (?, ?)', cursor.createdAt, cursor.id);
    if (status === 'closed') add('event.closed_at IS NOT NULL');
    else if (status) add('event.closed_at IS NULL');
    const [rows] = await pool.query(`
        SELECT ${EVENT_FIELDS},
            (SELECT json_group_array(name) FROM (
                SELECT teacher.username AS name
                FROM competition_event_teachers recipient JOIN users teacher ON teacher.id = recipient.teacher_id
                WHERE recipient.event_id = event.id AND teacher.role = 'teacher' AND teacher.is_disabled = 0
                ORDER BY teacher.username COLLATE NOCASE, teacher.id
            )) AS teachers
        ${EVENT_JOINS}
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY event.created_at DESC, event.id DESC LIMIT ?`, [...params, limit]);
    return rows;
}

function managedDtos(user, rows, profiles, now) {
    return rows.map(row => {
        const event = eventDto(row, now);
        const teacherNames = JSON.parse(row.teachers);
        const identity = event.className ? isolatedIdentity(row) : null;
        return {
            ...event,
            teacherCount: teacherNames.length,
            teacherNames,
            platformClassName: identity?.className ?? null,
            teacherAccountName: identity?.teacherUserName ?? null,
            ssoConfiguration: hasCardSsoBinding(row)
                ? currentCardLaunchProfile(row, profiles)
                : row.platform_sso_name ? {
                    id: row.platform_sso_config_id, name: row.platform_sso_name, method: row.platform_sso_method
                } : null,
            canEnterTeacher: event.status === 'open' && row.created_by === user.id,
            canRetry: event.status === 'failed' || event.status === 'preparing'
        };
    });
}

async function readManagedCompetitionEvents(user, { eventId, now = Date.now() }) {
    const [rows, profiles] = await Promise.all([managedRows(user, { eventId }, 1), readCompetitionSsoProfiles()]);
    return managedDtos(user, rows, profiles, now);
}

// Validate live card fingerprints with the same function used for entry.
// Bound work per response when the requested status matches few records.
export async function readManagedCompetitionHistory(user, filters, now = Date.now()) {
    const matches = [];
    let cursor = filters.cursor;
    let hasMore = false;
    for (let window = 0; window < 4; window++) {
        const limit = filters.status ? 60 : HISTORY_PAGE_SIZE + 1;
        const rows = await managedRows(user, { ...filters, cursor }, limit);
        for (const row of rows) {
            if (!filters.status || eventStatus(row, now) === filters.status) {
                if (matches.length === HISTORY_PAGE_SIZE) { hasMore = true; break; }
                matches.push(row);
            }
            cursor = { createdAt: row.created_at, id: row.id };
        }
        if (hasMore || rows.length < limit) break;
        hasMore = window === 3;
    }
    const profiles = await readCompetitionSsoProfiles();
    return {
        events: managedDtos(user, matches, profiles, now),
        nextCursor: hasMore && cursor ? `${cursor.createdAt}.${cursor.id}` : null
    };
}

export async function readEventParticipants(user, id) {
    if (!await readManagedEventRow(user, id)) return null;
    const [rows] = await pool.query(`
        SELECT teacher.username, recipient.seen_at, recipient.entered_at
        FROM competition_event_teachers recipient JOIN users teacher ON teacher.id = recipient.teacher_id
        WHERE recipient.event_id = ? AND teacher.role = 'teacher' AND teacher.is_disabled = 0
        ORDER BY teacher.username COLLATE NOCASE, teacher.id`, [id]);
    return rows.map(row => ({
        username: row.username, seenAt: dateString(row.seen_at), enteredAt: dateString(row.entered_at),
        status: row.entered_at != null ? 'issued' : row.seen_at != null ? 'seen' : 'unread'
    }));
}

export async function readTeacherCompetitionEvents(user, now = Date.now()) {
    const [rows] = await pool.query(`
        SELECT ${EVENT_FIELDS}, recipient.seen_at, recipient.entered_at
        ${EVENT_JOINS}
        JOIN competition_event_teachers recipient ON recipient.event_id = event.id
        JOIN users teacher ON teacher.id = recipient.teacher_id AND teacher.role = 'teacher' AND teacher.is_disabled = 0
        WHERE recipient.teacher_id = ? AND ${VISIBLE_INVITATION}
        ORDER BY (recipient.seen_at IS NULL) DESC, ABS(event.opened_at - ?), event.id DESC`,
        [user.id, now, now]);
    return rows.map(row => teacherEventDto(row, now)).filter(event => ['open', 'scheduled'].includes(event.status));
}

async function readEntry(user, eventId, competitionId, { notice = false, now = Date.now() } = {}) {
    const [[row]] = await pool.query(`
        SELECT ${EVENT_FIELDS}, recipient.seen_at, recipient.entered_at, recipient.platform_student_name, recipient.platform_student_key,
            CASE WHEN actor.role = 'teacher' THEN 'student' ELSE 'teacher' END AS entry_role
        ${EVENT_JOINS}
        JOIN users actor ON actor.id = ? AND actor.role = ? AND actor.is_disabled = 0
        LEFT JOIN competition_event_teachers recipient ON recipient.event_id = event.id AND recipient.teacher_id = actor.id
        WHERE event.id = ? AND (? IS NULL OR event.competition_id = ?) AND ${notice ? VISIBLE_INVITATION : ACTIVE_EVENT}
          AND ((actor.role = 'teacher' AND recipient.teacher_id IS NOT NULL)
                OR (actor.role IN ${MANAGER_ROLES} AND event.created_by = actor.id))`,
        [user.id, user.role, eventId, competitionId, competitionId, ...(notice ? [now] : [now, now])]);
    return row && (eventStatus(row, now) === 'open' || (notice && eventStatus(row, now) === 'scheduled')) ? row : null;
}

async function markStudentEntry(user, eventId, now, entered) {
    const [result] = await pool.query(`
        UPDATE competition_event_teachers
        SET seen_at = COALESCE(seen_at, ?), entered_at = CASE WHEN ? THEN COALESCE(entered_at, ?) ELSE entered_at END
        WHERE event_id = ? AND teacher_id = ?
          AND EXISTS (SELECT 1 FROM competition_events event WHERE event.id = ? AND ${entered ? ACTIVE_EVENT : VISIBLE_INVITATION})
          AND EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'teacher' AND is_disabled = 0)`,
        [now, entered, now, eventId, user.id, eventId, ...(entered ? [now, now] : [now]), user.id]);
    return Boolean(result.affectedRows);
}

export async function markTeacherCompetitionEventSeen(user, eventId) {
    if (!await readEntry(user, eventId, null, { notice: true })) return null;
    if (!await markStudentEntry(user, eventId, Date.now(), false)) return null;
    const row = await readEntry(user, eventId, null, { notice: true });
    return row ? teacherEventDto(row, Date.now()) : null;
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
        throw competitionError(409, '竞赛卡片配置已更新，请重新开启竞赛');
    }
    if (method === 'paasV2') {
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

export async function launchCompetitionEvent(user, eventId, competitionId, { onStage, signal, soapReturnUrl } = {}) {
    if (!isCompetitionEventId(eventId) || !Number.isSafeInteger(competitionId) || competitionId < 1) {
        throw competitionError(400, '竞赛入口参数无效');
    }
    const event = await readEntry(user, eventId, competitionId);
    if (!event) throw competitionError(404, '竞赛入口不存在或已关闭');
    const open = async () => {
        const row = await readEntry(user, eventId, competitionId);
        if (!row) throw competitionError(409, '竞赛入口已关闭或过期');
        await assertCompetitionAccess(user, competitionId, { assignedStudentEntry: row.entry_role === 'student' });
        const context = {
            ...eventContext(row, row.entry_role, row.opened_at, row.expires_at, user),
            onStage,
            soapReturnUrl,
            accountWasReady: row.entry_role === 'teacher' || isolatedMethod(row) !== 'java'
        };
        const { effectiveConfig, dependencies } = await resolveEventPlatform(row, context);
        const redirectUrl = await executePlatformCompetitionEntry(effectiveConfig, context, {
            ...dependencies, official: { signal }
        });
        signal?.throwIfAborted();
        if (row.entry_role === 'student' && !await markStudentEntry(user, eventId, Date.now(), true)) {
            throw competitionError(409, '竞赛入口已关闭或过期');
        }
        if (!await readEntry(user, eventId, competitionId)) {
            throw competitionError(409, '竞赛入口已关闭或过期');
        }
        return { success: true, redirectUrl, postForm: null, adapter: effectiveConfig.method };
    };
    if (event.entry_role !== 'student' || isolatedMethod(event) !== 'java') return open();
    const lock = event.platform_student_key
        ? studentAccountLock(event.student_account_scope, event.platform_student_key)
        : `mc-event-student:${eventId}:${user.id}`;
    return withD1Lock(lock, open, { signal, waitMs: 10_000, leaseMs: 180_000 });
}

async function readManagedEventRow(user, eventId) {
    const [[row]] = await pool.query(`
        SELECT ${EVENT_FIELDS} ${EVENT_JOINS}
        JOIN users actor ON actor.id = ? AND actor.role = ? AND actor.is_disabled = 0
        WHERE event.id = ? AND actor.role IN ${MANAGER_ROLES}
          AND (actor.role = 'super_admin' OR event.created_by = actor.id)`, [user.id, user.role, eventId]);
    return row;
}

export async function prepareCompetitionEvent(user, eventId, requestSignal) {
    const deadline = createRequestDeadline(PREPARE_TIMEOUT_MS, requestSignal,
        competitionError(504, '平台准备超时，可从竞赛记录重试'));
    try {
        return await withD1Lock(`mc-event-prepare:${eventId}`, async () => {
            const row = await readManagedEventRow(user, eventId);
            if (!row) return null;
            if (row.opened_at != null || row.closed_at != null) {
                return (await readManagedCompetitionEvents(user, { eventId }))[0];
            }
            if (!row.class_name || !currentBinding(row)) {
                throw competitionError(409, '竞赛卡片配置已更新，请重新开启竞赛');
            }
            // A retry must not create platform classes on a card the administrator no longer holds.
            await assertCompetitionAccess(user, row.competition_id);
            const [recipients] = await pool.query(`
                SELECT teacher.id, recipient.platform_student_name, recipient.platform_student_key
                FROM competition_event_teachers recipient
                JOIN users teacher ON teacher.id = recipient.teacher_id AND teacher.role = 'teacher' AND teacher.is_disabled = 0
                WHERE recipient.event_id = ? ORDER BY teacher.id`, [eventId]);
            const now = Date.now();
            const startsAt = row.scheduled_start_at ?? now;
            const expiresAt = row.scheduled_start_at == null ? now + row.duration_hours * 3_600_000 : row.expires_at;
            if (expiresAt <= now) throw competitionError(409, '预约竞赛已截止，请重新安排场次');
            const context = {
                ...eventContext(row, 'teacher', startsAt, expiresAt),
                userId: row.created_by,
                studentList: recipients.map(recipient => isolatedStudentName(eventId, recipient.id, recipient.platform_student_name)),
                namedStudentAccounts: Boolean(row.student_account_scope)
            };
            try {
                if (!recipients.length) throw competitionError(409, '目前没有可用的受邀教师账号');
                const { effectiveConfig, dependencies } = await resolveEventPlatform(row, context);
                deadline.signal.throwIfAborted();
                const prepare = () => preparePlatformCompetition(effectiveConfig, context, {
                    ...dependencies, official: { signal: deadline.signal }
                });
                const firstStudentKey = recipients[0].platform_student_key;
                if (firstStudentKey && effectiveConfig.method === 'java') {
                    await withD1Lock(studentAccountLock(row.student_account_scope, firstStudentKey), async () => {
                        const latest = await readManagedEventRow(user, eventId);
                        if (!latest || latest.closed_at != null || !currentBinding(latest)) {
                            throw competitionError(409, '竞赛或卡片已更新，请重新查看竞赛记录');
                        }
                        await prepare();
                    }, { waitMs: 10_000, leaseMs: 120_000, signal: deadline.signal });
                } else {
                    await prepare();
                }
                deadline.signal.throwIfAborted();
                const latest = await readManagedEventRow(user, eventId);
                if (!latest || latest.closed_at != null || expiresAt <= Date.now() || !currentBinding(latest)) {
                    throw competitionError(409, '竞赛或卡片已更新，请重新查看竞赛记录');
                }
                const [updated] = await pool.query(`
                    UPDATE competition_events SET opened_at = ?, expires_at = ?, preparation_failed_at = NULL
                    WHERE id = ? AND closed_at IS NULL AND opened_at IS NULL AND card_binding = ?
                      AND EXISTS (
                        SELECT 1 FROM competition_event_teachers recipient
                        JOIN users teacher ON teacher.id = recipient.teacher_id AND teacher.role = 'teacher' AND teacher.is_disabled = 0
                        WHERE recipient.event_id = competition_events.id
                      )`, [startsAt, expiresAt, eventId, row.card_binding]);
                if (!updated.affectedRows) throw competitionError(409, '竞赛名单或状态已更新，请重新查看竞赛记录');
            } catch (error) {
                const outcome = describePreparationFailure(row, error, now);
                await pool.query(`UPDATE competition_events SET preparation_failed_at = ?
                    WHERE id = ? AND opened_at IS NULL AND closed_at IS NULL`, [Date.now(), eventId]);
                if (deadline.signal.aborted && deadline.signal.reason?.status === 504) throw deadline.signal.reason;
                if ([400, 403, 409].includes(error?.status)) throw error;
                if (error?.status === 504 && !outcome.failure) throw error;
                throw Object.assign(competitionError(outcome.status, outcome.message),
                    outcome.failure ? { platformFailure: outcome.failure } : {});
            }
            return (await readManagedCompetitionEvents(user, { eventId }))[0];
        }, { waitMs: 5_000, leaseMs: 120_000, signal: deadline.signal });
    } finally {
        deadline.dispose();
    }
}

async function readMatchingRequest(user, requestId, expectedFingerprint) {
    if (!requestId) return null;
    const [[previous]] = await pool.query('SELECT id, request_fingerprint FROM competition_events WHERE created_by = ? AND request_id = ?', [user.id, requestId]);
    if (previous && previous.request_fingerprint !== expectedFingerprint) {
        throw competitionError(409, '这次提交的竞赛配置已改变，请重新发起');
    }
    return previous?.id ?? null;
}

export async function createCompetitionEvent(user, input, requestSignal) {
    const teacherIds = JSON.stringify([...input.teacherIds].sort((a, b) => a - b));
    const requestFields = [input.competitionId, input.title, input.className, input.durationHours, teacherIds];
    if (input.ssoConfigId != null) requestFields.push(input.ssoConfigId);
    if (input.startsAt != null) requestFields.push(input.startsAt, input.endsAt);
    const requestFingerprint = fingerprint(requestFields);
    const previous = await readMatchingRequest(user, input.requestId, requestFingerprint);
    if (previous) return prepareCompetitionEvent(user, previous, requestSignal);
    if (input.startsAt != null && input.startsAt <= Date.now()) throw competitionError(400, '预约开始时间须晚于当前时间');
    await assertCompetitionAccess(user, input.competitionId);

    const [{ rows, profiles }, [teachers]] = await Promise.all([
        readCompetitionCardCatalog(),
        pool.query(`SELECT teacher.id, teacher.username FROM json_each(?) requested JOIN users teacher ON teacher.id = requested.value
                    WHERE teacher.role = 'teacher' AND teacher.is_disabled = 0
                      ${user.role === ROLES.ADMIN ? 'AND teacher.class_id IN (SELECT id FROM classes WHERE created_by = ?)' : ''}`,
            user.role === ROLES.ADMIN ? [teacherIds, user.id] : [teacherIds])
    ]);
    const card = rows.find(row => row.id === input.competitionId);
    if (!card) throw competitionError(404, '竞赛卡片不存在');
    if (teachers.length !== input.teacherIds.length) throw competitionError(400, '只能选择未被禁用、且在你管理范围内的教师账号');
    const selection = competitionSsoSelector(user, profiles, rows)(card);
    if (!selection) throw competitionError(400, '该卡片没有可用于建班的免密配置，请在系统设置中检查卡片绑定');
    const selectedProfile = selection.mode === 'auto'
        ? (input.ssoConfigId == null || selection.profile.id === input.ssoConfigId ? selection.profile : null)
        : selection.profiles.find(profile => profile.id === input.ssoConfigId);
    if (!selectedProfile) throw competitionError(400, '请选择该卡片可用的系统免密配置');

    const eventId = crypto.randomUUID();
    const title = input.title || card.title?.trim() || '竞赛';
    const names = platformNames(user.username, title, eventId);
    const roster = teachers.map(({ id, username }) => {
        const name = competitionName('XS', username, title, eventId);
        if (!isNamedCompetitionStudentAccount(name)) throw competitionError(400, `教师「${username}」的登录名无法用于生成竞赛学生账号`);
        return { id, username, name, key: studentAccountKey(name) };
    });
    const keys = new Set(roster.map(teacher => teacher.key));
    if (keys.size !== roster.length) throw competitionError(400, '所选教师生成了相同的竞赛学生账号');
    const provider = new URL(card.url);
    const scope = fingerprint([provider.host, provider.pathname]);
    const now = Date.now();
    const identityTime = platformIdentityTime(now);
    const conflictParams = [scope, now, JSON.stringify([...keys]), teacherIds];
    const rosterJson = JSON.stringify(roster);
    const [event] = await pool.batch([
        [
            `INSERT INTO competition_events (id, competition_id, card_binding, title, class_name, duration_hours,
                 platform_sso_config_id, platform_sso_method, platform_identity_at, student_account_scope,
                 created_by, request_id, request_fingerprint, created_at, expires_at, scheduled_start_at, platform_names)
             SELECT ?, card.id, ?, COALESCE(NULLIF(?, ''), NULLIF(substr(trim(card.title), 1, 120), ''), '竞赛'),
                 ?, ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM competition_events WHERE platform_identity_at = ?)
                     THEN (SELECT used.platform_identity_at + 1 FROM competition_events used
                           WHERE used.platform_identity_at >= ? AND NOT EXISTS (
                               SELECT 1 FROM competition_events next WHERE next.platform_identity_at = used.platform_identity_at + 1
                           ) ORDER BY used.platform_identity_at LIMIT 1)
                     ELSE ? END, ?, actor.id, ?, ?, ?, ?, ?, ?
             FROM competitions card ${CONFIG_JOIN} JOIN users actor ON actor.id = ?
             WHERE card.id = ? AND card.url = ? AND card.sso_method IS ? AND card.sso_config_id IS ? AND card.class_type IS ?
               AND (${LEGACY_METHOD}) IS ? AND (${LEGACY_CANARY}) IS ?
               AND actor.role = ? AND actor.role IN ${MANAGER_ROLES} AND actor.is_disabled = 0
               AND EXISTS (
                   SELECT 1 FROM sso_configs selected
                   WHERE selected.id = ? AND CASE WHEN json_valid(selected.config_data)
                       THEN json_extract(selected.config_data, '$.method') = ?
                           AND json_extract(selected.config_data, '$.canaryOnly') IS NOT 1 ELSE 0 END
               )
               AND (SELECT COUNT(*) FROM json_each(?) requested JOIN users teacher ON teacher.id = json_extract(requested.value, '$.id')
                    WHERE teacher.role = 'teacher' AND teacher.is_disabled = 0
                      AND teacher.username = json_extract(requested.value, '$.username')) = ?
               AND NOT EXISTS (${STUDENT_ACCOUNT_CONFLICT})
             ON CONFLICT(created_by, request_id) DO NOTHING`,
            [eventId, storedCardBinding(card), input.title, input.className, input.durationHours,
                selectedProfile.id, selectedProfile.method, identityTime, identityTime, identityTime, scope, input.requestId,
                requestFingerprint, now, input.endsAt ?? now + input.durationHours * 3_600_000, input.startsAt ?? null, JSON.stringify(names), user.id, input.competitionId,
                card.url, card.sso_method, card.sso_config_id, card.class_type, card.fallback_sso_method, card.fallback_canary_only,
                user.role, selectedProfile.id, selectedProfile.method, rosterJson, roster.length, ...conflictParams]
        ],
        [
            `INSERT INTO competition_event_teachers (event_id, teacher_id, platform_student_name, platform_student_key)
             SELECT event.id, json_extract(requested.value, '$.id'), json_extract(requested.value, '$.name'), json_extract(requested.value, '$.key')
             FROM competition_events event CROSS JOIN json_each(?) requested
             WHERE event.id = ?`,
            [rosterJson, eventId]
        ]
    ]);
    const savedEventId = event.affectedRows ? eventId : await readMatchingRequest(user, input.requestId, requestFingerprint);
    if (!savedEventId) {
        const [[{ reserved }]] = await pool.query(`SELECT EXISTS (${STUDENT_ACCOUNT_CONFLICT}) AS reserved`, conflictParams);
        if (reserved) throw competitionError(409, '所选教师的学生账号已用于同一平台的另一场竞赛，请先结束或取消那场竞赛');
    }
    return savedEventId ? prepareCompetitionEvent(user, savedEventId, requestSignal) : null;
}

export async function closeCompetitionEvent(user, eventId, now = Date.now()) {
    const [result] = await pool.query(`
        UPDATE competition_events SET closed_at = COALESCE(closed_at, ?),
            closed_by = CASE WHEN closed_at IS NULL THEN ? ELSE closed_by END
        WHERE id = ? AND (? OR created_by = ?)
          AND EXISTS (SELECT 1 FROM users WHERE id = ? AND role = ? AND role IN ${MANAGER_ROLES} AND is_disabled = 0)`,
        [now, user.id, eventId, user.role === ROLES.SUPER_ADMIN, user.id, user.id, user.role]);
    if (!result.affectedRows) return null;
    return (await readManagedCompetitionEvents(user, { eventId, now }))[0];
}

// Shared platform binding and isolated identities for multi-product simulations.
export { CARD_FIELDS, CONFIG_JOIN, currentBinding, describePreparationFailure, eventContext,
    isolatedStudentName, readCompetitionCardCatalog, readSimulationAgentCards, resolveEventPlatform, storedCardBinding };
