import pool from '../config/db.js';
import { raceInviteScope } from '../utils/classAccess.js';
import { canOrganiseRaces } from '../utils/roleAccess.js';
import { withD1Lock } from '../utils/d1Lock.js';

function check(condition, status, message) {
    if (!condition) throw Object.assign(new Error(message), { status });
}

export async function assignJudges(user, id, input) {
    check(canOrganiseRaces(user), 403, '仅发起人可邀请评委');
    const ids = input?.judges;
    check(Array.isArray(ids) && ids.length <= 10 && new Set(ids).size === ids.length
        && ids.every(n => Number.isSafeInteger(n) && n > 0 && n !== user.id), 400, '请选择最多 10 名其他用户');
    return withD1Lock('simulation-scores:' + id, async () => {
        const [[module]] = await pool.query(`SELECT r.id FROM simulation_modules m JOIN simulation_races r ON r.id=m.race_id
            WHERE m.id=? AND r.creator_id=? AND r.published_at IS NOT NULL`, [id, user.id]);
        check(module, 404, '未找到可管理的比赛模块');
        const [existing] = await pool.query('SELECT id,user_id,submitted_at FROM simulation_judges WHERE module_id=?', [id]);
        const submitted = existing.filter(j => j.submitted_at);
        const archived = submitted.filter(j => j.user_id == null).length;
        check(!submitted.length || (ids.length + archived === existing.length && submitted.every(j => j.user_id == null || ids.includes(j.user_id))),
            409, '已有评委提交，仅可等额替换未提交的评委');
        // Only new judges are checked: one who submitted must stay, wherever their account is now.
        const added = ids.filter(uid => !existing.some(j => j.user_id === uid));
        const scope = raceInviteScope(user);
        const [users] = await pool.query(`SELECT u.id FROM users u WHERE u.id IN (SELECT value FROM json_each(?))
            AND u.is_disabled=0 AND ${scope.sql} AND u.id NOT IN (SELECT user_id FROM simulation_invites WHERE race_id=?)`,
        [JSON.stringify(added), ...scope.params, module.id]);
        check(users.length === added.length, 400, '不能邀请本场选手，或停用、不存在、不在可邀请范围的账号');
        const changes = existing.filter(j => !j.submitted_at && !ids.includes(j.user_id)).map(j => ['DELETE FROM simulation_judges WHERE id=?', [j.id]]);
        for (const uid of added) changes.push(['INSERT INTO simulation_judges(id,module_id,user_id,invited_at) VALUES(?,?,?,?)',
            [crypto.randomUUID(), id, uid, Date.now()]]);
        if (changes.length) await pool.batch(changes);
        return { success: true };
    }, { leaseMs: 15000, waitMs: 1000 });
}

function judgeName(username, race) {
    return 'PW-' + username + '-' + race;
}

export async function judgeInbox(user) {
    const [tasks] = await pool.query(`SELECT j.id, r.title AS race, m.title, min(m.ends_at,coalesce(r.closed_at,m.ends_at)) AS opensAt,
        (SELECT count(*) FROM simulation_entries e WHERE e.module_id=m.id) AS entered
        FROM simulation_judges j JOIN simulation_modules m ON m.id=j.module_id JOIN simulation_races r ON r.id=m.race_id
        WHERE j.user_id=? AND j.submitted_at IS NULL AND r.published_at IS NOT NULL ORDER BY opensAt,j.invited_at`, [user.id]);
    return tasks.filter(t => t.entered || t.opensAt > Date.now())
        .map(task => ({ ...task, displayName: judgeName(user.username, task.race) }));
}

export async function judgeSheet(user, id) {
    const [[task]] = await pool.query(`SELECT j.module_id, j.submitted_at, r.title AS race, m.title, m.instructions,
        m.full_score AS fullScore, m.points, min(m.ends_at,coalesce(r.closed_at,m.ends_at)) AS opensAt
        FROM simulation_judges j JOIN simulation_modules m ON m.id=j.module_id JOIN simulation_races r ON r.id=m.race_id
        WHERE j.id=? AND j.user_id=? AND r.published_at IS NOT NULL`, [id, user.id]);
    check(task, 404, '评分邀请不存在或已撤回');
    check(!task.submitted_at, 409, '评分已提交');
    check(task.opensAt <= Date.now(), 409, '模块结束后开放评分');
    const [players] = await pool.query(`SELECT u.id,u.username FROM simulation_entries e JOIN users u ON u.id=e.user_id
        WHERE e.module_id=? ORDER BY u.username,u.id`, [task.module_id]);
    return { ...task, displayName: judgeName(user.username, task.race), players };
}

export async function submitJudging(user, id, input) {
    const task = await judgeSheet(user, id);
    return withD1Lock('simulation-scores:' + task.module_id, async () => {
        const { players, fullScore } = await judgeSheet(user, id);
        const scores = input?.scores;
        check(players.length && Array.isArray(scores) && scores.length === players.length, 400, '请为全部入场选手评分');
        const marks = {};
        for (const p of players) {
            const value = scores.find(s => s?.id === p.id)?.score;
            check(typeof value === 'number' && value >= 0 && value <= fullScore && /^\d+(\.\d{1,3})?$/.test(String(value)),
                400, '请填写范围内的分数，最多三位小数');
            marks[p.id] = Math.round(value * 1000);
        }
        const [result] = await pool.query(`UPDATE simulation_judges SET marks=?,submitted_at=?
            WHERE id=? AND user_id=? AND submitted_at IS NULL`, [JSON.stringify(marks), Date.now(), id, user.id]);
        check(result.affectedRows, 409, '邀请已变更或已提交');
        return { success: true };
    }, { leaseMs: 15000, waitMs: 1000 });
}

// Keep product results intact. A panel changes the scoring source only for its own module.
export async function applyJudging(raceId, modules, entries, manager) {
    const [judges] = await pool.query(`SELECT j.*, u.username, r.title AS race FROM simulation_judges j JOIN simulation_modules m ON m.id=j.module_id
        JOIN simulation_races r ON r.id=m.race_id
        LEFT JOIN users u ON u.id=j.user_id WHERE m.race_id=?`, [raceId]);
    for (const module of modules) {
        const panel = judges.filter(j => j.module_id === module.id);
        if (!panel.length) continue;
        module.kind = 'judge';
        if (manager) module.judges = panel.map(j => ({ id: j.user_id, username: j.username || '已注销',
            displayName: j.username ? judgeName(j.username, j.race) : null, submittedAt: j.submitted_at }));
        const ballots = panel.map(j => JSON.parse(j.marks));
        const last = Math.max(...panel.map(j => j.submitted_at || 0));
        for (const entry of entries) {
            if (entry.module_id !== module.id) continue;
            const values = ballots.map(b => b?.[entry.user_id]);
            const complete = values.every(Number.isInteger);
            entry.score_milli = complete ? Math.round(values.reduce((a,b) => a+b, 0) / panel.length) : null;
            entry.score_status = complete ? 'scored' : 'judging';
            entry.checked_at = entry.scored_at = complete ? last : null;
        }
    }
}
