import { Spinner, ProductWait } from './CompetitionWait';
import PlayerPicker from './PlayerPicker';
import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, Search, Trash2 } from 'lucide-react';
import { confirmAction } from '../../utils/uiFeedback';
import SimulationBoard from './SimulationBoard';
import { api } from '../../utils/api';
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

function ModuleEditor({ item, index, length, clockOffset, change, move, remove }) {
    const now = Date.now() + clockOffset;
    const selection = item.card.ssoSelection;
    const method = selection.profile?.method || selection.profiles?.find(p => p.id === item.ssoConfigId)?.method;
    const agent = item.card.kind === 'agent';
    return <article className="sim-panel">
        <div className="sim-line"><h3><span className="sim-number">{index + 1}</span>{item.card.title}{agent && <span className="sim-agent-tag">智能体</span>}</h3>
            <div className="sim-actions">
                <button aria-label="上移模块" disabled={!index} onClick={() => move(-1)}><ArrowUp size={16}/></button>
                <button aria-label="下移模块" disabled={index === length - 1} onClick={() => move(1)}><ArrowDown size={16}/></button>
                <button aria-label="移除模块" onClick={remove}><Trash2 size={16}/></button>
            </div>
        </div>
        <label>模块名称<input value={item.title} maxLength={80} onChange={e => change({ title: e.target.value })}/></label>
        {selection.mode === 'manual' && <label>免密配置<select value={item.ssoConfigId || ''} onChange={e => change({ ssoConfigId: Number(e.target.value), scoreKind: 'train' })}>
            <option value="">选择产品对应配置</option>{selection.profiles.map(p => <option key={p.id} value={p.id}>{p.name} · {p.method}</option>)}
        </select></label>}
        <div className="sim-times">
            <ModuleTime label="开始时间" value={item.start} clockOffset={clockOffset} onChange={start => change({ start })}/>
            <ModuleTime label="结束时间" value={item.end} clockOffset={clockOffset} onChange={end => change({ end })}/>
        </div>
        {beijingInstant(item.start) <= now && beijingInstant(item.end) > now &&
            <small>开始时间已到。发布时可确认在准备完成后立即开放，也可修改开始时间。</small>}
        <div className="sim-score-settings">
            <label>取分类型<select value={item.scoreKind} onChange={e => change({ scoreKind: e.target.value })}>
                <option value="train">实操成绩</option>
                {!agent && method !== 'crossBorderCommerce' && <option value="theory">理论成绩</option>}
            </select></label>
            <label>产品满分<input type="number" min="1" max="100000" value={item.fullScore}
                onChange={e => change({ fullScore: e.target.value })}/></label>
            <label>计入总分<input type="number" min="1" max="10000" value={item.points}
                onChange={e => change({ points: e.target.value })}/></label>
        </div>
        <small>{agent ? '智能体按百分制评分，按产品满分等比换算后折算，无需创建班级和账号。'
            : '按比例折算，例如产品满分 100，计入 40 分，原始成绩 80 计 32 分。'}</small>
        <label>任务说明<textarea rows={2} placeholder="开赛后选手可见，可填写任务目标、操作要求和提交方式" maxLength={3000}
            value={item.instructions} onChange={e => change({ instructions: e.target.value })}/></label>
    </article>;
}

export default function SimulationManager({ Overlay, root, onClose, token }) {
    const [clockOffset, setClockOffset] = useState(0);
    const now = Date.now() + clockOffset;
    const [scoreId, setScoreId] = useState(null);
    const [history, setHistory] = useState(null);
    const [cards, setCards] = useState(null);
    const [preparing, setPreparing] = useState(null);
    const [title, setTitle] = useState('');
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
        setModules([...modules, { card, title: card.title.slice(0, 80), instructions: '', scoreKind: 'train', fullScore: 100, points: 100, start: localTime(start), end: localTime(start + 3600000) }]);
    }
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
            modules: modules.map(({ card, title, instructions, start, end, scoreKind, fullScore, points, ssoConfigId }) => ({
                competitionId: card.id, title, instructions, startNow: beijingInstant(start) <= current, scoreKind, fullScore: +fullScore, points: +points, startsAt: beijingInstant(start), endsAt: beijingInstant(end), ssoConfigId
            })) };
        const key = JSON.stringify(payload);
        if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
        const { id } = await api.post(root, { ...payload, id: request.current.id }, { retry: 0 });
        const race = (await reload()).find(r => r.id === id);
        if (!race) throw new Error('请刷新比赛记录后重试');
        navigate(2);
        setTitle(''); setModules([]); setPlayers([]); request.current = null;
        await prepare(race);
    }
    const close = async () => {
        if (busy) return;
        if ((title.trim() || modules.length || players.length) && !await confirmAction({
            title: '放弃比赛编排', message: '关闭后，尚未发布的模块和邀请名单将丢失。', confirmText: '放弃编排'
        })) return;
        onClose();
    };
    if (scoreId) return <Overlay title="成绩与排名" close={() => setScoreId(null)}>
        <SimulationBoard root={root} id={scoreId} back={() => setScoreId(null)} />
    </Overlay>;
    return <Overlay title="模拟比赛管理" close={close}>
        <div className="sim-nav">
            {['编排模块', '邀请选手', '比赛记录'].map((label, i) => <button key={label} disabled={!!busy || (i === 1 && !ready)}
                aria-pressed={step === i} onClick={() => { navigate(i); if (i === 2) setRevision(v => v + 1); }}>{label}</button>)}
        </div>
        <div className="sim-body" ref={body}>
            {error && <p role="alert">{error} <button onClick={() => { setError(''); setRevision(v => v + 1); }}>刷新</button></p>}
            {message && <p role="status">{message}</p>}
            {step === 0 && <>
                <div className="sim-heading"><h2>编排模拟比赛</h2><small>北京时间 · 每个模块独立计时，最长 7 天</small></div>
                <label>比赛名称<input placeholder="例如：电子商务综合技能模拟赛" value={title} maxLength={80} onChange={e => setTitle(e.target.value)}/></label>
                <div className="sim-layout">
                    <aside className="sim-panel"><h3>选择产品</h3>
                        <label className="sim-search"><Search size={16}/><input placeholder="搜索产品或分类" value={query} onChange={e => setQuery(e.target.value)}/></label>
                        <div className="sim-products">
                            {!cards && <p role="status" className="competition-event-empty"><Spinner/>正在加载产品…</p>}
                            {cards?.filter(c => [c.title, c.category, c.agentGroupTitle, c.kind === 'agent' && '智能体'].filter(Boolean).join(' ')
                                .toLowerCase().includes(query.trim().toLowerCase())).map(c => {
                                const added = modules.some(m => m.card.id === c.id);
                                return <button key={c.id} disabled={added || modules.length >= 12} onClick={() => add(c)}>
                                    <span>{c.title}{c.kind === 'agent' && <span className="sim-agent-tag">智能体</span>}
                                        <small>{c.kind === 'agent' ? c.agentGroupTitle : c.category}</small></span>{added ? <Check size={16}/> : <Plus size={16}/>}</button>;
                            })}
                        </div>
                    </aside>
                    <div>{!modules.length && <div className="sim-empty"><h3>添加第一个模块</h3><p>选择 2 至 12 个产品，按比赛顺序编排。新增模块默认接续上一场，可单独调整时间。</p></div>}
                        {modules.map((item, i) => <ModuleEditor key={item.card.id} item={item} clockOffset={clockOffset} index={i} length={modules.length}
                            change={patch => setModules(modules.map(m => m === item ? { ...m, ...patch } : m))}
                            remove={() => setModules(modules.filter(m => m !== item))}
                            move={delta => { const next = [...modules]; next.splice(i, 1); next.splice(i + delta, 0, item); setModules(next); }} />)}
                    </div>
                </div>
            </>}
            {step === 1 && <>
                <div className="sim-heading"><h2>{title}</h2><small>{modules.length} 个模块 · 总分 {modules.reduce((sum, m) => sum + Number(m.points), 0)} · 北京时间</small></div>
                {modules.map(m => <div className="sim-line" key={m.card.id}><b>{m.title} · {m.scoreKind === 'theory' ? '理论' : '实操'} {m.points} 分</b><small>{beijingInstant(m.start) <= now ? '准备完成后立即开放' : dateLabel(beijingInstant(m.start))} — {dateLabel(beijingInstant(m.end))}</small></div>)}
                <PlayerPicker root={root} selected={players} change={setPlayers}/>
            </>}
            {step === 2 && <>
                <div className="sim-heading"><h2>我的比赛</h2><button disabled={!!busy} onClick={() => run(reload, '正在刷新记录…')}>{busy === '正在刷新记录…' && <Spinner/>}刷新记录</button></div>
                {!history?.length && <div className="sim-empty">{history ? '还没有创建模拟比赛' : '正在读取…'}</div>}
                {history?.map(r => {
                    const ended = r.closedAt || r.modules.every(m => m.endsAt <= Date.now());
                    return <article key={r.id} className="sim-panel">
                        <div className="sim-line"><h3>{r.title}</h3><b>{ended ? '已结束' : !r.publishedAt ? '待准备' :
                            r.modules.some(m => m.startsAt <= Date.now() && m.endsAt > Date.now()) ? '进行中' : '等待开赛'}</b></div>
                        {r.modules.map(m => <div className="sim-line" key={m.id} aria-busy={preparing?.id === m.id}><span>{preparing?.id === m.id ? <Spinner/> : m.readyAt ? '✓' : '○'} {m.title}{!!m.agent && <span className="sim-agent-tag">智能体</span>}</span>
                            <small>{dateLabel(m.startsAt)} — {dateLabel(m.endsAt)}</small></div>)}
                        {r.modules.some(m => m.platformClassName) && <details><summary>查看产品班级和教师账号</summary>
                            {r.modules.filter(m => m.platformClassName).map(m => <div className="sim-note" key={m.id}>
                                <b>{m.title} · {m.readyAt ? '已就绪' : '待准备'}</b>
                                <p>平台班级　{m.platformClassName}</p>
                                <p>教师账号　{m.teacherAccountName}</p>
                            </div>)}
                        </details>}
                        <details><summary>接受邀请 {r.players.filter(p => p.acceptedAt).length} / {r.players.length} 人 · 查看入场进度</summary>
                            {r.players.map(p => <div className="sim-line" key={p.username}><b>{p.username}</b>
                                <span>{p.acceptedAt ? '已签发 ' + p.entered + ' 个模块入口' : r.publishedAt ? '待接受' : '待邀请'}</span></div>)}
                        </details>
                        {r.publishedAt && <button className="primary" disabled={!!busy} onClick={() => setScoreId(r.id)}>成绩与排名</button>}
                        {!ended && <div className="sim-actions">
                            {!r.publishedAt && preparing?.raceId !== r.id && <button className="primary" disabled={!!busy} onClick={() => run(() => prepare(r))}>继续准备并邀请</button>}
                            <button disabled={!!busy} onClick={async () => {
                                if (await confirmAction({ title: '关闭比赛', confirmText: '关闭比赛',
                                    message: '确定关闭「' + r.title + '」？关闭后将停止签发所有模块入口，已进入的产品不会强制退出。' })) {
                                    run(async () => { await api.post(root + '/' + r.id + '/close', {}, { retry: 0 }); await reload(); });
                                }
                            }}>关闭比赛</button>
                        </div>}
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
            {step === 1 && <button className="primary" disabled={!!busy || !ready || !players.length} aria-busy={!!busy} onClick={() => run(publish)}>{busy ? <><Spinner/>正在发布…</> : '发布并邀请 ' + players.length + ' 人'}</button>}
            {step === 2 && <button className="primary" disabled={!!busy} aria-busy={!!preparing} onClick={() => navigate(0)}>{preparing ? <><Spinner/>正在准备…</> : '编排比赛'}</button>}
        </footer>
    </Overlay>;
}
