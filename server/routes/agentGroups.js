import pool from '../config/db.js';
import { authMiddleware, adminOnly } from '../middleware/auth.js';
import { PLATFORM_THEME_VALUES, parseSavedCatalog } from '../utils/paasV2Platforms.js';
import { createRequestDeadline } from '../utils/requestDeadline.js';
import { clearDayuAccount, fetchDayuAgents, loginDayu, saveDayuAccount, savedDayuAccount } from '../services/dayuAgents.js';

// Agents of the official square carry no softwareUnique: they open through this address.
const DAYU_ENTRY = 'https://dayu.itmc.org.cn/prod-api/agent/open/enterIndex';
const INSERT_SIZE = 100;

const validId = value => Number.isSafeInteger(value) && value > 0;

// Optional code and theme of a box; undefined leaves the stored value unchanged.
function groupBox(body = {}) {
    const result = { code: null, theme: null };
    if (body.code !== undefined) {
        const code = typeof body.code === 'string' ? body.code.trim() : null;
        if (code === null || code.length > 20 || /[\u0000-\u001f\u007f]/.test(code)) return { error: '框代码最多 20 个字符' };
        result.code = code;
    }
    if (body.theme !== undefined) {
        const theme = typeof body.theme === 'string' ? body.theme.trim().toLowerCase() : '';
        if (!PLATFORM_THEME_VALUES.has(theme)) return { error: '模块主题色无效' };
        result.theme = theme;
    }
    return result;
}
const route = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
        if (/unique constraint failed/i.test(error.message)) return res.status(409).json({ error: '分组名称已存在' });
        console.error('agent groups', error.message);
        res.status(500).json({ error: '智能体分组操作失败' });
    }
};

const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

// Runs one exchange with Dayu; every failure leaves with a message for the administrator.
async function withDayu(req, res, timeoutMs, work) {
    const deadline = createRequestDeadline(timeoutMs, req.raw?.signal);
    try { return await work(deadline.signal); }
    catch (error) {
        const timedOut = deadline.signal.aborted;
        if (!timedOut && !error.dayu) throw error;
        console.error('dayu', timedOut ? 'timeout' : error.message);
        res.status(timedOut ? 504 : error.status).json({
            error: timedOut ? '大渔平台响应超时，请稍后重试' : error.message,
            ...(error.code === 'dayu_account' ? { code: error.code } : {})
        });
        return null;
    } finally { deadline.dispose(); }
}

async function officialAgents(signal) {
    const rows = await fetchDayuAgents(await loginDayu(signal), signal);
    const agents = new Map();
    for (const row of rows) {
        const flag = typeof row?.id === 'string' ? row.id.trim() : Number.isSafeInteger(row?.id) ? String(row.id) : '';
        const title = text(row?.name, 500);
        if (!flag || flag.length > 160 || !title || agents.has(flag.toLowerCase())) continue;
        const cover = text(row.cover, 4097);
        agents.set(flag.toLowerCase(), { flag, title, description: text(row.introduce, 5000),
            cover: /^https?:\/\//i.test(cover) && cover.length <= 4096 ? cover : null });
    }
    if (!agents.size) throw Object.assign(new Error('官方返回了空列表，已保留现有智能体'), { status: 502, dayu: true });
    return agents;
}

export function registerAgentGroups(router) {
    // The Dayu account that reads the official list. The password never leaves the server.
    router.get('/dayu-account', authMiddleware, adminOnly, route(async (_req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const account = await savedDayuAccount().catch(error => { if (error.dayu) return { unreadable: true }; throw error; });
        res.json({ username: account?.username || '', ...(account?.unreadable ? { unreadable: true } : {}) });
    }));

    router.put('/dayu-account', authMiddleware, adminOnly, route(async (req, res) => {
        const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        if (!username || username.length > 100 || !password || password.length > 200) {
            return res.status(400).json({ error: '请填写大渔账号和密码' });
        }
        const account = { username, password };
        // Only an account that signs in replaces the saved one.
        if (!await withDayu(req, res, 20000, signal => loginDayu(signal, account))) return undefined;
        await saveDayuAccount(account);
        return res.json({ username });
    }));

    router.delete('/dayu-account', authMiddleware, adminOnly, route(async (_req, res) => {
        await clearDayuAccount();
        res.json({ username: '' });
    }));

    // Compares Other智能体 with the official square. Without `apply` it only
    // reports; with it the new agents become cards. Existing cards keep their
    // text, group and grants, and none is removed.
    router.post('/groups/refresh', authMiddleware, adminOnly, route(async (req, res) => {
        const agents = await withDayu(req, res, 60000, officialAgents);
        if (!agents) return undefined;
        const [[cards], [catalogs], [[provider]]] = await Promise.all([
            pool.query(`SELECT lower(paas_v2_plug_flag) AS flag, url = ? AND NULLIF(paas_v2_software_unique, '') IS NULL AS official
                FROM competitions WHERE sso_method = 'paasV2'`, [DAYU_ENTRY]),
            pool.query('SELECT tasks_json FROM paas_v2_catalogs'),
            pool.query(`SELECT sso_config_id AS id FROM competitions WHERE sso_method = 'paasV2' AND url = ?
                AND sso_config_id IS NOT NULL GROUP BY sso_config_id ORDER BY COUNT(*) DESC, id DESC LIMIT 1`, [DAYU_ENTRY])
        ]);
        const known = new Set(cards.map(card => card.flag));
        // A task listed by a software platform is imported into that platform's box instead.
        const listed = new Set(catalogs.flatMap(row => parseSavedCatalog(row.tasks_json))
            .filter(task => task?.missingFromSource !== true).map(task => String(task?.plugFlag || '').toLowerCase()));
        const absent = [...agents].filter(([flag]) => !known.has(flag));
        const fresh = absent.filter(([flag]) => !listed.has(flag)).map(([, agent]) => agent);
        const report = {
            total: agents.size, fresh: fresh.length, titles: fresh.slice(0, 5).map(agent => agent.title),
            listed: absent.length - fresh.length,
            missing: cards.filter(card => card.official && !agents.has(card.flag)).length
        };
        if (req.body?.apply !== true || !fresh.length) return res.json({ ...report, added: 0 });
        if (!provider) return res.status(409).json({ error: '没有可参照的大渔智能体卡片，请先导入一个大渔平台任务' });
        // The official list is newest first; later ids are newer.
        fresh.reverse();
        const statements = [];
        for (let i = 0; i < fresh.length; i += INSERT_SIZE) statements.push([
            `INSERT INTO competitions (title, subtitle, url, category, status_text, description, color, sso_config_id,
                sso_method, paas_v2_plug_flag, paas_v2_answer_type, paas_v2_software_unique, paas_v2_cover, agent_group_id, created_at)
             SELECT a.value ->> 'title', '', ?, 'Other智能体', '长期开放', a.value ->> 'description', 'violet', ?,
                'paasV2', a.value ->> 'flag', '1', NULL, a.value ->> 'cover',
                COALESCE((SELECT group_id FROM agent_directory WHERE plug_flag = a.value ->> 'flag'), 1), CURRENT_TIMESTAMP
             FROM json_each(?) AS a WHERE NOT EXISTS (SELECT 1 FROM competitions c
                WHERE c.sso_method = 'paasV2' AND c.paas_v2_plug_flag = a.value ->> 'flag' COLLATE NOCASE)
             ORDER BY a.key`, [DAYU_ENTRY, provider.id, JSON.stringify(fresh.slice(i, i + INSERT_SIZE))]]);
        const results = await pool.batch(statements);
        res.json({ ...report, added: results.reduce((sum, row) => sum + row.affectedRows, 0) });
    }));

    router.get('/groups', authMiddleware, adminOnly, route(async (_req, res) => {
        const [[groups], [entries]] = await Promise.all([
            pool.query(`SELECT g.id, g.title, g.code, g.theme,
                    (SELECT COUNT(*) FROM competitions c WHERE c.sso_method = 'paasV2'
                        AND c.agent_group_id = g.id AND c.agent_display_platform_id IS NULL)
                    + (SELECT COUNT(*) FROM agent_directory d WHERE d.group_id = g.id AND NOT EXISTS (
                        SELECT 1 FROM competitions c WHERE c.sso_method = 'paasV2'
                        AND c.paas_v2_plug_flag = d.plug_flag COLLATE NOCASE)) AS taskCount
                FROM agent_display_groups g ORDER BY g.id = 1, g.id`),
            pool.query(`SELECT plug_flag AS flag, title, description, cover, group_id AS groupId
                FROM agent_directory d WHERE NOT EXISTS (
                    SELECT 1 FROM competitions c WHERE c.sso_method = 'paasV2'
                    AND c.paas_v2_plug_flag = d.plug_flag COLLATE NOCASE
                ) ORDER BY rowid`)
        ]);
        res.json({ groups, entries });
    }));

    router.post('/groups', authMiddleware, adminOnly, route(async (req, res) => {
        const { id, title } = req.body || {};
        const name = typeof title === 'string' ? title.trim() : '';
        if (!name || name.length > 50 || (id !== undefined && (!validId(id) || id === 1))) {
            return res.status(400).json({ error: '请填写 1–50 字的分组名称，默认分组不可改名' });
        }
        // A box created or edited from the agent window also sets its code and
        // colour; a rename from the dashboard leaves them as they are.
        const box = groupBox(req.body);
        if (box.error) return res.status(400).json({ error: box.error });
        if (id) {
            const [result] = await pool.query(
                `UPDATE agent_display_groups SET title = ?, code = COALESCE(?, code), theme = COALESCE(?, theme) WHERE id = ?`,
                [name, box.code, box.theme, id]);
            if (!result.affectedRows) return res.status(404).json({ error: '分组不存在' });
            const [[row]] = await pool.query('SELECT id, title, code, theme FROM agent_display_groups WHERE id = ?', [id]);
            return res.json(row);
        }
        const [result] = await pool.query('INSERT INTO agent_display_groups (title, code, theme) VALUES (?, ?, ?)',
            [name, box.code ?? '', box.theme ?? 'violet']);
        res.json({ id: result.insertId, title: name, code: box.code ?? '', theme: box.theme ?? 'violet' });
    }));

    // Deleting a box keeps its agents: cards return to their software platform
    // (or Other when they have none) and unbound entries return to Other.
    router.delete('/groups/:id', authMiddleware, adminOnly, route(async (req, res) => {
        const id = Number(req.params.id);
        if (!validId(id) || id === 1) return res.status(400).json({ error: '默认分组不可删除' });
        const [cards, entries, removed] = await pool.batch([
            [`UPDATE competitions SET agent_sort_order = NULL,
                agent_group_id = CASE WHEN NULLIF(paas_v2_software_unique, '') IS NULL THEN 1 END
              WHERE agent_group_id = ?`, [id]],
            ['UPDATE agent_directory SET group_id = 1 WHERE group_id = ?', [id]],
            ['DELETE FROM agent_display_groups WHERE id = ?', [id]]
        ]);
        if (!removed.affectedRows) return res.status(404).json({ error: '分组不存在' });
        res.json({ deleted: true, moved: cards.affectedRows + entries.affectedRows });
    }));

    router.post('/groups/order', authMiddleware, adminOnly, route(async (req, res) => {
        const { cards, groupId, platform } = req.body || {};
        if (!Array.isArray(cards) || cards.length < 2 || cards.length > 10000 || !cards.every(validId)
            || new Set(cards).size !== cards.length
            || !(validId(groupId) || (groupId === null && typeof platform === 'string' && platform.trim()))) {
            return res.status(400).json({ error: '智能体排序参数无效' });
        }
        // Check membership in the same statement so a concurrent group change cannot cause a partial reorder.
        const scope = groupId === null
            ? "COALESCE(p.software_unique, NULLIF(c.paas_v2_software_unique, ''), 'PT04') = ? COLLATE NOCASE AND (c.agent_display_platform_id IS NOT NULL OR c.agent_group_id IS NULL)"
            : 'c.agent_group_id = ? AND c.agent_display_platform_id IS NULL';
        const [result] = await pool.query(
            `UPDATE competitions SET agent_sort_order = ordered.key
             FROM json_each(?) AS ordered
             WHERE competitions.id = ordered.value AND (
                SELECT COUNT(*) FROM competitions c
                LEFT JOIN paas_v2_platforms p ON p.id = c.agent_display_platform_id
                WHERE c.sso_method = 'paasV2' AND ${scope} AND c.id IN (SELECT value FROM json_each(?))
             ) = ?`, [JSON.stringify(cards), groupId ?? platform, JSON.stringify(cards), cards.length]);
        if (result.affectedRows !== cards.length) return res.status(409).json({ error: '分组内容已变化，请刷新后重试' });
        res.json({ sorted: result.affectedRows });
    }));

    router.post('/groups/move', authMiddleware, adminOnly, route(async (req, res) => {
        const { groupId, platformId = null, cards = [], flags = [] } = req.body || {};
        if (!Array.isArray(cards) || !Array.isArray(flags) || !(cards.length + flags.length)
            || cards.length + flags.length > 2000 || !cards.every(validId)
            || !flags.every(flag => typeof flag === 'string' && flag.length > 0 && flag.length <= 160)
            || (platformId !== null && (!validId(platformId) || groupId !== null || flags.length))
            || (groupId !== null && !validId(groupId))) {
            return res.status(400).json({ error: '请选择智能体和目标分组' });
        }
        if (groupId !== null) {
            const [rows] = await pool.query('SELECT id FROM agent_display_groups WHERE id = ?', [groupId]);
            if (!rows.length) return res.status(404).json({ error: '目标分组不存在' });
        }
        if (platformId !== null) {
            const [rows] = await pool.query('SELECT id FROM paas_v2_platforms WHERE id = ?', [platformId]);
            if (!rows.length) return res.status(404).json({ error: '目标平台不存在' });
        }
        // Restore cards to their software platform and unbound entries to Other.
        const results = await pool.batch([
            [`UPDATE competitions SET agent_sort_order = NULL, agent_display_platform_id = ?, agent_group_id = COALESCE(?, CASE WHEN NULLIF(paas_v2_software_unique, '') IS NULL THEN 1 END) WHERE sso_method = 'paasV2'
                AND id IN (SELECT value FROM json_each(?))`, [platformId, groupId, JSON.stringify(cards)]],
            [`UPDATE agent_directory SET group_id = ? WHERE plug_flag IN (SELECT value FROM json_each(?))`,
                [groupId ?? 1, JSON.stringify(flags)]]
        ]);
        res.json({ moved: results.reduce((sum, row) => sum + row.affectedRows, 0) });
    }));
}
