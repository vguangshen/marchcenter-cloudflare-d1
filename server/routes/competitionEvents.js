import { assignJudges, judgeInbox, judgeSheet, submitJudging } from '../services/simulationJudges.js';
import { scoreHistory, scoreBoard, refreshScores } from '../services/simulationScores.js';
import { acceptRace, closeRace, setScoresHidden, createRace, findPlayers, listRaces, lookupPlayers, prepareModule, readDraft, updateRace } from '../services/simulationRaces.js';
import express from '../compat/express.js';
import { authMiddleware } from '../middleware/auth.js';
import {
    canManageCompetitionEvents,
    closeCompetitionEvent,
    createCompetitionEvent,
    isCompetitionEventId,
    markTeacherCompetitionEventSeen,
    prepareCompetitionEvent,
    readCompetitionEventCards,
    readEventParticipants,
    readManagedCompetitionHistory,
    readTeacherCompetitionEvents,
    searchCompetitionEventTeachers
} from '../services/competitionEvents.js';
import { ROLES } from '../utils/roleAccess.js';

const router = express.Router();
const MAX_TEACHERS = 100;
const MAX_DURATION_HOURS = 168;
const INPUT_FIELDS = new Set(['competitionId', 'title', 'className', 'teacherIds', 'durationHours', 'requestId', 'ssoConfigId', 'startsAt', 'endsAt']);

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

function positiveId(value) {
    return Number.isSafeInteger(value) && value > 0;
}

function eventId(req) {
    if (!isCompetitionEventId(req.params.id)) throw requestError(404, '竞赛通知不存在或已失效');
    return req.params.id;
}

const EVENT_STATUSES = new Set(['open', 'scheduled', 'expired', 'closed', 'failed', 'preparing', 'inactive']);

function dateFilter(value) {
    if (!value) return null;
    const day = Date.parse(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== value) {
        throw requestError(400, '请使用有效的年月日筛选');
    }
    return day - 8 * 3_600_000;
}

function historyFilters(query) {
    const className = (query.className ?? '').trim();
    const status = query.status || null;
    if (className.length > 60 || (status && !EVENT_STATUSES.has(status))) throw requestError(400, '竞赛筛选条件无效');
    const from = dateFilter(query.from);
    const end = dateFilter(query.to);
    if (from != null && end != null && from > end) throw requestError(400, '开始日期不能晚于结束日期');
    let cursor;
    if (query.cursor) {
        const [time, id, ...rest] = query.cursor.split('.');
        if (!/^\d+$/.test(time) || !Number.isSafeInteger(Number(time)) || !isCompetitionEventId(id) || rest.length) {
            throw requestError(400, '竞赛分页标记无效');
        }
        cursor = { createdAt: Number(time), id };
    }
    return { className, status, from, until: end == null ? null : end + 86_400_000, cursor };
}

function parseEvent(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !INPUT_FIELDS.has(key))) {
        throw requestError(400, '竞赛配置格式不正确');
    }
    const { competitionId, teacherIds, className, durationHours = 24, title = '', requestId = null, ssoConfigId = null } = input;
    if (!positiveId(competitionId)) throw requestError(400, '请选择有效的竞赛卡片');
    if (!Array.isArray(teacherIds) || !teacherIds.length || teacherIds.length > MAX_TEACHERS
        || !teacherIds.every(positiveId) || new Set(teacherIds).size !== teacherIds.length) {
        throw requestError(400, `请选择 1 至 ${MAX_TEACHERS} 个不同的教师账号`);
    }
    if (!positiveId(durationHours) || durationHours > MAX_DURATION_HOURS) {
        throw requestError(400, `开放时长须为 1 至 ${MAX_DURATION_HOURS} 小时`);
    }
    if (typeof title !== 'string' || title.trim().length > 120 || /[\0\r\n]/.test(title)) {
        throw requestError(400, '竞赛名称不能超过 120 个字符且须为单行');
    }
    if (typeof className !== 'string' || !className.trim() || className.trim().length > 60 || /[\0\r\n]/.test(className)) {
        throw requestError(400, '请填写 1 至 60 个字符的班级名称');
    }
    if (requestId !== null && !isCompetitionEventId(requestId)) throw requestError(400, '提交编号格式不正确');
    if (ssoConfigId !== null && !positiveId(ssoConfigId)) throw requestError(400, '请选择有效的系统免密配置');
    const { startsAt, endsAt } = input;
    if (startsAt !== undefined || endsAt !== undefined) {
        if (!positiveId(startsAt) || !positiveId(endsAt) || endsAt > 8.64e15 || endsAt <= startsAt
            || endsAt - startsAt > MAX_DURATION_HOURS * 3_600_000) {
            throw requestError(400, '预约开始和截止时间须有效，时长最长为七天');
        }
    }
    return { competitionId, teacherIds, startsAt, endsAt, durationHours: startsAt == null ? durationHours : Math.ceil((endsAt - startsAt) / 3_600_000),
        title: title.trim(), className: className.trim(), requestId, ssoConfigId };
}

function managerOnly(req, res, next) {
    if (!canManageCompetitionEvents(req.user)) return res.status(403).json({ error: '需要竞赛管理权限' });
    next();
}

function teacherOnly(req, res, next) {
    if (req.user.role !== ROLES.TEACHER) return res.status(403).json({ error: '仅限教师查看受邀竞赛' });
    next();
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
router.post('/simulations/:id/accept', endpoint('接受邀请失败', async (req, res) => {
    res.json(await acceptRace(req.user, eventId(req)));
}));
router.post('/simulations/:id/score-visibility', endpoint('设置成绩可见失败', async (req, res) => {
    res.json(await setScoresHidden(req.user, eventId(req), req.body?.hidden));
}));
router.post('/simulations/:id/close', endpoint('关闭比赛失败', async (req, res) => {
    res.json(await closeRace(req.user, eventId(req)));
}));

router.get('/cards', managerOnly, endpoint('读取竞赛卡片失败', async (req, res) => {
    // ?simulation=1 adds the agent task cards a super administrator's race may use.
    res.json({ cards: await readCompetitionEventCards(req.user, { simulation: req.query.simulation === '1' }) });
}));

router.get('/teachers', managerOnly, endpoint('读取教师账号失败', async (req, res) => {
    const query = (req.query.q ?? '').trim();
    const page = Number(req.query.page ?? 1);
    if (query.length > 120 || query.includes('\0')) throw requestError(400, '教师搜索内容不正确');
    if (!positiveId(page)) throw requestError(400, '教师列表页码不正确');
    res.json(await searchCompetitionEventTeachers(query, page, req.user));
}));

router.get('/manage', managerOnly, endpoint('读取已开启竞赛失败', async (req, res) => {
    res.json(await readManagedCompetitionHistory(req.user, historyFilters(req.query)));
}));

router.get('/:id/participants', managerOnly, endpoint('读取参赛进度失败', async (req, res) => {
    const participants = await readEventParticipants(req.user, eventId(req));
    if (!participants) throw requestError(404, '竞赛不存在或你没有管理权限');
    res.json({ participants });
}));

router.post('/', managerOnly, endpoint('开启竞赛失败', async (req, res) => {
    const event = await createCompetitionEvent(req.user, parseEvent(req.body), req.raw?.signal);
    if (!event) throw requestError(409, '竞赛卡片或教师账号已发生变化，请刷新后重新选择');
    res.status(201).json({ event });
}));

router.post('/:id/prepare', managerOnly, endpoint('准备竞赛班级失败', async (req, res) => {
    const event = await prepareCompetitionEvent(req.user, eventId(req), req.raw?.signal);
    if (!event) throw requestError(404, '竞赛不存在或你没有管理权限');
    res.json({ event });
}));

router.post('/:id/close', managerOnly, endpoint('关闭竞赛失败', async (req, res) => {
    const event = await closeCompetitionEvent(req.user, eventId(req));
    if (!event) throw requestError(404, '竞赛不存在或你没有管理权限');
    res.json({ event });
}));

router.get('/mine', teacherOnly, endpoint('读取竞赛通知失败', async (req, res) => {
    const serverNow = Date.now();
    res.json({ events: await readTeacherCompetitionEvents(req.user, serverNow), serverNow });
}));

router.post('/:id/seen', teacherOnly, endpoint('更新竞赛通知失败', async (req, res) => {
    const event = await markTeacherCompetitionEventSeen(req.user, eventId(req));
    if (!event) throw requestError(404, '竞赛通知不存在或已失效');
    res.json({ event });
}));

export default router;
