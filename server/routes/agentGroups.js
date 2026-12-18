import pool from '../config/db.js';
import { authMiddleware, adminOnly } from '../middleware/auth.js';

const validId = value => Number.isSafeInteger(value) && value > 0;
const route = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
        if (/unique constraint failed/i.test(error.message)) return res.status(409).json({ error: '分组名称已存在' });
        console.error('agent groups', error.message);
        res.status(500).json({ error: '智能体分组操作失败' });
    }
};

export function registerAgentGroups(router) {
    router.get('/groups', authMiddleware, adminOnly, route(async (_req, res) => {
        const [[groups], [entries]] = await Promise.all([
            pool.query('SELECT id, title FROM agent_display_groups ORDER BY id = 1, id'),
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
        if (id) {
            const [result] = await pool.query('UPDATE agent_display_groups SET title = ? WHERE id = ?', [name, id]);
            if (!result.affectedRows) return res.status(404).json({ error: '分组不存在' });
            return res.json({ id, title: name });
        }
        const [result] = await pool.query('INSERT INTO agent_display_groups (title) VALUES (?)', [name]);
        res.json({ id: result.insertId, title: name });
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
