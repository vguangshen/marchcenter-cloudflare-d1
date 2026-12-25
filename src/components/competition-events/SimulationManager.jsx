import { Spinner, ProductWait } from './CompetitionWait';
import PlayerPicker from './PlayerPicker';
import ProductCatalog from './ProductCatalog';
import ModuleBrief from './ModuleBrief';
import { DEFAULT_NOTES } from './simulationText';
import ModuleLook, { RaceHomePreview } from './ModuleLook';
import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Circle, CircleCheck, Eye, EyeOff, Pencil, Search, Trash2 } from 'lucide-react';
import { confirmAction } from '../../utils/uiFeedback';
import SimulationBoard from './SimulationBoard';
import { api } from '../../utils/api';
import { withStyle } from '../../constants/simulationLook';
import { beijingInstant, dateLabel } from './competitionEventDisplay';

function localTime(timestamp) {
    return new Date(timestamp + 8 * 3600000).toISOString().slice(0, 16);
}

function validationIssue(title, modules, now) {
    if (modules.length < 2) return '请再选择 ' + (2 - modules.length) + ' 个产品';
    if (!title.trim()) return '请填写顶部的比赛名称';
    for (const [index, item] of modules.entries()) {
        const prefix = '模块 ' + (index + 1) + ' · ';
        if (!item.title.trim()) return prefix + '请填写模块名称';
        if (item.card.ssoSelection.mode !== 'auto' && !item.ssoConfigId) return prefix + '请选择免密配置';
        const start = beijingInstant(item.start);
        const end = beijingInstant(item.end);
        if (!Number.isFinite(start) || !Number.isFinite(end)) return prefix + '请填写完整的开始和结束时间';
        if (end <= start) return prefix + '结束时间须晚于开始时间';
        if (end <= now) return prefix + '结束时间已过，请延后结束时间';
        if (end - start > 7 * 86400000) return prefix + '时长不能超过 7 天';
        if (!Number.isInteger(+item.fullScore) || +item.fullScore < 1 || +item.fullScore > 100000) return prefix + '产品满分须为 1 至 100000 的整数';
        if (!Number.isInteger(+item.points) || +item.points < 1 || +item.points > 10000) return prefix + '计入总分须为 1 至 10000 的整数';
    }
    return '';
}

function ModuleTime({ label, value, clockOffset, onChange }) {
    const id = useId();
    function shortcut(addHour) {
        const current = Date.now() + clockOffset;
        const selected = beijingInstant(value);
        const base = Number.isFinite(selected) ? selected : current;
        onChange(localTime(addHour ? base + 3600000 : current));
    }
    return <div className="sim-time-field">
        <div className="sim-time-heading">
            <label htmlFor={id}>{label}</label>
            <button type="button" aria-label={label + '设为现在'} onClick={() => shortcut(false)}>现在</button>
            <button type="button" aria-label={label + '增加1小时'} onClick={() => shortcut(true)}>+1小时</button>
        </div>
        <input id={id} type="datetime-local" value={value} onChange={e => onChange(e.target.value)}/>
    </div>;
}

function ModuleEditor({ item, index, length, clockOffset, change, changeLook, styleAll, move, remove }) {
    const now = Date.now() + clockOffset;
    const selection = item.card.ssoSelection;
    const method = cardMethod(item.card, item.ssoConfigId);
    const agent = item.card.kind === 'agent';
    return <article className="sim-panel sim-module">
        <div className="sim-module-head"><h3><span className="sim-number">{index + 1}</span><span className="sim-ellipsis" title={item.card.title}>{item.card.title}</span>{agent && <span className="sim-agent-tag">智能体</span>}</h3>
            <div className="sim-actions">
                <button aria-label="上移模块" disabled={!index} onClick={() => move(-1)}><ArrowUp size={15}/></button>
                <button aria-label="下移模块" disabled={index === length - 1} onClick={() => move(1)}><ArrowDown size={15}/></button>
                <button aria-label="移除模块" onClick={remove}><Trash2 size={15}/></button>
            </div>
        </div>
        <div className="sim-fields">
            <label className="sim-span-3">模块名称<input value={item.title} maxLength={80} onChange={e => change({ title: e.target.value })}/></label>
            <label>取分类型<select value={item.scoreKind} onChange={e => change({ scoreKind: e.target.value })}>
                <option value="train">实操成绩</option>
                {hasTheory(item.card, method) && <option value="theory">理论成绩</option>}
            </select></label>
            <label>产品满分<input type="number" min="1" max="100000" value={item.fullScore}
                onChange={e => change({ fullScore: e.target.value })}/></label>
            <label>计入总分<input type="number" min="1" max="10000" value={item.points}
                onChange={e => change({ points: e.target.value })}/></label>
            {selection.mode === 'manual' && <label className="sim-span-6">免密配置<select value={item.ssoConfigId || ''} onChange={e => change({ ssoConfigId: Number(e.target.value), scoreKind: 'train' })}>
                <option value="">选择产品对应配置</option>{selection.profiles.map(p => <option key={p.id} value={p.id}>{p.name} · {p.method}</option>)}
            </select></label>}
            <div className="sim-span-3"><ModuleTime label="开始时间" value={item.start} clockOffset={clockOffset} onChange={start => change({ start })}/></div>
            <div className="sim-span-3"><ModuleTime label="结束时间" value={item.end} clockOffset={clockOffset} onChange={end => change({ end })}/></div>
            <ModuleBrief item={item} change={change}/>
        </div>
        <ModuleLook item={item} index={index} length={length} change={changeLook} styleAll={styleAll}/>
        <small className="sim-module-hint">{agent ? '智能体按百分制评分，按产品满分等比换算后折算，无需创建班级和账号。'
            : '按比例折算，例如产品满分 100，计入 40 分，原始成绩 80 计 32 分。'}
            {beijingInstant(item.start) <= now && beijingInstant(item.end) > now &&
                ' 开始时间已到。发布时可确认在准备完成后立即开放，也可修改开始时间。'}</small>
    </article>;
}

function cardMethod(card, ssoConfigId) {
    const { profile, profiles } = card.ssoSelection;
    return profile?.method || profiles?.find(p => p.id === ssoConfigId)?.method;
}
const hasTheory = (card, method) => card.kind !== 'agent' && method !== 'crossBorderCommerce';

const kindName = kind => kind === 'theory' ? '理论' : '实操';

function raceStatus(r, now) {
    if (r.closedAt || r.modules.every(m => m.endsAt <= now)) return ['已结束', 'idle'];
    if (!r.publishedAt) return ['待准备', 'bad'];
    return r.modules.some(m => m.startsAt <= now && m.endsAt > now) ? ['进行中', 'live'] : ['等待开赛', 'wait'];
}

function Progress({ race }) {
    const [query, setQuery] = useState('');
    const players = race.players || [];
    const arrived = players.filter(p => p.acceptedAt).length;
    const entered = players.filter(p => p.entered > 0).length;
    const needle = query.trim().toLowerCase();
    const list = players.filter(p => p.username.toLowerCase().includes(needle));
    return <details className="sim-progress"><summary>进入赛场 {arrived} / {players.length} 人 · 查看入场进度</summary>
        <div className="sim-progress-tools">
            <label className="sim-search sim-search-sm"><Search size={15} aria-hidden="true"/><input type="search" aria-label="搜索参赛账号"
                placeholder="搜索用户名" value={query} onChange={e => setQuery(e.target.value)}/></label>
            <small>已进赛场 {arrived} · 已进模块 {entered} · 未进赛场 {players.length - arrived}</small>
        </div>
        <div className="sim-table sim-compact" tabIndex={0} role="region" aria-label={race.title + ' 入场进度'}><table>
            <thead><tr><th scope="col">用户名</th><th scope="col">赛场状态</th><th scope="col">已签发入口</th></tr></thead>
            <tbody>{list.map(p => <tr key={p.username}><th scope="row">{p.username}</th>
                <td><span className={'sim-chip is-' + (p.acceptedAt ? 'ok' : 'idle')}>{p.acceptedAt ? '已进赛场' : race.publishedAt ? '未进赛场' : '待邀请'}</span></td>
                <td>{p.acceptedAt ? p.entered + ' / ' + race.modules.length : '—'}</td></tr>)}</tbody>
        </table>{!list.length && <p className="sim-table-empty">没有匹配的账号</p>}</div>
    </details>;
}

export default function SimulationManager({ Overlay, root, onClose, token }) {
    const [clockOffset, setClockOffset] = useState(0);
    const now = Date.now() + clockOffset;
    const [scoreId, setScoreId] = useState(null);
    const [previewing, setPreviewing] = useState(false);
    const [history, setHistory] = useState(null);
    const [cards, setCards] = useState(null);
    const [preparing, setPreparing] = useState(null);
    const [title, setTitle] = useState('');
    // The saved race being changed: { id, title }. Null while arranging a new one.
    const [editing, setEditing] = useState(null);
    const [modules, setModules] = useState([]);
    const [players, setPlayers] = useState([]);
    const [query, setQuery] = useState('');
    const [step, setStep] = useState(0);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [revision, setRevision] = useState(0);
    const request = useRef(null);
    const body = useRef(null);
    const manageUrl = root + '?manage=1';
    useEffect(() => {
        const controller = new AbortController();
        const opts = { signal: controller.signal, retry: 0 };
        const fail = e => { if (!controller.signal.aborted) setError(e.message); };
        api.get('/competition-events/cards?simulation=1', opts).then(r => {
            if (!controller.signal.aborted) setCards(r.cards);
        }).catch(e => { if (!controller.signal.aborted) setCards([]); fail(e); });
        api.get(manageUrl, opts).then(r => {
            if (controller.signal.aborted) return;
            if (Number.isFinite(r.serverNow)) setClockOffset(r.serverNow - Date.now());
            setHistory(r.races);
        }).catch(fail);
        return () => controller.abort();
    }, [manageUrl, revision]);
    function navigate(index) {
        setStep(index);
        setMessage('');
        setError('');
        if (body.current) body.current.scrollTop = 0;
    }
    function add(card) {
        const start = beijingInstant(modules.at(-1)?.end) || Math.ceil((now + 900000) / 900000) * 900000;
        setModules([...modules, { card, title: card.title.slice(0, 80), instructions: '', notes: DEFAULT_NOTES, scoreKind: 'train', fullScore: 100, points: 100, start: localTime(start), end: localTime(start + 3600000) }]);
    }
    // An uploaded icon arrives after a pause: change the module as it is by then.
    const changeLook = (id, update) => setModules(list => list.map(m => m.card.id === id ? { ...m, look: update(m.look) } : m));
    const styleAll = style => setModules(list => list.map(m => ({ ...m, look: withStyle(m.look, style) })));
    const issue = validationIssue(title, modules, now);
    const ready = !issue;
    const immediate = modules.filter(m => beijingInstant(m.start) <= now);

    async function run(action, label = '正在保存…') {
        setMessage('');
        setError('');
        setBusy(label);
        try { await action(); }
        catch (e) { setError(e.message); }
        finally { setPreparing(null); setBusy(''); }
    }
    async function reload() {
        const result = await api.get(manageUrl, { retry: 0 });
        setHistory(result.races);
        return result.races;
    }
    async function prepare(race) {
        for (const [i, m] of race.modules.entries()) {
            if (m.readyAt) continue;
            if (localStorage.getItem('authToken') !== token) throw new Error('登录账号已切换');
            setPreparing({ id: m.id, raceId: race.id, product: m.title, agent: !!m.agent, progress: '模块 ' + (i + 1) + '/' + race.modules.length });
            try { await api.post(root + '/' + m.id + '/prepare', {}, { retry: 0, timeoutMs: 100000 }); }
            catch (e) {
                setPreparing(null);
                setBusy('正在更新记录…');
                await reload();
                throw new Error(m.title + ' 准备失败，可重试未完成模块。' + e.message);
            }
            setHistory(list => list.map(r => r.id !== race.id ? r : {
                ...r, modules: r.modules.map(item => item.id === m.id ? { ...item, readyAt: Date.now() } : item)
            }));
        }
        setPreparing(null);
        setBusy('正在更新记录…');
        await reload();
        setMessage('全部模块已就绪，邀请已发送至参赛账号首页。');
    }
    async function publish() {
        const current = Date.now() + clockOffset;
        const problem = validationIssue(title, modules, current);
        if (problem) { navigate(0); throw new Error(problem); }
        const due = modules.filter(m => beijingInstant(m.start) <= current);
        if (due.length && !await confirmAction({
            title: '确认立即开放模块',
            message: due.map(m => '「' + m.title + '」').join('、') + '的开始时间已到。全部模块准备完成后将立即开放这些模块，结束时间保持不变。',
            confirmText: '确认并发布'
        })) return;
        const payload = { title, players: players.map(p => p.id),
            modules: modules.map(({ card, title, instructions, notes, start, end, scoreKind, fullScore, points, ssoConfigId, look }) => ({
                competitionId: card.id, title, instructions, notes, startNow: beijingInstant(start) <= current, scoreKind, fullScore: +fullScore, points: +points, startsAt: beijingInstant(start), endsAt: beijingInstant(end), ssoConfigId, look
            })) };
        let id = editing?.id;
        if (id) await api.put(root + '/' + id, payload, { retry: 0 });
        else {
            const key = JSON.stringify(payload);
            if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
            ({ id } = await api.post(root, { ...payload, id: request.current.id }, { retry: 0 }));
        }
        const race = (await reload()).find(r => r.id === id);
        if (!race) throw new Error('请刷新比赛记录后重试');
        navigate(2);
        clear();
        await prepare(race);
    }
    function clear() {
        setTitle(''); setModules([]); setPlayers([]); setEditing(null); request.current = null;
    }
    const arranging = !!(title.trim() || modules.length || players.length);
    async function edit(race) {
        if (arranging && editing?.id !== race.id && !await confirmAction({ title: '放弃当前编排', confirmText: '放弃并编辑',
            message: '编排页还有未保存的内容，编辑「' + race.title + '」会替换这些内容。' })) return;
        if (arranging && editing?.id === race.id) return navigate(0);
        await run(async () => {
            const [draft, fresh] = await Promise.all([api.get(root + '/' + race.id + '/draft', { retry: 0 }),
                api.get('/competition-events/cards?simulation=1', { retry: 0 })]);
            const known = new Map(fresh.cards.map(card => [card.id, card]));
            const gone = draft.modules.filter(m => !known.has(m.competitionId)).map(m => m.title);
            navigate(0);
            setCards(fresh.cards);
            setEditing({ id: race.id, title: race.title });
            setTitle(draft.title);
            setPlayers(draft.players);
            setModules(draft.modules.filter(m => known.has(m.competitionId)).map(({ competitionId, startsAt, endsAt, ssoConfigId, look, ...m }) => {
                const card = known.get(competitionId);
                const offered = card.ssoSelection.profiles?.some(p => p.id === ssoConfigId);
                // The card may have moved to a platform without a theory score.
                const scoreKind = hasTheory(card, cardMethod(card, ssoConfigId)) ? m.scoreKind : 'train';
                return { ...m, scoreKind, card, start: localTime(startsAt), end: localTime(endsAt), look: look || undefined, ssoConfigId: offered ? ssoConfigId : undefined };
            }));
            setMessage([gone.length && '以下模块的产品已不可用，未载入：' + gone.join('、'),
                draft.disabledPlayers.length && '以下账号已停用，未载入：' + draft.disabledPlayers.join('、')].filter(Boolean).join('。'));
        }, '正在读取比赛编排…');
    }
    async function discard() {
        if (!await confirmAction({ title: '放弃修改', message: '「' + editing.title + '」将保持修改前的内容。', confirmText: '放弃修改' })) return;
        clear();
        navigate(2);
    }
    const close = async () => {
        // Escape reaches both windows: over the editor it only closes the preview.
        if (previewing) return setPreviewing(false);
        if (busy) return;
        if (arranging && !await confirmAction(editing
            ? { title: '放弃修改', message: '关闭后，对「' + editing.title + '」的修改不会保存，比赛仍在比赛记录中。', confirmText: '放弃修改' }
            : { title: '放弃比赛编排', message: '关闭后，尚未发布的模块和邀请名单将丢失。', confirmText: '放弃编排' })) return;
        onClose();
    };
    if (scoreId) return <Overlay title="成绩与排名" close={() => setScoreId(null)}>
        <SimulationBoard root={root} id={scoreId} back={() => setScoreId(null)} />
    </Overlay>;
    const nav = <nav className="sim-nav" aria-label="模拟比赛管理步骤">
        {['编排模块', '邀请选手', '比赛记录'].map((label, i) => <button key={label} disabled={!!busy || (i === 1 && !ready)}
            aria-pressed={step === i} onClick={() => { navigate(i); if (i === 2) setRevision(v => v + 1); }}><i aria-hidden="true">{i + 1}</i>{label}</button>)}
    </nav>;
    const total = modules.reduce((sum, m) => sum + Number(m.points), 0);
    // The preview lies over the editor, which keeps its place and open panels.
    return <><Overlay title="模拟比赛管理" close={close} nav={nav}>
        <div className="sim-body" ref={body}>
            {error && <p role="alert">{error} <button onClick={() => { setError(''); setRevision(v => v + 1); }}>刷新</button></p>}
            {message && <p role="status">{message}</p>}
            {editing && step < 2 && <p className="sim-editing"><span>正在编辑「{editing.title}」，保存后会重新准备有变动的模块。</span>
                <button type="button" disabled={!!busy} onClick={discard}>放弃修改</button></p>}
            {step === 0 && <>
                <div className="sim-titlebar">
                    <label className="sim-title-field">比赛名称<input placeholder="例如：电子商务综合技能模拟赛" value={title} maxLength={80} onChange={e => setTitle(e.target.value)}/></label>
                    <small>北京时间 · 2 至 12 个模块 · 每个模块独立计时，最长 7 天 · 合计 {total || 0} 分</small>
                    <button type="button" disabled={!modules.length} onClick={() => setPreviewing(true)}><Eye size={15} aria-hidden="true"/>预览竞赛首页</button>
                </div>
                <div className="sim-layout">
                    <aside className="sim-panel sim-catalog"><div className="sim-pick-head"><h3>选择产品</h3><small>已选 {modules.length} / 12</small></div>
                        <label className="sim-search sim-search-sm"><Search size={15} aria-hidden="true"/><input aria-label="搜索产品或分类" placeholder="搜索产品或分类" value={query} onChange={e => setQuery(e.target.value)}/></label>
                        <ProductCatalog cards={cards} query={query} modules={modules} add={add}/>
                    </aside>
                    <div className="sim-modules">{!modules.length && <div className="sim-empty"><h3>添加第一个模块</h3><p>选择 2 至 12 个产品，按比赛顺序编排。新增模块默认接续上一场，可单独调整时间。</p></div>}
                        {modules.map((item, i) => <ModuleEditor key={item.card.id} item={item} clockOffset={clockOffset} index={i} length={modules.length}
                            change={patch => setModules(list => list.map(m => m.card.id === item.card.id ? { ...m, ...patch } : m))}
                            changeLook={update => changeLook(item.card.id, update)} styleAll={styleAll}
                            remove={() => setModules(modules.filter(m => m !== item))}
                            move={delta => { const next = [...modules]; next.splice(i, 1); next.splice(i + delta, 0, item); setModules(next); }} />)}
                    </div>
                </div>
            </>}
            {step === 1 && <>
                <div className="sim-titlebar"><div className="sim-bar-title"><h2 title={title}>{title}</h2>
                    <small>{modules.length} 个模块 · 总分 {total} · 北京时间</small></div></div>
                <details className="sim-plan" open><summary>模块安排 · {modules.length}</summary>
                    <ol>{modules.map((m, i) => <li key={m.card.id}><span className="sim-number">{i + 1}</span>
                        <b className="sim-ellipsis" title={m.title}>{m.title}</b><span className="sim-chip is-idle">{kindName(m.scoreKind)} {m.points} 分</span>
                        <small>{beijingInstant(m.start) <= now ? '准备完成后立即开放' : dateLabel(beijingInstant(m.start))} — {dateLabel(beijingInstant(m.end))}</small></li>)}</ol>
                </details>
                <PlayerPicker root={root} selected={players} change={setPlayers}/>
            </>}
            {step === 2 && <>
                <div className="sim-titlebar"><div className="sim-bar-title"><h2>我的比赛</h2>{history && <small>共 {history.length} 场</small>}</div>
                    <button disabled={!!busy} onClick={() => run(reload, '正在刷新记录…')}>{busy === '正在刷新记录…' && <Spinner/>}刷新记录</button></div>
                {!history?.length && <div className="sim-empty">{history ? '还没有创建模拟比赛' : '正在读取…'}</div>}
                {history?.map(r => {
                    const [status, tone] = raceStatus(r, Date.now());
                    const ended = status === '已结束';
                    // Its saved version must not go out, or be closed, while changes to it are open.
                    const changing = editing?.id === r.id;
                    return <article key={r.id} className="sim-panel sim-record">
                        <header className="sim-record-head">
                            <div className="sim-bar-title"><h3><span className="sim-ellipsis" title={r.title}>{r.title}</span><span className={'sim-chip is-' + tone}>{status}</span>
                                {r.publishedAt && r.scoresHidden && <span className="sim-chip is-idle">成绩未公开</span>}</h3>
                                <small>{r.modules.length} 个模块 · {(r.players || []).length} 名受邀账号 · {dateLabel(Math.min(...r.modules.map(m => m.startsAt)))} 起</small></div>
                            <div className="sim-actions">
                                {r.publishedAt && <button className="primary" disabled={!!busy} onClick={() => setScoreId(r.id)}>成绩与排名</button>}
                                {r.publishedAt && <button disabled={!!busy} title={r.scoresHidden ? '学生现在看不到本场成绩与排名' : '学生现在可以查看本场成绩与排名'}
                                    onClick={() => run(async () => {
                                        await api.post(root + '/' + r.id + '/score-visibility', { hidden: !r.scoresHidden }, { retry: 0 });
                                        await reload();
                                    })}>{r.scoresHidden ? <><Eye size={15} aria-hidden="true"/>对学生显示成绩</> : <><EyeOff size={15} aria-hidden="true"/>对学生隐藏成绩</>}</button>}
                                {!ended && !changing && !r.publishedAt && preparing?.raceId !== r.id && <button className="primary" disabled={!!busy} onClick={() => run(() => prepare(r))}>继续准备并邀请</button>}
                                {!r.publishedAt && !r.closedAt && <button disabled={!!busy} onClick={() => edit(r)}><Pencil size={15} aria-hidden="true"/>{changing ? '继续编辑' : '编辑'}</button>}
                                {!ended && !changing && <button disabled={!!busy} onClick={async () => {
                                    if (await confirmAction({ title: '关闭比赛', confirmText: '关闭比赛',
                                        message: '确定关闭「' + r.title + '」？关闭后将停止签发所有模块入口，已进入的产品不会强制退出。' })) {
                                        run(async () => { await api.post(root + '/' + r.id + '/close', {}, { retry: 0 }); await reload(); });
                                    }
                                }}>关闭比赛</button>}
                            </div>
                        </header>
                        <ol className="sim-record-mods">{r.modules.map((m, i) => <li className="sim-line" key={m.id} aria-busy={preparing?.id === m.id}>
                            <span className="sim-record-mark" aria-label={m.readyAt ? '已就绪' : '待准备'}>{preparing?.id === m.id ? <Spinner/> : m.readyAt ? <CircleCheck size={15}/> : <Circle size={15}/>}</span>
                            <span className="sim-record-name"><i>{i + 1}</i><span className="sim-ellipsis" title={m.title}>{m.title}</span>{!!m.agent && <span className="sim-agent-tag">智能体</span>}</span>
                            <small>{dateLabel(m.startsAt)} — {dateLabel(m.endsAt)}</small></li>)}</ol>
                        <div className="sim-record-more">
                            {r.modules.some(m => m.platformClassName) && <details><summary>查看产品班级和教师账号</summary>
                                {r.modules.filter(m => m.platformClassName).map(m => <div className="sim-note" key={m.id}>
                                    <b>{m.title} · {m.readyAt ? '已就绪' : '待准备'}</b>
                                    <p>平台班级　{m.platformClassName}</p>
                                    <p>教师账号　{m.teacherAccountName}</p>
                                </div>)}
                            </details>}
                            <Progress race={r}/>
                        </div>
                    </article>;
                })}
            </>}
        </div>
        <footer className="sim-line">
            {preparing ? <ProductWait key={preparing.id} product={preparing.product} progress={preparing.progress}
                detail={preparing.agent ? '正在检查智能体配置…' : undefined}/> :
            <small role="status">{busy ? <>{step !== 1 && <Spinner/>} {busy}</> : (step === 0 ? '已选 ' + modules.length + ' / 12 · ' + (issue || (immediate.length ? immediate.length + ' 个模块已到开始时间，发布前将请你确认' : '可以邀请选手了'))
                : step === 1 ? (issue || '全部模块准备成功后，选手会在首页收到邀请。') : '入场进度仅代表已签发入口，不代表完成比赛。')}</small>}
            {step === 0 && <button className="primary" disabled={!ready} onClick={() => navigate(1)}>下一步 · 邀请选手</button>}
            {step === 1 && <button className="primary" disabled={!!busy || !ready || !players.length} aria-busy={!!busy} onClick={() => run(publish)}>{busy ? <><Spinner/>正在发布…</> : (editing ? '保存并邀请 ' : '发布并邀请 ') + players.length + ' 人'}</button>}
            {step === 2 && <button className="primary" disabled={!!busy} aria-busy={!!preparing} onClick={() => navigate(0)}>{preparing ? <><Spinner/>正在准备…</> : editing ? '返回编辑' : '编排比赛'}</button>}
        </footer>
    </Overlay>
    {previewing && <Overlay title="竞赛首页预览" close={() => setPreviewing(false)}>
        <RaceHomePreview title={title} modules={modules} back={() => setPreviewing(false)}/>
    </Overlay>}</>;
}
