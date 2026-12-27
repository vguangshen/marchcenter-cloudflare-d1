import { applyJudging } from './simulationJudges.js';
import pool from '../config/db.js';
import { canOrganiseRaces } from '../utils/roleAccess.js';
import { withD1Lock } from '../utils/d1Lock.js';
import { getRuntime } from '../config/runtime.js';
import { createRequestDeadline } from '../utils/requestDeadline.js';
import { officialDependencies } from '../utils/platformJumpDispatcher.js';
import { readAgentScores, readProductScores } from '../utils/officialCompat/simulationScoreAdapter.js';
import { eventContext, resolveEventPlatform } from './competitionEvents.js';
import { moduleRow, simulationStudent } from './simulationRaces.js';

const DAY = 86400000;
// An agent task is queried once per player, so it takes a small batch.
const AGENT_BATCH = 10;
// Agent scores freeze at the cutoff, so every player is checked each minute just before it.
export const AGENT_SWEEP_CRON = '* * * * *';
const AGENT_SWEEP_MS = 5 * 60000;
// A sweep still running at the cutoff has ended by then, so nothing overwrites a settled score.
const AGENT_SETTLE_MS = 60000;
// Tasks being graded at the cutoff are asked about every minute for this long, then every ten minutes.
const AGENT_GRADING_MS = 15 * 60000;
// A grade that never arrives gives way to the earlier score after this long.
const AGENT_GRADE_WAIT_MS = 3600000;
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

/**
 * Every mark seen so far counts towards a running total. Until the race is over and somebody has all
 * final marks, everybody with a mark is ranked by it; from then on only complete players are.
 */
export function standings(modules, players, entries, now, closedAt) {
    const marks = new Map(entries.map(e => [e.user_id + ':' + e.module_id, e]));
    const rows = players.map(player => {
        let total = null;
        const cells = modules.map(m => {
            const entry = marks.get(player.id + ':' + m.id);
            const end = Math.min(closedAt ?? Infinity, m.endsAt);
            if (!entry) return { status: now >= end ? 'absent' : now < m.startsAt ? 'scheduled' : 'active' };
            const known = entry.score_milli != null;
            const valid = known && entry.score_status === 'scored';
            const final = valid && entry.scored_at >= end;
            const cents = known ? Math.round(entry.score_milli * m.points / (10 * m.fullScore)) : null;
            if (known) total += cents;
            return {
                status: final ? 'scored' : valid ? (now < end ? 'live' : 'pending') : entry.score_status,
                raw: known ? entry.score_milli / 1000 : null,
                points: known ? cents / 100 : null,
                checkedAt: entry.checked_at, scoredAt: entry.scored_at
            };
        });
        return { name: player.name, self: player.self, cells, total: total == null ? null : total / 100, rank: null,
            provisional: !cells.every(c => c.status === 'scored') };
    });
    const over = closedAt != null || modules.every(m => m.endsAt <= now);
    const provisional = !over || rows.every(row => row.provisional);
    const ranked = row => row.total != null && (provisional || !row.provisional);
    rows.sort((a, b) => ranked(b) - ranked(a) || (b.total ?? -1) - (a.total ?? -1));
    for (const [i, row] of rows.entries()) {
        if (ranked(row)) row.rank = i && row.total === rows[i - 1].total ? rows[i - 1].rank : i + 1;
    }
    return { rows, provisional };
}

export async function scoreBoard(user, raceId) {
    const [[race]] = await pool.query(`SELECT r.id, r.title, r.closed_at, r.creator_id, r.scores_hidden, i.accepted_at
        FROM simulation_races r LEFT JOIN simulation_invites i ON i.race_id = r.id AND i.user_id = ?
        WHERE r.id = ? AND r.published_at IS NOT NULL`, [user.id, raceId]);
    const manager = canOrganiseRaces(user) && race?.creator_id === user.id;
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
    const { rows, provisional } = standings(modules, players.map((p, i) => ({
        id: p.id, self: p.id === user.id, name: manager || user.id === p.id ? p.username : '选手 ' + String(i + 1).padStart(2, '0')
    })), entries, now, race.closed_at);
    const [invited] = manager ? await pool.query(`SELECT u.username FROM users u JOIN simulation_invites i ON i.user_id=u.id
        WHERE i.race_id=?`, [raceId]) : [[]];
    return { title: race.title, modules, rows, provisional, invitees: manager ? invited.map(p => p.username) : undefined, manager, now, closedAt: race.closed_at };
}

// Only signed entries can reach the product. Neither the destination nor the platform login is caller input.
// A sweep checks one fixed slice of an agent module's players, so slices can run side by side.
async function sync(id, { owner, sweep, grading: eachMinute, signal: externalSignal } = {}) {
    return withD1Lock('simulation-scores:' + id + (sweep ? ':' + sweep.slice : ''), async () => {
        const row = await moduleRow(id, { includeClosed: true });
        if (owner && row.creator_id !== owner.id) throw fail(403, '仅发起人可同步成绩');
        const [[panel]] = await pool.query('SELECT 1 FROM simulation_judges WHERE module_id=? LIMIT 1', [id]);
        if (panel) throw fail(409, '该模块已采用评委评分');
        const now = Date.now();
        if (!row.published_at || now < row.starts_at) throw fail(409, '模块尚未开始');
        const end = Math.min(row.ends_at, row.closed_at ?? Infinity);
        const agent = row.platform_sso_method === 'paasV2';
        const closed = agent && now >= end;
        if (sweep ? !agent || closed : closed && now < end + AGENT_SETTLE_MS) return { checked: 0, scored: 0 };
        // After the cutoff an agent module mostly settles from stored scores.
        const batchLimit = agent && !closed ? AGENT_BATCH : row.platform_sso_method === 'java' ? 12 : 100;
        const columns = `SELECT e.user_id, e.score_status, e.score_milli, e.scored_at, e.checked_at, i.platform_username, u.username FROM simulation_entries e JOIN simulation_invites i
            ON i.user_id = e.user_id AND i.race_id = ? JOIN users u ON u.id = e.user_id WHERE e.module_id = ? AND i.accepted_at IS NOT NULL`;
        let [players] = sweep ? await pool.query(`${columns} ORDER BY e.entered_at, e.user_id LIMIT ? OFFSET ?`,
            [row.race_id, id, AGENT_BATCH, sweep.slice * AGENT_BATCH]) : await pool.query(`${columns}
            AND (e.checked_at IS NULL OR e.checked_at < ? OR (e.checked_at < ? AND ? >= ?))
            ${owner ? '' : "AND (e.score_status <> 'scored' OR e.scored_at < ?)"}
            ORDER BY e.checked_at, e.user_id LIMIT ?`,
        [row.race_id, id, now - (owner ? 15000 : eachMinute ? 45000 : 300000), end, now, end, ...(owner ? [] : [end]), batchLimit]);
        if (sweep) {
            // A finished task can still be redone, but it needs checking less often and last.
            const done = p => p.score_status === 'scored';
            players = players.filter(p => now - (p.checked_at ?? 0)
                >= (done(p) ? (sweep.final ? 45000 : 150000) : sweep.final ? 10000 : 45000))
                .sort((a, b) => done(a) - done(b) || (b.score_status === 'error') - (a.score_status === 'error'));
        }
        // A task handed in before the cutoff may still be graded after it.
        const grading = closed ? players.filter(p => p.score_status === 'scoring').slice(0, AGENT_BATCH) : [];
        if (closed) players = players.filter(p => p.score_status !== 'scoring' || grading.includes(p));
        if (!players.length) return { checked: 0, scored: 0 };
        // Java counts only handed-in tasks and extending a player takes them all back, so there the
        // best score seen stands until a better one is handed in.
        const java = row.platform_sso_method === 'java';
        const finish = async scores => {
            const results = players.map((p, i) => ({ user: p.user_id, ...scores[i] }));
            // A check that began before the stored one is out of date and is dropped.
            // One statement per module, even for a 100-person SOAP roster. Keep the previous
            // value on transport failure but take it out of the official standings.
            await pool.query(`UPDATE simulation_entries AS entry SET
                checked_at = ?, score_status = json_extract(s.value, '$.status'),
                scored_at = CASE WHEN json_extract(s.value, '$.milli') IS NOT NULL THEN ? ELSE scored_at END,
                score_milli = CASE WHEN ? THEN max(COALESCE(json_extract(s.value, '$.milli'), score_milli), COALESCE(score_milli, json_extract(s.value, '$.milli')))
                    ELSE COALESCE(json_extract(s.value, '$.milli'), score_milli) END
                FROM json_each(?) AS s WHERE entry.module_id = ? AND entry.user_id = json_extract(s.value, '$.user')
                AND (entry.checked_at IS NULL OR entry.checked_at <= ?)`,
            [now, now, java, JSON.stringify(results), id, now]);
            return { batchLimit, checked: scores.length, scored: scores.filter(s => s.status === 'scored').length };
        };
        // An agent task has no platform-side deadline and reports no completion time, so after the
        // cutoff only the last score seen while the module was open becomes final, plus the
        // grade of a task that was already handed in at the last check.
        const frozen = p => p.score_milli != null
            ? { status: 'scored', milli: p.score_milli } : { status: 'pending' };
        if (closed && !grading.length) return finish(players.map(frozen));
        const asked = closed ? grading : players;
        const context = { ...eventContext(row, 'teacher', row.starts_at, row.ends_at), userId: row.creator_id };
        const deadline = createRequestDeadline(sweep ? 25000 : 40000, externalSignal);
        let scores;
        try {
            const { effectiveConfig, dependencies } = await resolveEventPlatform(row, context);
            const deps = officialDependencies(effectiveConfig, context, {
                ...dependencies, official: { signal: deadline.signal, timeoutMs: 12000 }
            });
            const names = asked.map(p => simulationStudent(row, p.user_id, p.platform_username));
            // The same race identity as the player's launch, never the player's own agent task.
            scores = agent
                ? await readAgentScores(effectiveConfig, asked.map((p, i) => eventContext({ ...row, platform_student_name: names[i] },
                    'student', row.starts_at, row.ends_at, { id: p.user_id, username: p.username })), deps, row.full_score,
                    { lanes: sweep ? 3 : 1, until: closed ? Infinity : end })
                : await readProductScores(effectiveConfig, context, deps, { kind: row.score_kind, fullScore: row.full_score, names });
        } catch {
            scores = asked.map(() => ({ status: 'error' }));
        } finally { deadline.dispose(); }
        if (agent) {
            // A failed check does not undo a hand-in that was already seen.
            scores = scores.map((s, i) => s.status === 'error' && asked[i].score_status === 'scoring' ? { status: 'scoring' } : s);
            if (closed) {
                const graded = new Map(asked.map((p, i) => [p, scores[i]]));
                scores = players.map(p => {
                    const mark = graded.get(p);
                    const waiting = mark?.status === 'scoring' && (p.score_milli == null || now < end + AGENT_GRADE_WAIT_MS);
                    return mark?.status === 'scored' || waiting ? mark : frozen(p);
                });
            }
        }
        await moduleRow(id, { includeClosed: true });
        return finish(scores);
    }, { signal: externalSignal, waitMs: sweep?.final ? 15000 : 500, leaseMs: 60000 });
}

export async function refreshScores(user, id, signal) {
    if (!canOrganiseRaces(user)) throw fail(403, '仅发起人可同步成绩');
    return sync(id, { owner: user, signal });
}

/** Queues a check of every player in each agent module about to close, one slice per message,
 * and the settling of each one that has just closed. */
export async function sweepAgentScores() {
    const now = Date.now();
    const [due] = await pool.query(`SELECT m.id, m.ends_at AS cutoff, count(*) AS players FROM simulation_modules m
        JOIN simulation_races r ON r.id = m.race_id JOIN simulation_entries e ON e.module_id = m.id
        WHERE m.platform_sso_method = 'paasV2' AND m.ready_at IS NOT NULL AND m.competition_id IS NOT NULL
        AND r.published_at IS NOT NULL AND r.closed_at IS NULL AND m.starts_at <= ? AND m.ends_at > ? AND m.ends_at <= ?
        AND (m.ends_at > ? OR e.score_status <> 'scored' OR e.scored_at < m.ends_at)
        AND NOT EXISTS (SELECT 1 FROM simulation_judges j WHERE j.module_id = m.id)
        GROUP BY m.id`, [now, now - AGENT_GRADING_MS, now + AGENT_SWEEP_MS, now]);
    const messages = [];
    for (const { id, cutoff, players } of due) {
        if (cutoff <= now) {
            if (now >= cutoff + AGENT_SETTLE_MS) messages.push({ body: { scores: id } });
            continue;
        }
        const slices = Math.ceil(players / AGENT_BATCH);
        for (let slice = 0; slice < slices; slice++) messages.push({ body: { scores: id, slice } });
        // This is the last run before the cutoff: look once more in its final seconds.
        if (cutoff - now > 75000) continue;
        const delaySeconds = Math.max(0, Math.floor((cutoff - now) / 1000) - 25);
        for (let slice = 0; slice < slices; slice++) messages.push({ body: { scores: id, slice, final: true }, delaySeconds });
    }
    const queue = getRuntime().env.SCORE_SWEEPS;
    // A queue takes at most 100 messages at a time.
    if (queue) for (let i = 0; i < messages.length; i += 100) await queue.sendBatch(messages.slice(i, i + 100));
    else for (const { body } of messages) await runAgentSweep(body);
    return { due: due.length, messages: messages.length };
}

export async function runAgentSweep({ scores: id, slice, final = false }) {
    return sync(id, slice == null ? { grading: true } : { sweep: { slice, final } });
}

export async function syncDueScores() {
    const now = Date.now();
    // Open modules are polled too: an agent's final score is the last one seen before the cutoff, and the
    // running totals need the products' marks. Those have their own three places, taken in turn, and a check
    // from before the cutoff gives a module that has just closed no later place.
    const [due] = await pool.query(`SELECT id, cutoff FROM (SELECT m.id, min(m.ends_at, coalesce(r.closed_at, m.ends_at)) AS cutoff,
        row_number() OVER (PARTITION BY m.platform_sso_method IS NOT 'paasV2' AND min(m.ends_at, coalesce(r.closed_at, m.ends_at)) > ?
            ORDER BY CASE WHEN min(m.ends_at, coalesce(r.closed_at, m.ends_at)) > ? THEN max(coalesce(e.checked_at, 0))
                ELSE min(CASE WHEN e.checked_at >= min(m.ends_at, coalesce(r.closed_at, m.ends_at)) THEN e.checked_at ELSE 0 END) END, m.ends_at) AS place FROM simulation_modules m JOIN simulation_races r ON r.id = m.race_id
        JOIN simulation_entries e ON e.module_id = m.id
        WHERE r.published_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM simulation_judges j WHERE j.module_id=m.id) AND m.ready_at IS NOT NULL AND m.competition_id IS NOT NULL
        AND (min(m.ends_at, coalesce(r.closed_at, m.ends_at)) BETWEEN ? AND ?
            OR (m.starts_at <= ? AND min(m.ends_at, coalesce(r.closed_at, m.ends_at)) > ?))
        AND (e.checked_at IS NULL OR e.checked_at < ? OR (e.checked_at < min(m.ends_at, coalesce(r.closed_at, m.ends_at))
            AND min(m.ends_at, coalesce(r.closed_at, m.ends_at)) <= ?))
        AND (e.score_status <> 'scored' OR e.scored_at < min(m.ends_at, coalesce(r.closed_at, m.ends_at)))
        GROUP BY m.id) WHERE place <= 3 ORDER BY cutoff > ?, place`, [now, now, now - 2 * DAY, now, now, now, now - 300000, now, now]);
    let failed = 0;
    for (const { id, cutoff } of due) {
        try { await sync(id); }
        catch (error) {
            failed++;
            // A changed binding must not keep taking a slot ahead of unqueried modules. A handed-in
            // task stays known, and a module that is merely being synced already is left alone.
            if (error.status === 409 && error.code !== 'LOCK_BUSY') {
                await pool.query(`UPDATE simulation_entries SET checked_at = ?,
                    score_status = CASE score_status WHEN 'scoring' THEN 'scoring' ELSE 'binding' END
                    WHERE module_id = ? AND (score_status <> 'scored' OR scored_at < ?)
                    AND (checked_at IS NULL OR checked_at < ?)`, [now, id, cutoff, now]);
            }
        }
    }
    return { due: due.length, failed };
}
