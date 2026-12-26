import { createHash } from 'node:crypto';
import { competitionName, legacyCompetitionName, PINYIN_NAMING, platformNames } from '../utils/competitionStudentAccounts.js';
import pool from '../config/db.js';
import { cleanLook } from '../../src/constants/simulationLook.js';
import { assertCompetitionAccess, readAccessibleCompetitionIds } from '../utils/accessControl.js';
import { createRequestDeadline } from '../utils/requestDeadline.js';
import { withD1Lock } from '../utils/d1Lock.js';
import { extendOfficialStudents } from '../utils/officialCompat/officialExamTime.js';
import { readProductScores } from '../utils/officialCompat/simulationScoreAdapter.js';
import { executePlatformCompetitionEntry, officialDependencies, preflightPlatformJump, preparePlatformCompetition } from '../utils/platformJumpDispatcher.js';
import { raceInviteScope } from '../utils/classAccess.js';
import { canOrganiseRaces, isSuperAdmin } from '../utils/roleAccess.js';
import { competitionSsoSelector } from './competitionSsoSelection.js';
import {
    CARD_FIELDS, CONFIG_JOIN, currentBinding, describePreparationFailure, eventContext, isolatedStudentName,
    isCompetitionEventId, readCompetitionCardCatalog, readSimulationAgentCards, resolveEventPlatform, storedCardBinding
} from './competitionEvents.js';

function check(condition, message, status = 400) {
    if (!condition) throw Object.assign(new Error(message), { status });
}

function organiser(user) {
    check(canOrganiseRaces(user), '仅管理员可管理模拟比赛', 403);
}

export async function findPlayers(user, query) {
    organiser(user);
    check(typeof query === 'string' && query.length <= 100, '搜索内容过长');
    const scope = raceInviteScope(user);
    const [players] = await pool.query(`SELECT u.id, u.username, u.role FROM users u
        WHERE u.id <> ? AND u.is_disabled = 0 AND ${scope.sql} AND instr(lower(u.username), lower(?)) > 0
        ORDER BY u.username COLLATE NOCASE, u.id LIMIT 50`, [user.id, ...scope.params, query.trim()]);
    return { players };
}

// Bulk invitation: exact usernames pasted by the organiser, with the same filters as the search.
export async function lookupPlayers(user, input) {
    organiser(user);
    const names = input?.usernames;
    check(Array.isArray(names) && names.length && names.length <= 100
        && names.every(n => typeof n === 'string' && n.trim() && n.length <= 100), '请粘贴 1 至 100 个用户名');
    const wanted = [...new Map(names.map(n => [n.trim().toLowerCase(), n.trim()])).values()];
    const scope = raceInviteScope(user);
    const [players] = await pool.query(`SELECT u.id, u.username, u.role FROM users u
        WHERE u.id <> ? AND u.is_disabled = 0 AND ${scope.sql} AND lower(u.username) IN (SELECT lower(value) FROM json_each(?))
        ORDER BY u.username COLLATE NOCASE, u.id`, [user.id, ...scope.params, JSON.stringify(wanted)]);
    const found = new Set(players.map(p => p.username.toLowerCase()));
    return { players, missing: wanted.filter(n => !found.has(n.toLowerCase())) };
}

// Checks an arrangement from the editor and resolves its accounts, cards and platform profiles.
async function arrange(user, id, input) {
    const { title, modules, players } = input ?? {};
    check(typeof title === 'string' && title.trim() && title.length <= 80, '请填写比赛名称');
    check(Array.isArray(modules) && modules.length >= 2 && modules.length <= 12, '请选择 2 至 12 个不同产品');
    check(Array.isArray(players) && players.length && players.length <= 100 && new Set(players).size === players.length
        && players.every(n => Number.isSafeInteger(n) && n > 0 && n !== user.id), '请选择 1 至 100 名其他用户');
    const roster = JSON.stringify(players);
    const scope = raceInviteScope(user);
    const [participants] = await pool.query(`SELECT u.id, u.username FROM users u WHERE u.is_disabled = 0 AND ${scope.sql}
        AND u.id IN (SELECT value FROM json_each(?))`, [...scope.params, roster]);
    check(participants.length === players.length, '部分账号已停用、不存在或不在可邀请范围，请重新选择');
    const keys = participants.map(p => competitionName('XS', p.username, title, id).toLowerCase());
    check(new Set(keys).size === keys.length, '部分选手的产品账号名称重复，请调整用户名');
    const [{ rows, profiles }, agents, accessible] = await Promise.all([
        readCompetitionCardCatalog(), readSimulationAgentCards(), readAccessibleCompetitionIds(user)
    ]);
    const select = competitionSsoSelector(user, profiles, rows);
    const now = Date.now();
    const seen = new Set();
    const resolved = [];
    for (const item of modules) {
        const agent = agents.find(row => row.id === item?.competitionId);
        const card = agent ?? rows.find(row => row.id === item?.competitionId);
        // A card that was never granted reads like one that does not exist.
        check(card && (!accessible || accessible.has(card.id)) && !seen.has(card.id), '产品不存在或已重复选择');
        seen.add(card.id);
        // An administrator arranges only cards they may use themselves right now.
        try { await assertCompetitionAccess(user, card.id); }
        catch (error) { check(false, `「${card.title}」不可用：${error.message}`, error.status); }
        // An agent task always launches with the paasV2 profile bound to its own card.
        const selection = agent ? { mode: 'auto', profile: { id: agent.sso_config_id, method: 'paasV2' } } : select(card);
        const profile = selection?.mode === 'auto' ? selection.profile : selection?.profiles.find(x => x.id === item.ssoConfigId);
        check(profile, '请确认每个产品的免密配置');
        const { startsAt, endsAt, title: name, instructions = '', notes = '' } = item;
        check(Number.isSafeInteger(startsAt) && Number.isSafeInteger(endsAt) && (startsAt > now || item.startNow === true)
            && endsAt > Math.max(now, startsAt)
            && endsAt - startsAt <= 7 * 86400000 && endsAt < 8640000000000000, '请确认立即开放或选择未来时段，结束时间须晚于当前时间，单个模块最长 7 天');
        check(typeof name === 'string' && name.trim() && name.length <= 80 && typeof instructions === 'string'
            && instructions.length <= 3000 && typeof notes === 'string' && notes.length <= 3000,
            '请填写模块名称，竞赛要求和注意事项各限 3000 字');
        const { scoreKind = 'train', fullScore = 100, points = 100 } = item;
        check(['train', 'theory'].includes(scoreKind)
            && !(['crossBorderCommerce', 'paasV2'].includes(profile.method) && scoreKind === 'theory'),
            '该产品不支持所选成绩类型');
        check(Number.isInteger(fullScore) && fullScore >= 1 && fullScore <= 100000 && Number.isInteger(points)
            && points >= 1 && points <= 10000, '请填写有效的产品满分和模块分值');
        const look = cleanLook(item.look);
        check(look !== undefined, '模块图标或样式无效，请重新选择');
        resolved.push({ agent: !!agent, competitionId: card.id, title: name.trim(), instructions: instructions.trim(), notes: notes.trim(),
            startsAt, opensAt: Math.max(now, startsAt), endsAt, profile, binding: storedCardBinding(card), scoreKind, fullScore, points,
            look: look && JSON.stringify(look) });
    }
    return { title: title.trim(), participants, modules: resolved, now };
}

function insertInvites(id, participants) {
    return [`INSERT INTO simulation_invites (race_id, user_id, platform_username)
        SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.username') FROM json_each(?)`, [id, JSON.stringify(participants)]];
}

function insertModule(user, id, raceTitle, position, item) {
    const moduleId = crypto.randomUUID();
    return [`INSERT INTO simulation_modules (id, race_id, position, competition_id, title, instructions, notes,
        starts_at, ends_at, platform_sso_config_id, platform_sso_method, card_binding, score_kind, full_score, points, platform_names, look)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [moduleId, id, position, item.competitionId, item.title,
        item.instructions, item.notes, item.opensAt, item.endsAt, item.profile.id, item.profile.method, item.binding,
        item.scoreKind, item.fullScore, item.points,
        JSON.stringify(item.agent ? agentRaceNames(moduleId) : platformNames(user.username, raceTitle, moduleId)), item.look]];
}

export async function createRace(user, input) {
    organiser(user);
    const id = input?.id;
    check(isCompetitionEventId(id), '比赛编号不正确');
    const [[existing]] = await pool.query('SELECT creator_id FROM simulation_races WHERE id = ?', [id]);
    if (existing) {
        check(existing.creator_id === user.id, '比赛编号冲突', 409);
        return { id };
    }
    const race = await arrange(user, id, input);
    await pool.batch([
        ['INSERT INTO simulation_races (id, title, creator_id, created_at) VALUES (?, ?, ?, ?)', [id, race.title, user.id, race.now]],
        insertInvites(id, race.participants),
        ...race.modules.map((item, index) => insertModule(user, id, race.title, index, item))
    ]);
    return { id };
}

// Only a race whose invitations have not gone out may change.
async function openDraft(user, id) {
    organiser(user);
    const [[race]] = await pool.query('SELECT id, title, published_at, closed_at FROM simulation_races WHERE id = ? AND creator_id = ?', [id, user.id]);
    check(race, '比赛不存在', 404);
    check(!race.published_at && !race.closed_at, '比赛已发出邀请或已关闭，不能再编辑', 409);
    return race;
}

/** The arrangement of an unpublished race, for the editor. */
export async function readDraft(user, id) {
    const { title } = await openDraft(user, id);
    const scope = raceInviteScope(user);
    const [[modules], [invited]] = await Promise.all([
        pool.query(`SELECT competition_id AS competitionId, title, instructions, notes, starts_at AS startsAt, ends_at AS endsAt,
            platform_sso_config_id AS ssoConfigId, score_kind AS scoreKind, full_score AS fullScore, points, look
            FROM simulation_modules WHERE race_id = ? ORDER BY position`, [id]),
        pool.query(`SELECT u.id, u.username, u.role, u.is_disabled OR NOT COALESCE(${scope.sql}, 0) AS disabled FROM simulation_invites i JOIN users u ON u.id = i.user_id
            WHERE i.race_id = ? ORDER BY u.username COLLATE NOCASE, u.id`, [...scope.params, id])
    ]);
    const players = invited.filter(player => !player.disabled).map(({ id: userId, username, role }) => ({ id: userId, username, role }));
    return { id, title, players, disabledPlayers: invited.filter(player => player.disabled).map(player => player.username),
        modules: modules.map(({ look, ...module }) => ({ ...module, look: look ? JSON.parse(look) : null })) };
}

const minute = time => Math.floor(time / 60000);

/**
 * Saves the edited arrangement of an unpublished race. A prepared module stays prepared while
 * its platform class would be the same; every other module is replaced and prepared anew.
 */
export async function updateRace(user, id, input) {
    const saved = await openDraft(user, id);
    const race = await arrange(user, id, input);
    const [[invites], [prepared]] = await Promise.all([
        pool.query('SELECT user_id, platform_username FROM simulation_invites WHERE race_id = ?', [id]),
        pool.query('SELECT * FROM simulation_modules WHERE race_id = ? AND ready_at IS NOT NULL', [id])
    ]);
    const names = new Map(invites.map(invite => [invite.user_id, invite.platform_username]));
    // Class and account names carry the race title and the usernames.
    const sameAccounts = saved.title === race.title && names.size === race.participants.length
        && race.participants.every(player => names.get(player.id) === player.username);
    // The editor shows whole minutes, a module opened at once started between two of them.
    const kept = race.modules.map(item => sameAccounts && prepared.find(row => row.competition_id === item.competitionId
        && row.card_binding === item.binding && row.platform_sso_config_id === item.profile.id && row.platform_sso_method === item.profile.method
        && minute(row.starts_at) === minute(item.startsAt) && row.ends_at === item.endsAt));
    const keptIds = kept.filter(Boolean).map(row => row.id);
    const keptJson = JSON.stringify(keptIds);
    try {
        await pool.batch([
            // Repeats the primary key, and so cancels the whole batch, when the race was published
            // or closed meanwhile or a kept module is gone.
            [`INSERT INTO simulation_races (id, title, created_at) SELECT id, title, created_at FROM simulation_races
                WHERE id = ? AND (published_at IS NOT NULL OR closed_at IS NOT NULL OR (SELECT COUNT(*) FROM simulation_modules
                    WHERE race_id = ? AND ready_at IS NOT NULL AND id IN (SELECT value FROM json_each(?))) <> ?)`, [id, id, keptJson, keptIds.length]],
            ['UPDATE simulation_races SET title = ? WHERE id = ?', [race.title, id]],
            ['DELETE FROM simulation_invites WHERE race_id = ?', [id]],
            insertInvites(id, race.participants),
            ['DELETE FROM simulation_modules WHERE race_id = ? AND id NOT IN (SELECT value FROM json_each(?))', [id, keptJson]],
            // Positions are unique within a race: free them before they are given anew.
            ['UPDATE simulation_modules SET position = -1 - position WHERE race_id = ?', [id]],
            ...race.modules.map((item, index) => kept[index]
                ? [`UPDATE simulation_modules SET position = ?, title = ?, instructions = ?, notes = ?, score_kind = ?, full_score = ?,
                    points = ?, look = ? WHERE id = ?`, [index, item.title, item.instructions, item.notes, item.scoreKind, item.fullScore,
                    item.points, item.look, kept[index].id]]
                : insertModule(user, id, race.title, index, item)),
            // Removing the only failed module leaves nothing to prepare.
            publishPrepared(id)
        ]);
    } catch (error) {
        check(!/unique constraint failed: simulation_races\.id/i.test(error.message), '比赛状态已变化，请刷新比赛记录后重试', 409);
        throw error;
    }
    return { id };
}

function publishPrepared(id) {
    return [`UPDATE simulation_races SET published_at = ? WHERE id = ? AND closed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM simulation_modules WHERE race_id = ? AND ready_at IS NULL)`, [Date.now(), id, id]];
}

// `arena` names the race whose homepage is open: only that one carries its card looks,
// since an uploaded icon is an image inside the row. Opening it is also what joins the
// race: an invited player needs no separate acceptance and may wait there for the start.
export async function listRaces(user, manage, arena = '') {
    if (manage) organiser(user);
    else if (arena) await joinRace(user, arena);
    const now = Date.now();
    const [rows] = await pool.query(`SELECT r.id AS raceId, r.title AS raceTitle, r.published_at AS publishedAt,
        r.closed_at AS closedAt, r.scores_hidden AS scoresHidden, invite.accepted_at AS acceptedAt, m.id, m.title, m.competition_id AS competitionId,
        card.title AS product, m.platform_sso_method = 'paasV2' AS agent, m.score_kind AS scoreKind, m.full_score AS fullScore, m.points, m.starts_at AS startsAt, m.ends_at AS endsAt, m.ready_at AS readyAt,
        CASE WHEN ? OR (invite.accepted_at IS NOT NULL AND m.starts_at <= ?) THEN m.instructions ELSE '' END AS instructions,
        ${manage ? `CASE WHEN m.platform_sso_method IS NOT 'paasV2' THEN json_extract(m.platform_names, '$.className') END AS platformClassName,
            CASE WHEN m.platform_sso_method IS NOT 'paasV2' THEN json_extract(m.platform_names, '$.teacherUserName') END AS teacherAccountName,` : ''}
        entry.entered_at AS enteredAt, CASE WHEN r.id = ? THEN m.look END AS look, CASE WHEN r.id = ? THEN m.notes ELSE '' END AS notes
        FROM simulation_races r JOIN simulation_modules m ON m.race_id = r.id
        LEFT JOIN competitions card ON card.id = m.competition_id
        LEFT JOIN simulation_invites invite ON invite.race_id = r.id AND invite.user_id = ?
        LEFT JOIN simulation_entries entry ON entry.module_id = m.id AND entry.user_id = ?
        WHERE ${manage ? 'r.creator_id = ?' : `invite.user_id = ? AND r.published_at IS NOT NULL AND r.closed_at IS NULL
            AND EXISTS (SELECT 1 FROM simulation_modules live WHERE live.race_id = r.id AND live.ends_at > ?)`}
        ORDER BY r.created_at DESC, m.position`, [manage, now, manage ? '' : arena, manage ? '' : arena, user.id, user.id, user.id, ...(manage ? [] : [now])]);
    const races = new Map();
    for (const { raceId, raceTitle, publishedAt, closedAt, scoresHidden, acceptedAt, look, ...module } of rows) {
        if (!races.has(raceId)) races.set(raceId, { id: raceId, title: raceTitle, publishedAt, closedAt, scoresHidden: !!scoresHidden, acceptedAt, modules: [] });
        races.get(raceId).modules.push(look ? { ...module, look: JSON.parse(look) } : module);
    }
    if (manage) {
        const [players] = await pool.query(`SELECT i.race_id, u.id, u.username, i.accepted_at AS acceptedAt, count(e.module_id) AS entered
            FROM simulation_invites i JOIN simulation_races r ON r.id = i.race_id JOIN users u ON u.id = i.user_id
            LEFT JOIN simulation_modules m ON m.race_id = r.id LEFT JOIN simulation_entries e ON e.module_id = m.id AND e.user_id = i.user_id
            WHERE r.creator_id = ? GROUP BY i.race_id, i.user_id ORDER BY u.username`, [user.id]);
        for (const race of races.values()) race.players = [];
        for (const { race_id, ...player } of players) races.get(race_id)?.players.push(player);
    }
    return { races: [...races.values()], serverNow: now };
}

async function joinRace(user, id) {
    const now = Date.now();
    const [result] = await pool.query(`UPDATE simulation_invites SET accepted_at = COALESCE(accepted_at, ?)
        WHERE user_id = ? AND race_id = ? AND EXISTS (SELECT 1 FROM simulation_races r JOIN simulation_modules m
        ON m.race_id = r.id WHERE r.id = ? AND r.published_at IS NOT NULL AND r.closed_at IS NULL AND m.ends_at > ?)`,
    [now, user.id, id, id, now]);
    return result.affectedRows > 0;
}

// Only homepages opened before races could be entered directly still call this.
export async function acceptRace(user, id) {
    check(await joinRace(user, id), '邀请不存在或比赛已结束', 404);
    return { success: true };
}

export async function closeRace(user, id) {
    organiser(user);
    const [result] = await pool.query('UPDATE simulation_races SET closed_at = ? WHERE creator_id = ? AND id = ? AND closed_at IS NULL',
        [Date.now(), user.id, id]);
    check(result.affectedRows, '比赛已关闭或不存在', 404);
    return { success: true };
}

export async function setScoresHidden(user, id, hidden) {
    organiser(user);
    check(typeof hidden === 'boolean', '成绩可见设置不正确');
    const [result] = await pool.query('UPDATE simulation_races SET scores_hidden = ? WHERE creator_id = ? AND id = ?',
        [Number(hidden), user.id, id]);
    check(result.affectedRows, '比赛不存在', 404);
    return { success: true };
}

// The agent platform (大渔) keeps short ASCII account names, like the mcs<user>1 accounts of an
// ordinary agent entry: a race name with its Chinese title opens a blank page there. Derived
// from the module and player IDs, so a launch and a score check always name the same account.
const agentHash = (...parts) => createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 10);
export function agentRaceNames(moduleId) {
    const hash = agentHash('race-module', moduleId);
    return { className: 'mcrc' + hash, teacherUserName: 'mcrt' + hash };
}
export function agentRaceStudent(moduleId, userId) {
    return 'mcr' + agentHash('race-player', moduleId, userId);
}

export function simulationStudent(row, userId, username) {
    if (row.platform_sso_method === 'paasV2') return agentRaceStudent(row.id, userId);
    if (!row.platform_names) return isolatedStudentName(row.id, userId);
    check(username, '选手的比赛账号信息缺失', 409);
    // Races from before pinyin naming keep the Chinese names their platform accounts were created with.
    const naming = JSON.parse(row.platform_names).naming === PINYIN_NAMING ? competitionName : legacyCompetitionName;
    return naming('XS', username, row.race_title, row.id);
}

export async function moduleRow(id, { includeClosed = false } = {}) {
    const [[row]] = await pool.query(`SELECT m.*, r.title AS race_title, r.creator_id, r.published_at, r.closed_at, ${CARD_FIELDS},
        CASE WHEN json_valid(selected.config_data) THEN json_extract(selected.config_data, '$.method') END AS saved_platform_sso_method,
        CASE WHEN json_valid(selected.config_data) THEN json_extract(selected.config_data, '$.canaryOnly') END AS platform_sso_canary_only
        FROM simulation_modules m JOIN simulation_races r ON r.id = m.race_id
        JOIN competitions card ON card.id = m.competition_id ${CONFIG_JOIN}
        LEFT JOIN sso_configs selected ON selected.id = m.platform_sso_config_id
        WHERE m.id = ? AND (? OR r.closed_at IS NULL)`, [id, includeClosed]);
    check(row && currentBinding(row), '比赛已关闭或产品配置已变更', 409);
    // Races created before agent names were short still carry their Chinese names.
    if (row.platform_sso_method === 'paasV2') row.platform_names = JSON.stringify(agentRaceNames(row.id));
    return row;
}

// Prepare independently so a failed provider never forces another module to be rebuilt.
export async function prepareModule(user, id, signal) {
    organiser(user);
    check(isCompetitionEventId(id), '模块编号不正确');
    return withD1Lock('simulation:' + id, async () => {
        const row = await moduleRow(id);
        check(row.creator_id === user.id, '仅发起人可准备模块', 403);
        if (row.ready_at) return { success: true };
        // A retry must not create platform classes on a card the administrator no longer holds.
        await assertCompetitionAccess(user, row.competition_id);
        const started = Date.now();
        check(started < row.ends_at, '模块已结束，请重新安排比赛', 409);
        const scope = raceInviteScope(user);
        const [players] = await pool.query(`SELECT u.id, i.platform_username, ${scope.sql} AS invitable FROM simulation_invites i
            JOIN users u ON u.id = i.user_id WHERE i.race_id = ? ORDER BY u.id`, [...scope.params, row.race_id]);
        check(players.length, '没有可用的参赛账号', 409);
        check(players.every(player => player.invitable), '部分选手已不在可邀请范围，请编辑比赛并重新选择选手', 409);
        const context = { ...eventContext(row, 'teacher', row.starts_at, row.ends_at), userId: user.id,
            studentList: players.map(player => simulationStudent(row, player.id, player.platform_username)) };
        const { effectiveConfig, dependencies } = await resolveEventPlatform(row, context);
        if (row.platform_sso_method === 'paasV2') {
            // An agent task has no class or accounts to create: only check its configuration, without a platform call.
            try { await preflightPlatformJump(effectiveConfig, context, dependencies); }
            catch (error) { throw Object.assign(new Error('智能体免密配置不完整：' + error.message), { status: 409 }); }
        } else {
            const deadline = createRequestDeadline(90000, signal);
            try {
                await preparePlatformCompetition(effectiveConfig, context, { ...dependencies, official: { signal: deadline.signal } });
                deadline.signal.throwIfAborted();
            } catch (error) {
                if (deadline.signal.aborted) throw Object.assign(new Error('准备模块超时或已取消，请重试'), { status: 504 });
                const { message, status, failure } = describePreparationFailure(row, error, started);
                throw Object.assign(new Error(message), { status, ...(failure ? { platformFailure: failure } : {}) });
            } finally {
                deadline.dispose();
            }
        }
        await moduleRow(id);
        await pool.batch([
            ['UPDATE simulation_modules SET ready_at = ? WHERE id = ?', [Date.now(), id]],
            publishPrepared(row.race_id)
        ]);
        return { success: true };
    }, { signal, leaseMs: 120000, waitMs: 3000 });
}

const EXTEND_PART = 20;

// Extending a Java player takes back every task they handed in, and the product then reports 0.
// Their score is stored first; whoever cannot be read is left alone. One reason or null per player.
async function keepScores(row, players, names, config, context, dependencies) {
    const scores = await readProductScores(config, context, dependencies, { names, kind: row.score_kind, fullScore: row.full_score });
    const found = players.flatMap((player, i) => scores[i].milli > 0 ? [{ id: player.id, milli: scores[i].milli }] : []);
    if (found.length) await pool.query(`UPDATE simulation_entries AS entry
        SET score_milli = max(COALESCE(score_milli, 0), json_extract(s.value, '$.milli'))
        FROM json_each(?) AS s WHERE entry.module_id = ? AND entry.user_id = json_extract(s.value, '$.id')`, [JSON.stringify(found), row.id]);
    return scores.map(({ status }) => status === 'error' ? '暂时读不到现有成绩，为避免丢分没有延长'
        : status === 'invalid' ? '现有成绩超过产品满分，为避免丢分没有延长' : null);
}

/**
 * Moves the end of a published module later, also one that is already over. The chosen players
 * then get the same end on the product; repeating the call with the same time retries them.
 */
export async function extendModule(user, id, input, signal) {
    organiser(user);
    const { endsAt, players: chosen } = input ?? {};
    check(Array.isArray(chosen) && chosen.length <= EXTEND_PART && new Set(chosen).size === chosen.length
        && chosen.every(n => Number.isSafeInteger(n) && n > 0), '请选择每次最多 20 名选手');
    return withD1Lock('simulation:' + id, async () => {
        const row = await moduleRow(id);
        check(row.creator_id === user.id, '仅发起人可延长时间', 403);
        check(row.published_at, '比赛尚未发出邀请，请直接编辑比赛', 409);
        await assertCompetitionAccess(user, row.competition_id);
        check(Number.isSafeInteger(endsAt) && endsAt > Date.now() && endsAt >= row.ends_at && endsAt - row.starts_at <= 7 * 86400000,
            '新的结束时间须晚于现在、不早于原结束时间，且模块总时长不超过 7 天');
        const agent = row.platform_sso_method === 'paasV2';
        check(agent || chosen.length, '请至少选择一名选手');
        const [players] = await pool.query(`SELECT i.user_id AS id, i.platform_username, e.entered_at FROM simulation_invites i
            LEFT JOIN simulation_entries e ON e.module_id = ? AND e.user_id = i.user_id
            WHERE i.race_id = ? AND i.user_id IN (SELECT value FROM json_each(?)) ORDER BY i.user_id`, [id, row.race_id, JSON.stringify(chosen)]);
        check(players.length === chosen.length, '部分账号不是本场选手，请刷新比赛记录');
        const [saved] = await pool.query(`UPDATE simulation_modules SET ends_at = ? WHERE id = ? AND ends_at <= ?
            AND NOT EXISTS (SELECT 1 FROM simulation_judges WHERE module_id = ? AND submitted_at IS NOT NULL)
            AND EXISTS (SELECT 1 FROM simulation_races r WHERE r.id = race_id AND r.closed_at IS NULL)`, [endsAt, id, endsAt, id]);
        check(saved.affectedRows, '已有评委提交评分或比赛已关闭，不能再延长', 409);
        // A Java player who has not entered has nothing to extend: entering sets the class to the new end.
        const java = row.platform_sso_method === 'java';
        const affected = agent ? [] : players.filter(player => !java || player.entered_at);
        // The other products start their clock, and drop earlier extensions, when the first player enters.
        const [[entered]] = await pool.query('SELECT 1 FROM simulation_entries WHERE module_id = ? LIMIT 1', [id]);
        if (!agent && !java && !entered) return { endsAt, failed: [], unstarted: true };
        if (!affected.length) return { endsAt, failed: [] };
        const context = { ...eventContext(row, 'teacher', row.starts_at, endsAt), userId: user.id };
        const deadline = createRequestDeadline(80000, signal);
        let results;
        try {
            const { effectiveConfig, dependencies } = await resolveEventPlatform(row, context);
            const deps = officialDependencies(effectiveConfig, context, {
                ...dependencies, official: { signal: deadline.signal, timeoutMs: 12000 }
            });
            const names = affected.map(player => simulationStudent(row, player.id, player.platform_username));
            const kept = java ? await keepScores(row, affected, names, effectiveConfig, context, deps) : names.map(() => null);
            const safe = names.filter((_, i) => !kept[i]);
            const extended = await extendOfficialStudents(effectiveConfig, context, deps, { names: safe, endsAt });
            results = kept.map(reason => reason ?? extended.shift());
        } catch {
            results = affected.map(() => '无法连接产品平台');
        } finally { deadline.dispose(); }
        return { endsAt, failed: affected.flatMap((player, i) => results[i] ? [{ id: player.id, message: results[i] }] : []) };
    }, { signal, leaseMs: 120000, waitMs: 3000 });
}

// Players use a card through its organiser, so a race stops with the organiser's own right to that card.
async function assertOrganiserAccess(creatorId, competitionId) {
    const [[creator]] = await pool.query('SELECT id, role, is_disabled FROM users WHERE id = ?', [creatorId]);
    if (isSuperAdmin(creator)) return;
    check(canOrganiseRaces(creator) && !creator.is_disabled, '本场比赛的发起人已无管理权限', 403);
    try { await assertCompetitionAccess(creator, competitionId); }
    catch (error) { check(false, `发起人已不能使用该产品：${error.message}`, 403); }
}

export async function launchSimulation(user, id, competitionId, { onStage, signal, dashboard }) {
    const read = async () => {
        const row = await moduleRow(id);
        const now = Date.now();
        check(row.competition_id === competitionId && row.ready_at && row.published_at
            && now >= row.starts_at && now < row.ends_at, '当前不在模块开放时段', 409);
        const [[invite]] = await pool.query(`SELECT i.accepted_at, i.platform_username FROM simulation_invites i JOIN users u ON u.id = i.user_id
            WHERE i.race_id = ? AND i.user_id = ? AND u.is_disabled = 0`, [row.race_id, user.id]);
        check(invite?.accepted_at, '请从比赛页面进入模块', 403);
        await assertOrganiserAccess(row.creator_id, competitionId);
        await assertCompetitionAccess(user, competitionId, { acceptedSimulation: true });
        return { ...row, platform_student_name: simulationStudent(row, user.id, invite.platform_username) };
    };
    check(isCompetitionEventId(id), '模块编号不正确');
    return withD1Lock('simulation-entry:' + id + ':' + user.id, async () => {
        const row = await read();
        // Products return to the race arena page, /race/<raceId> on this site; an agent
        // task never returns to the player's own agent task (no agentTaskId).
        const arena = new URL('/race/' + encodeURIComponent(row.race_id), dashboard).href;
        const context = { ...eventContext(row, 'student', row.starts_at, row.ends_at, user),
            onStage, accountWasReady: row.platform_sso_method !== 'java', soapReturnUrl: arena,
            ...(['paasV2', 'java'].includes(row.platform_sso_method) ? { returnUrl: arena } : {}) };
        const { effectiveConfig, dependencies } = await resolveEventPlatform(row, context);
        const entry = await executePlatformCompetitionEntry(effectiveConfig, context, { ...dependencies, official: { signal } });
        signal?.throwIfAborted();
        // An extension saved meanwhile did not see this entry, and the product was given the old end.
        check((await read()).ends_at === row.ends_at, '比赛时间刚刚延长，请重新点击进入', 409);
        await pool.query('INSERT OR IGNORE INTO simulation_entries (module_id, user_id, entered_at) VALUES (?, ?, ?)',
            [id, user.id, Date.now()]);
        return { success: true, redirectUrl: typeof entry === 'string' ? entry : null,
            postForm: typeof entry === 'object' ? entry?.postForm ?? null : null, adapter: effectiveConfig.method };
    }, { signal, leaseMs: 120000, waitMs: 3000 });
}
