import express from '../compat/express.js';
import { adminOnly, authMiddleware } from '../middleware/auth.js';
import {
    deleteResolvedSystemLogs, LOG_CATEGORIES, LOG_LEVELS, listSystemLogs, resolveSystemLogs, summarizeSystemLogs
} from '../services/systemLogs.js';

// 日志管理: only the super administrator reads or clears the backend log.
const router = express.Router();
router.use(authMiddleware, adminOnly);

const filtersFrom = source => ({
    level: source?.level, category: source?.category, status: source?.status, q: source?.q
});

router.get('/', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const [page, summary] = await Promise.all([
            listSystemLogs({ ...filtersFrom(req.query), page: req.query.page, pageSize: req.query.pageSize }),
            summarizeSystemLogs()
        ]);
        return res.json({
            ...page,
            summary,
            levels: LOG_LEVELS,
            categories: Object.entries(LOG_CATEGORIES).map(([id, label]) => ({ id, label }))
        });
    } catch (error) {
        return res.status(500).json({ error: error.message || '日志读取失败' });
    }
});

router.get('/summary', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try { return res.json(await summarizeSystemLogs()); }
    catch (error) { return res.status(500).json({ error: error.message || '日志统计读取失败' }); }
});

router.post('/resolve', async (req, res) => {
    try {
        const all = req.body?.all === true;
        if (!all && !Array.isArray(req.body?.ids)) return res.status(400).json({ error: '请选择要处理的日志' });
        const count = await resolveSystemLogs({ ids: req.body?.ids, all, filters: filtersFrom(req.body?.filters) }, req.user);
        return res.json({ success: true, count });
    } catch (error) {
        return res.status(500).json({ error: error.message || '标记日志失败' });
    }
});

router.delete('/resolved', async (_req, res) => {
    try { return res.json({ success: true, count: await deleteResolvedSystemLogs() }); }
    catch (error) { return res.status(500).json({ error: error.message || '清理日志失败' }); }
});

export default router;
