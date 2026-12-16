import { Spinner } from './CompetitionWait';
import SimulationDock from './SimulationDock';
import SimulationJudging from './SimulationJudging';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, Clock3, Flag, Layers3, Monitor, Rocket, Trophy, X } from 'lucide-react';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { api } from '../../utils/api';
import { dateLabel } from './competitionEventDisplay';
import SimulationBoard from './SimulationBoard';
import SimulationManager from './SimulationManager';
import rules from './simulationRules.json';

const ROOT = '/competition-events/simulations';
const icons = [Monitor, Layers3, Rocket, Trophy, Flag];
const numerals = '一二三四五六七八九十'.split('').concat('十一', '十二');

function Overlay({ title, close, children }) {
    const ref = useModalAccessibility(true, close);
    useEffect(() => {
        const old = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = old; };
    }, []);
    return createPortal(<div className="sim-shade">
        <section className="sim" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
            <header className="sim-top"><span><Flag size={19} /> 模拟比赛</span>
                <button aria-label="关闭模拟比赛" onClick={close}><X size={20} /></button>
            </header>
            {children}
        </section>
    </div>, document.body);
}

function countdown(ms) {
    const seconds = Math.ceil(ms / 1000);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(n => String(n).padStart(2, '0')).join(':');
}

// QT100103 module_task_detail has three variants of 注意事项.
function ModuleGuide({ item }) {
    const requirements = useRef(null);
    const notices = useRef(null);
    const variant = Object.keys(rules).find(name => item.title.includes(name) || item.product?.includes(name));
    const lines = rules[variant] ?? rules['财务共享业务处理'];
    function jump(ref) {
        ref.current.focus({ preventScroll: true });
        ref.current.scrollIntoView({ block: 'start' });
    }
    return <div className="sim-guide">
        <nav aria-label="入场说明目录">
            <button type="button" onClick={() => jump(requirements)}>竞赛要求</button>
            <button type="button" onClick={() => jump(notices)}>注意事项</button>
        </nav>
        <div>
            <h4 ref={requirements} tabIndex={-1}>竞赛要求</h4>
            <p><b>竞赛时间（北京时间）</b>　{dateLabel(item.startsAt)} 至 {dateLabel(item.endsAt)}</p>
            <p><b>任务说明</b></p>
            <p>{item.instructions || '请按产品内的任务要求完成比赛。'}</p>
            <h4 ref={notices} tabIndex={-1}>注意事项</h4>
            <div role="list" aria-label="比赛守则">
                {lines.map(line => <p role="listitem" key={line}>{line}</p>)}
            </div>
        </div>
    </div>;
}

function Arena({ race, now, busy, enter, accept, error, showScores }) {
    const [detail, setDetail] = useState(null);
    const panel = useRef(null);
    useLayoutEffect(() => {
        if (panel.current) panel.current.scrollTop = 0;
    }, [detail]);
    const next = Math.min(...race.modules.filter(m => m.startsAt > now).map(m => m.startsAt));
    const active = race.modules.filter(m => m.startsAt <= now && m.endsAt > now);
    const available = m => m && m.competitionId && now >= m.startsAt && now < m.endsAt && race.acceptedAt;
    const selected = race.modules.find(m => m.id === detail);
    const timing = m => !m.competitionId ? '产品已下架' : now >= m.endsAt ? '已结束'
        : now < m.startsAt ? '未开始' : m.enteredAt ? '已进入' : '进行中';
    return <div className="sim-body sim-arena" ref={panel}>
        <div className="sim-heading">
            <div><h2>{race.title}</h2><small>{race.modules.length} 个模块 · 北京时间 · {race.acceptedAt ? '已接受邀请' : '受邀参赛'}</small></div>
            {race.acceptedAt && <button onClick={showScores}><Trophy size={16}/>成绩与排名</button>}
            <strong className="sim-clock"><Clock3 size={17} />{active.length ? active.length + ' 个模块开放中'
                : Number.isFinite(next) ? '距下一场 ' + countdown(next - now) : '比赛已结束'}</strong>
        </div>
        {error && <p role="alert">{error}</p>}
        {!race.acceptedAt && <div className="sim-line sim-accept"><b>接受邀请后，可在规定时间内进入各模块。</b>
            <button className="primary" disabled={busy || (!active.length && !Number.isFinite(next))} onClick={accept}>接受邀请</button></div>}
        {available(selected) ? <article className="sim-panel sim-detail">
            <div className="sim-line"><h3>{selected.title}</h3>
                <button onClick={() => setDetail(null)}><ArrowLeft size={15} />返回模块列表</button></div>
            {selected.product !== selected.title && <small>{selected.product}</small>}
            <ModuleGuide item={selected}/>
            <footer className="sim-line"><b>距本模块结束 {countdown(selected.endsAt - now)}</b>
                <button className="primary" aria-busy={busy} disabled={busy} onClick={() => enter(selected)}>
                    {busy ? <><Spinner/>正在进入…</> : <>{selected.enteredAt ? '继续' : '开始'}<ArrowRight size={16} /></>}</button></footer>
        </article> : <div className="sim-grid">
            {race.modules.map((m, index) => {
                const Icon = icons[index % icons.length];
                return <article key={m.id} className={'sim-card tone-' + index % 3}>
                    <header><span>模块{numerals[index]}</span><h3 title={m.title}>{m.title}</h3></header>
                    <div className="sim-emblem"><Icon size={55} strokeWidth={1.8} /></div>
                    <strong><span title={m.product}>{m.product || '产品不可用'}</span><small>{available(m) ? timing(m) : ''}</small></strong>
                    <p>开始时间　{dateLabel(m.startsAt)}<br />结束时间　{dateLabel(m.endsAt)}</p>
                    <button disabled={!available(m)} onClick={() => setDetail(m.id)}>
                        {available(m) ? '进入模块' : timing(m) === '进行中' ? '请先接受邀请' : timing(m)}</button>
                </article>;
            })}
        </div>}
    </div>;
}

export default function SimulationRaces({ userId, manage, onClose, onEnter, token, dashboardNow }) {
    const [scoreId, setScoreId] = useState(null);
    const [judging, setJudging] = useState(null);
    const [tasks, setTasks] = useState([]);
    const [previous, setPrevious] = useState([]);
    const [races, setRaces] = useState([]);
    const [id, setId] = useState(() => new URLSearchParams(location.search).get('simulation'));
    const [now, setNow] = useState(Date.now);
    const [busy, setBusy] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [error, setError] = useState('');
    const offset = useRef(0);
    const generation = useRef(0);
    const race = races.find(x => x.id === id);
    const refresh = useCallback(async () => {
        const key = ++generation.current;
        try {
            const result = await api.get(ROOT, { retry: 0, fallback: '读取模拟比赛失败' });
            if (key !== generation.current || localStorage.getItem('authToken') !== token) return;
            if (!Array.isArray(result?.races)) return;
            offset.current = result.serverNow - Date.now();
            setNow(result.serverNow);
            setRaces(result.races);
            setTasks(result.judging || []);
            setPrevious(result.history || []);
            setLoaded(true);
        } catch (e) {
            if (key === generation.current && id) setError(e.message);
        }
    }, [token, id]);
    useEffect(() => {
        // Dashboard also advances this clock when the tab becomes visible.
        const invalidate = () => { generation.current++; };
        void refresh();
        return invalidate;
    }, [refresh, dashboardNow]);
    useEffect(() => {
        if (!races.length && !tasks.length) return;
        const timer = setInterval(() => setNow(Date.now() + offset.current), 1000);
        const time = Date.now() + offset.current;
        const times = [...races.flatMap(r => r.modules.flatMap(m => [m.startsAt, m.endsAt])), ...tasks.map(t => t.opensAt)];
        const delay = Math.min(...times.filter(t => t > time)) - time;
        const sync = delay < 2147483000 ? setTimeout(refresh, delay + 150) : null;
        return () => { clearInterval(timer); clearTimeout(sync); };
    }, [races, tasks, refresh]);
    function close() {
        if (busy) return;
        setId(null);
        setError('');
        const url = new URL(location.href);
        url.searchParams.delete('simulation');
        if (url.href !== location.href) history.replaceState(history.state, '', url);
    }
    async function act(module) {
        setBusy(true);
        setError('');
        try {
            if (module) {
                if (!await onEnter(module)) throw new Error('未能打开比赛模块，请检查弹窗设置或稍后重试。');
            } else await api.post(ROOT + '/' + id + '/accept', {}, { retry: 0 });
            await refresh();
        } catch (e) { setError(e.message); }
        finally { setBusy(false); }
    }
    return <>
        <SimulationDock races={races} tasks={tasks} now={now} userId={userId} root={ROOT} refresh={refresh}
            hidden={!!(manage || id || scoreId || judging)} openTask={setJudging}
            openRace={raceId => { setError(''); setId(raceId); }}/>
        {judging && !manage && !id && !scoreId && <SimulationJudging root={ROOT} Overlay={Overlay}
            task={tasks.find(t => t.id === judging.id) || judging} refresh={refresh}
            offset={offset.current} close={() => { setJudging(null); void refresh(); }}/>}
        {previous.length > 0 && <details className="sim-history">
            <summary><Trophy size={17}/>模拟比赛成绩 · 最近 {previous.length} 场</summary>
            {previous.map(item => <button key={item.id} onClick={() => setScoreId(item.id)}>
                <b>{item.title}</b><span>{dateLabel(item.endTime)} · 查看排名 →</span></button>)}
        </details>}
        {scoreId ? <Overlay title="成绩与排名" close={() => setScoreId(null)}>
            <SimulationBoard root={ROOT} id={scoreId} back={() => setScoreId(null)}/>
        </Overlay> : manage ? <SimulationManager Overlay={Overlay} root={ROOT} onClose={onClose} token={token} />
            : id && !race && (loaded || error) ? <Overlay title="模拟比赛" close={close}>
                <div className="sim-body"><div className="sim-empty">
                    <h3>{error || '这场比赛已结束或当前账号未受邀'}</h3>
                    <button onClick={close}>返回产品列表</button>
                </div></div>
            </Overlay> : race && <Overlay title={race.title} close={close}>
                <Arena showScores={() => setScoreId(id)} key={id} race={race} now={now} error={error} busy={busy} accept={() => act()} enter={act} />
            </Overlay>}
    </>;
}
