import { applyJudging } from './simulationJudges.js';
import pool from '../config/db.js';
import { isSuperAdmin } from '../utils/roleAccess.js';
import { withD1Lock } from '../utils/d1Lock.js';
import { createRequestDeadline } from '../utils/requestDeadline.js';
import { officialDependencies } from '../utils/platformJumpDispatcher.js';
import { readAgentScores, readProductScores } from '../utils/officialCompat/simulationScoreAdapter.js';
import { eventContext, resolveEventPlatform } from './competitionEvents.js';
import { moduleRow, simulationStudent } from './simulationRaces.js';

const DAY = 86400000;
const fail = (status, message) => Object.assign(new Error(message), { status });

export async function scoreHistory(user) {
    const [races] = await pool.query(`SELECT r.id, r.title, COALESCE(r.closed_at, max(m.ends_at)) AS endTime
        FROM simulation_invites i JOIN simulation_races r ON r.id = i.race_id
        JOIN simulation_modules m ON m.race_id = r.id
        WHERE i.user_id = ? AND i.accepted_at IS NOT NULL AND r.published_at IS NOT NULL AND r.scores_hidden = 0
        GROUP BY r.id HAVING COALESCE(r.closed_at, max(m.ends_at)) <= ?
        ORDER BY endTime DESC LIMIT 30`, [user.id, Date.now()]);
    return { races };
}

export function standings(modules, players, entries, now, closedAt) {
    const marks = new Map(entries.map(e => [e.user_id + ':' + e.module_id, e]));
    const rows = players.map(player => {
        let total = 0;
        const cells = modules.map(m => {
            const entry = marks.get(player.id + ':' + m.id);
            const end = Math.min(closedAt ?? Infinity, m.endsAt);
            if (!entry) return { status: now >= end ? 'absent' : now < m.startsAt ? 'scheduled' : 'active' };
            const valid = entry.score_milli != null && entry.score_status === 'scored';
            const final = valid && entry.scored_at >= end;
            const cents = valid ? Math.round(entry.score_milli * m.points / (10 * m.fullScore)) : null;
            if (final) total += cents;
            return {
                status: final ? 'scored' : valid ? (now < end ? 'live' : 'pending') : entry.score_status,
                raw: entry.score_milli == null ? null : entry.score_milli / 1000,
                points: cents == null ? null : cents / 100,
                checkedAt: entry.checked_at, scoredAt: entry.scored_at
            };
        });
        const complete = cells.every(c => c.status === 'scored');
        return { name: player.name, self: player.self, cells, total: complete ? total / 100 : null, rank: null };
    });
    rows.sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
    for (const [i, row] of rows.entries()) {
        if (row.total != null) row.rank = i && row.total === rows[i - 1].total ? rows[i - 1].rank : i + 1;
    }
    return rows;
}

export async function scoreBoard(user, raceId) {
    const [[race]] = await pool.query(`SELECT r.id, r.title, r.closed_at, r.creator_id, r.scores_hidden, i.accepted_at
        FROM simulation_races r LEFT JOIN simulation_invites i ON i.race_id = r.id AND i.user_id = ?
        WHERE r.id = ? AND r.published_at IS NOT NULL`, [user.id, raceId]);
    const manager = isSuperAdmin(user) && race?.creator_id === user.id;
    if (!manager && !race?.accepted_at) throw fail(404, '暂无可查看的成绩');
    if (!manager && race.scores_hidden) throw fail(403, '管理员暂未公开本场成绩与排名');
    const [modules] = await pool.query(`SELECT id, title, starts_at AS startsAt, ends_at AS endsAt,
        score_kind AS kind, full_score AS fullScore, points FROM simulation_modules WHERE race_id = ? ORDER BY position`, [raceId]);
    const [players] = await pool.query(`SELECT u.id, u.username FROM simulation_invites i JOIN users u ON u.id = i.user_id
        WHERE i.race_id = ? AND i.accepted_at IS NOT NULL ORDER BY i.accepted_at, u.id`, [raceId]);
    const [entries] = await pool.query(`SELECT e.* FROM simulation_entries e JOIN simulation_modules m ON m.id = e.module_id
        WHERE m.race_id = ?`, [raceId]);
    const now = Date.now();
    await applyJudging(raceId, modules, entries, manager);
    const rows = standings(modules, players.map((p, i) => ({
        id: p.id, self: p.id === user.id, name: manager || user.id === p.id ? p.username : '选手 ' + String(i + 1).padStart(2, '0')
    })), entries, now, race.closed_at);
    const [invited] = manager ? await pool.query(`SELECT u.username FROM users u JOIN simulation_invites i ON i.user_id=u.id
        WHERE i.race_id=?`, [raceId]) : [[]];
    return { title: race.title, modules, rows, invitees: manager ? invited.map(p => p.username) : undefined, manager, now, closedAt: race.closed_at };
}

// Only signed entries can reach the product. Neither the destination nor the platform login is caller input.
async function sync(id, owner, externalSignal) {
    return withD1Lock('simulation-scores:' + id, async () => {
        const row = await moduleRow(id, { includeClosed: true });
        if (owner && row.creator_id !== owner.id) throw fail(403, '仅发起人可同步成绩');
        const [[panel]] = await pool.query('SELECT 1 FROM simulation_judges WHERE module_id=? LIMIT 1', [id]);
        if (panel) throw fail(409, '该模块已采用评委评分');
        const now = Date.now();
        if (!row.published_at || now < row.starts_at) throw fail(409, '模块尚未开始');
        const end = Math.min(row.ends_at, row.closed_at ?? Infinity);
        // An agent task is queried once per player, so it takes a small batch like Java.
        const agent = row.platform_sso_method === 'paasV2';
        const batchLimit = agent ? 10 : row.platform_sso_method === 'java' ? 12 : 100;
        const [players] = await pool.query(`SELECT e.user_id, e.score_status, e.score_milli, e.scored_at, i.platform_username, u.username FROM simulation_entries e JOIN simulation_invites i
            ON i.user_id = e.user_id AND i.race_id = ? JOIN users u ON u.id = e.user_id WHERE e.module_id = ? AND i.accepted_at IS NOT NULL
            AND (e.checked_at IS NULL OR e.checked_at < ? OR (e.checked_at < ? AND ? >= ?))
            ${owner ? '' : "AND (e.score_status <> 'scored' OR e.scored_at < ?)"}
            ORDER BY e.checked_at, e.user_id LIMIT ?`,
        [row.race_id, id, now - (owner ? 15000 : 300000), end, now, end, ...(owner ? [] : [end]), batchLimit]);
        if (!players.length) return { checked: 0, scored: 0 };
        const finish = async scores => {
            const results = players.map((p, i) => ({ user: p.user_id, ...scores[i] }));
            // One statement per module, even for a 100-person SOAP roster. Keep the previous
            // value on transport failure but take it out of the official standings.
            await pool.query(`UPDATE simulation_entries AS entry SET
                checked_at = ?, score_status = json_extract(s.value, '$.status'),
                scored_at = CASE WHEN json_extract(s.value, '$.milli') IS NOT NULL THEN ? ELSE scored_at END,
                score_milli = COALESCE(json_extract(s.value, '$.milli'), score_milli)
                FROM json_each(?) AS s WHERE entry.module_id = ? AND entry.user_id = json_extract(s.value, '$.user')`,
            [now, now, JSON.stringify(results), id]);
            return { batchLimit, checked: scores.length, scored: scores.filter(s => s.status === 'scored').length };
        };
        // An agent task has no platform-side deadline and reports no completion time, so after
        // the cutoff only the last score seen while the module was open becomes final.
        if (agent && now >= end) {
            return finish(players.map(p => p.score_milli != null && (p.scored_at < end || p.score_status === 'scored')
                ? { status: 'scored', milli: p.score_milli } : { status: 'pending' }));
        }
        const context = { ...eventContext(row, 'teacher', row.starts_at, row.ends_at), userId: row.creator_id };
        const deadline = createRequestDeadline(40000, externalSignal);
        let scores;
        try {
            const { effectiveConfig, dependencies } = await resolveEventPlatform(row, context);
            const deps = officialDependencies(effectiveConfig, context, {
                ...dependencies, official: { signal: deadline.signal, timeoutMs: 12000 }
            });
            const names = players.map(p => simulationStudent(row, p.user_id, p.platform_username));
            // The same race identity as the player's launch, never the player's own agent task.
            scores = agent
                ? await readAgentScores(effectiveConfig, players.map((p, i) => eventContext({ ...row, platform_student_name: names[i] },
                    'student', row.starts_at, row.ends_at, { id: p.user_id, username: p.username })), deps, row.full_score)
                : await readProductScores(effectiveConfig, context, deps, { kind: row.score_kind, fullScore: row.full_score, names });
        } catch {
            scores = players.map(() => ({ status: 'error' }));
        } finally { deadline.dispose(); }
        await moduleRow(id, { includeClosed: true });
        return finish(scores);
    }, { signal: externalSignal, waitMs: 500, leaseMs: 60000 });
}

export async function refreshScores(user, id, signal) {
    if (!isSuperAdmin(user)) throw fail(403, '仅发起人可同步成绩');
    return sync(id, user, signal);
}

export async function syncDueScores() {
    const now = Date.now();
    // Agent modules are also polled while open: their final score is the last one seen before the cutoff.
    const [due] = await pool.query(`SELECT m.id, min(m.ends_at, coalesce(r.closed_at, m.ends_at)) AS cutoff FROM simulation_modules m JOIN simulation_races r ON r.id = m.race_id
        JOIN simulation_entries e ON e.module_id = m.id
        WHERE r.published_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM simulation_judges j WHERE j.module_id=m.id) AND m.ready_at IS NOT NULL AND m.competition_id IS NOT NULL
        AND (min(m.ends_at, coalesce(r.closed_at, m.ends_at)) BETWEEN ? AND ?
            OR (m.platform_sso_method = 'paasV2' AND m.starts_at <= ? AND min(m.ends_at, coalesce(r.closed_at, m.ends_at)) > ?))
        AND (e.checked_at IS NULL OR e.checked_at < ? OR (e.checked_at < min(m.ends_at, coalesce(r.closed_at, m.ends_at))
            AND min(m.ends_at, coalesce(r.closed_at, m.ends_at)) <= ?))
        AND (e.score_status <> 'scored' OR e.scored_at < min(m.ends_at, coalesce(r.closed_at, m.ends_at)))
        GROUP BY m.id ORDER BY min(coalesce(e.checked_at, 0)), m.ends_at LIMIT 3`, [now - 2 * DAY, now, now, now, now - 300000, now]);
    let failed = 0;
    for (const { id, cutoff } of due) {
        try { await sync(id); }
        catch (error) {
            failed++;
            // A changed binding must not keep taking a slot ahead of unqueried modules.
            if (error.status === 409) {
                await pool.query(`UPDATE simulation_entries SET checked_at = ?, score_status = 'binding'
                    WHERE module_id = ? AND (score_status <> 'scored' OR scored_at < ?)
                    AND (checked_at IS NULL OR checked_at < ?)`, [now, id, cutoff, now]);
            }
        }
    }
    return { due: due.length, failed };
}
