import { assignJudges, judgeInbox, judgeSheet, submitJudging } from '../services/simulationJudges.js';
import { scoreHistory, scoreBoard, refreshScores } from '../services/simulationScores.js';
import { acceptRace, closeRace, extendModule, setScoresHidden, createRace, findPlayers, listRaces, lookupPlayers, prepareModule, readDraft, updateRace } from '../services/simulationRaces.js';
import express from '../compat/express.js';
import { authMiddleware } from '../middleware/auth.js';
import { isCompetitionEventId, readRaceCards } from '../services/competitionEvents.js';
import { canOrganiseRaces } from '../utils/roleAccess.js';

const router = express.Router();

function requestError(status, message) {
    return Object.assign(new Error(message), { status });
}

function endpoint(fallback, handler) {
    return async (req, res) => {
        try {
            await handler(req, res);
        } catch (error) {
            const failure = error.platformFailure;
            if (failure) {
                // The full platform answer is for the system log only.
                req.systemLog = { message: failure.title, details: { failure } };
                return res.status(error.status).json({ error: error.message, cause: failure.cause, side: failure.side });
            }
            if ([502, 504].includes(error.status) || (error.status >= 400 && error.status < 500)) {
                return res.status(error.status).json({ error: error.message });
            }
            console.error(fallback, error);
            return res.status(500).json({ error: fallback });
        }
    };
}

function eventId(req) {
    if (!isCompetitionEventId(req.params.id)) throw requestError(404, '比赛不存在或已关闭');
    return req.params.id;
}

router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
});
router.use(authMiddleware);

router.get('/simulations', endpoint('读取模拟比赛失败', async (req, res) => {
    const manage = req.query.manage === '1';
    const [current, history, judging] = await Promise.all([listRaces(req.user, manage, String(req.query.arena || '')), manage ? null : scoreHistory(req.user), manage ? null : judgeInbox(req.user)]);
    res.json({ ...current, judging: judging || [], history: history?.races || [] });
}));
router.post('/simulations/:id/judges', endpoint('邀请评委失败', async (req, res) => {
    res.json(await assignJudges(req.user, eventId(req), req.body));
}));
router.get('/simulations/:id/judging', endpoint('读取评分表失败', async (req, res) => {
    res.json(await judgeSheet(req.user, eventId(req)));
}));
router.post('/simulations/:id/judging', endpoint('提交评分失败', async (req, res) => {
    res.json(await submitJudging(req.user, eventId(req), req.body));
}));
router.get('/simulations/:id/scores', endpoint('读取成绩失败', async (req, res) => {
    res.json(await scoreBoard(req.user, eventId(req)));
}));
router.post('/simulations/:id/scores', endpoint('刷新成绩失败', async (req, res) => {
    res.json(await refreshScores(req.user, eventId(req), req.raw?.signal));
}));
router.get('/simulations/players', endpoint('读取邀请名单失败', async (req, res) => {
    res.json(await findPlayers(req.user, req.query.q ?? ''));
}));
router.post('/simulations/players/lookup', endpoint('读取邀请名单失败', async (req, res) => {
    res.json(await lookupPlayers(req.user, req.body));
}));
router.post('/simulations', endpoint('创建模拟比赛失败', async (req, res) => {
    res.status(201).json(await createRace(req.user, req.body));
}));
router.get('/simulations/:id/draft', endpoint('读取比赛编排失败', async (req, res) => {
    res.json(await readDraft(req.user, eventId(req)));
}));
router.put('/simulations/:id', endpoint('保存比赛修改失败', async (req, res) => {
    res.json(await updateRace(req.user, eventId(req), req.body));
}));
router.post('/simulations/:id/prepare', endpoint('准备比赛模块失败', async (req, res) => {
    res.json(await prepareModule(req.user, eventId(req), req.raw?.signal));
}));
router.post('/simulations/:id/extend', endpoint('延长时间失败', async (req, res) => {
    res.json(await extendModule(req.user, eventId(req), req.body, req.raw?.signal));
}));
router.post('/simulations/:id/accept', endpoint('接受邀请失败', async (req, res) => {
    res.json(await acceptRace(req.user, eventId(req)));
}));
router.post('/simulations/:id/score-visibility', endpoint('设置成绩可见失败', async (req, res) => {
    res.json(await setScoresHidden(req.user, eventId(req), req.body?.hidden));
}));
router.post('/simulations/:id/close', endpoint('关闭比赛失败', async (req, res) => {
    res.json(await closeRace(req.user, eventId(req)));
}));

router.get('/cards', endpoint('读取竞赛卡片失败', async (req, res) => {
    if (!canOrganiseRaces(req.user)) throw requestError(403, '仅管理员可管理模拟比赛');
    res.json({ cards: await readRaceCards(req.user) });
}));

export default router;
