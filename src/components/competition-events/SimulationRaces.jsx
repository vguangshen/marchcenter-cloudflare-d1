import SimulationDock from './SimulationDock';
import SimulationJudging from './SimulationJudging';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronLeft, CircleCheck, CircleX, Flag, Loader2, Power, Trophy, UserRound, X } from 'lucide-react';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { api } from '../../utils/api';
import { DEFAULT_SITE_CONFIG } from '../../constants/config';
import BrandLogo, { brandLogoHasTile } from '../branding/BrandLogo';
import BrandName from '../branding/BrandName';
import { dateLabel } from './competitionEventDisplay';
import SimulationBoard from './SimulationBoard';
import SimulationManager from './SimulationManager';
import rules from './simulationRules.json';

const ROOT = '/competition-events/simulations';
const numerals = '一二三四五六七八九十'.split('').concat('十一', '十二');
// Icons and colours of the original student/index.jsp (static/images/soft-img, colors[index % 3]).
const icons = ['03', '05', '18', '06', '16', '17', '09', '10'].map(n => '/simulation/icons/icon-' + n + '.png');
const tones = [['#93cafb', '#50aaf9'], ['#cab8e7', '#a98cd9'], ['#79dce8', '#26c6da']]
    .map(([end, start]) => `linear-gradient(to right bottom, ${end}, ${start})`);
const beijing = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

function Overlay({ title, close, children }) {
    const ref = useModalAccessibility(true, close);
    useBodyLock();
    return createPortal(<div className="sim-shade">
        <section className="sim" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
            <header className="sim-top"><span><Flag size={19} /> 模拟比赛</span>
                <button aria-label="关闭模拟比赛" onClick={close}><X size={20} /></button>
            </header>
            {children}
        </section>
    </div>, document.body);
}

function useBodyLock() {
    useEffect(() => {
        const old = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = old; };
    }, []);
}

function fullTime(value) {
    const date = new Date(value);
    if (!value || !Number.isFinite(date.getTime())) return '—';
    const part = Object.fromEntries(beijing.formatToParts(date).map(p => [p.type, p.value]));
    return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}:${part.second}`;
}

function countdown(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(n => String(n).padStart(2, '0')).join(':');
}

function brandName(config) {
    const name = config.loginBrandName;
    if (typeof name === 'string' && name.trim()) return name;
    const title = config.loginTitle;
    return (typeof title === 'object' ? title?.text : title) || DEFAULT_SITE_CONFIG.loginBrandName;
}

function Brand({ siteConfig }) {
    const config = siteConfig || DEFAULT_SITE_CONFIG;
    const tile = brandLogoHasTile(config);
    return <span className="sim-race-brand">
        <span className={'sim-race-brand-mark' + (tile ? ' has-tile' : '')}>
            <BrandLogo type={config.navbarLogoType || config.loginLogoType || 'Trophy'}
                url={config.navbarLogoUrl || config.customLogoUrl}
                className="sim-race-brand-icon" imageClassName="sim-race-brand-image"/>
        </span>
        <span className="sim-race-brand-name"><BrandName name={brandName(config)} imageUrl={config.loginBrandImageUrl} onDark/></span>
    </span>;
}

// Element UI el-dropdown with the el-avatar trigger of the original header.
function UserMenu({ username, onScores, close }) {
    const [open, setOpen] = useState(false);
    const root = useRef(null);
    useEffect(() => {
        if (!open) return undefined;
        const away = event => { if (!root.current?.contains(event.target)) setOpen(false); };
        document.addEventListener('pointerdown', away);
        return () => document.removeEventListener('pointerdown', away);
    }, [open]);
    function keys(event) {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        setOpen(false);
        root.current.querySelector('button')?.focus();
    }
    // A disclosure, like Element's click dropdown: Tab away or Escape closes it.
    const leave = event => { if (open && !root.current?.contains(event.relatedTarget)) setOpen(false); };
    return <div className="sim-race-user" ref={root} onKeyDown={keys} onBlur={leave}>
        <button type="button" className="sim-race-user-trigger" aria-expanded={open} aria-controls="sim-race-user-menu"
            title={username} onClick={() => setOpen(value => !value)}>
            <span className="sim-race-avatar" aria-hidden="true"><UserRound size={16} fill="currentColor" strokeWidth={1.5}/></span>
            <span className="sim-race-username">{username || '用户'}</span>
            <ChevronDown size={20} strokeWidth={1.5} aria-hidden="true"/>
        </button>
        {open && <ul className="sim-race-menu" id="sim-race-user-menu">
            {onScores && <li><button type="button" onClick={() => { setOpen(false); onScores(); }}>
                <Trophy size={14} aria-hidden="true"/>成绩与排名</button></li>}
            <li><button type="button" aria-label="关闭模拟比赛" onClick={close}>
                <Power size={14} aria-hidden="true"/>返回 MCGo</button></li>
        </ul>}
    </div>;
}

// Element UI $message with the white style of element-custom.css.
function Message({ message, done }) {
    useEffect(() => {
        if (!message) return undefined;
        const timer = setTimeout(done, 3000);
        return () => clearTimeout(timer);
    }, [message, done]);
    if (!message) return null;
    const error = message.type === 'error';
    const Icon = error ? CircleX : CircleCheck;
    return <div key={message.key} className={'sim-race-message is-' + message.type} role={error ? 'alert' : 'status'}>
        <Icon size={16} fill="currentColor" color="#fff" aria-hidden="true"/><p>{message.text}</p>
    </div>;
}

function Loading() {
    return <div className="sim-race-loading" role="status" aria-label="正在进入">
        <svg viewBox="25 25 50 50" aria-hidden="true"><circle cx="50" cy="50" r="20" fill="none"/></svg>
    </div>;
}

function ModuleIndex({ race, now, busy, accept, open, menu, titleRef }) {
    const ended = race.modules.every(m => m.endsAt <= now);
    return <div className="sim-race-index">
        <div className="sim-race-corner">{menu}</div>
        <div className="sim-race-logo"><h2 ref={titleRef} tabIndex={-1}>{race.title}</h2></div>
        {!race.acceptedAt && <div className="sim-race-notice">
            <span>接受邀请后，可在规定时间内进入各模块。</span>
            <button type="button" className="sim-el-button is-primary is-small" aria-busy={busy}
                disabled={busy || ended} onClick={accept}>
                {busy && <Loader2 className="sim-race-spin" size={12} aria-hidden="true"/>}接受邀请</button>
        </div>}
        <div className="sim-race-modules">
            {race.modules.map((m, index) => {
                const desc = m.product || '产品不可用';
                return <article key={m.id} className="sim-race-card" aria-label={'模块' + numerals[index] + ' ' + m.title}>
                    <div className="sim-race-card-top" style={{ backgroundImage: tones[index % 3] }}>
                        <div className="sim-race-card-index">模块{numerals[index]}</div>
                        <h3 title={m.title}>{m.title}</h3>
                    </div>
                    <div className="sim-race-card-body">
                        <div className="sim-race-card-img"><img src={icons[index % icons.length]} alt=""/></div>
                        <div className="sim-race-card-desc" title={desc}>{desc.length > 30 ? desc.slice(0, 30) + '...' : desc}</div>
                        <div className="sim-race-card-times">
                            <div>开始时间：{fullTime(m.startsAt)}</div>
                            <div>结束时间：{fullTime(m.endsAt)}</div>
                        </div>
                        <div className="sim-race-card-action">
                            <button type="button" data-module={m.id} onClick={() => open(m.id)}>进入模块</button>
                        </div>
                    </div>
                </article>;
            })}
        </div>
    </div>;
}

function scrollTo(view, top) {
    const from = view.scrollTop;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        view.scrollTop = top;
        return;
    }
    const begin = performance.now();
    const step = time => {
        const p = Math.min(1, (time - begin) / 300);
        view.scrollTop = from + (top - from) * (0.5 - Math.cos(p * Math.PI) / 2);
        if (p < 1) view.scrollAnimation = requestAnimationFrame(step);
    };
    cancelAnimationFrame(view.scrollAnimation);
    view.scrollAnimation = requestAnimationFrame(step);
}

// QT100103 module_task_detail has three variants of 注意事项.
function ModuleGuide({ item }) {
    const view = useRef(null);
    const headings = [useRef(null), useRef(null)];
    const [active, setActive] = useState(0);
    const variant = Object.keys(rules).find(name => item.title.includes(name) || item.product?.includes(name));
    const lines = rules[variant] ?? rules['财务共享业务处理'];
    const sections = ['竞赛要求', '注意事项'];
    function jump(index) {
        const heading = headings[index].current;
        heading.focus({ preventScroll: true });
        setActive(index);
        scrollTo(view.current, heading.offsetTop - 20);
    }
    function spy() {
        const el = view.current;
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) return setActive(sections.length - 1);
        // A plain loop: findLastIndex is missing in the Chromium 86-96 school browsers.
        let index = 0;
        headings.forEach((ref, i) => { if (ref.current.offsetTop - 20 <= el.scrollTop + 1) index = i; });
        setActive(index);
    }
    return <div className="sim-race-guide">
        <div className="sim-race-scroll" ref={view} onScroll={spy}>
            <h4 className="sim-race-title" ref={headings[0]} tabIndex={-1}>竞赛要求</h4>
            <div className="sim-race-ql">
                <p>竞赛时间（北京时间）：{fullTime(item.startsAt)} 至 {fullTime(item.endsAt)}</p>
                <p>任务说明：</p>
                <p>{item.instructions || '请按产品内的任务要求完成比赛。'}</p>
            </div>
            <h4 className="sim-race-title" ref={headings[1]} tabIndex={-1}>注意事项</h4>
            <div className="sim-race-ql" role="list" aria-label="比赛守则">
                {lines.map(line => <p role="listitem" key={line}>{line}</p>)}
            </div>
        </div>
        <nav className="sim-race-points" aria-label="入场说明目录">
            {sections.map((name, index) => <button type="button" key={name} aria-current={active === index}
                className={active === index ? 'is-active' : ''} onClick={() => jump(index)}>
                <i aria-hidden="true"/>{name}</button>)}
        </nav>
    </div>;
}

function ModulePage({ race, item, index, now, busy, start, back, menu, siteConfig, nameRef }) {
    const live = now >= item.startsAt && now < item.endsAt;
    const action = !item.competitionId ? <button type="button" className="sim-el-button" disabled>产品已下架</button>
        : now >= item.endsAt ? <button type="button" className="sim-el-button is-success" disabled>已结束</button>
            : <button type="button" className={'sim-el-button is-primary ' + (item.enteredAt ? 'is-continue' : 'is-start')}
                disabled={busy} onClick={start}>{item.enteredAt ? '继 续' : '开 始'}</button>;
    return <div className="sim-race-module">
        <header className="sim-race-header">
            <div className="sim-race-header-left">
                <Brand siteConfig={siteConfig}/>
                <span className="sim-race-divider" aria-hidden="true"/>
                <div className="sim-race-names">
                    <div className="sim-race-soft-name" title={race.title}>{race.title}</div>
                    <div className="sim-race-second-name">模拟比赛</div>
                </div>
            </div>
            <div className="sim-race-header-right">
                {live && <div className="sim-race-countdown" role="timer"><span>倒计时：</span><span>{countdown(item.endsAt - now)}</span></div>}
                {menu}
            </div>
        </header>
        <section className="sim-race-panel" aria-label={'模块' + numerals[index] + ' ' + item.title}>
            <div className="sim-race-panel-header">
                <h3 className="sim-race-module-name" title={item.title} ref={nameRef} tabIndex={-1}>模块{numerals[index]} {item.title}</h3>
                <button type="button" className="sim-el-button is-primary is-small" onClick={back}>
                    <ChevronLeft size={14} strokeWidth={2} aria-hidden="true"/>返回模块列表</button>
            </div>
            <ModuleGuide key={item.id} item={item}/>
        </section>
        <div className="sim-race-bottom">{action}</div>
    </div>;
}

function Arena({ race, now, busy, enter, accept, error, showScores, close, username, siteConfig }) {
    const [detail, setDetail] = useState(null);
    const [message, setMessage] = useState(null);
    const [launching, setLaunching] = useState(false);
    const accepted = !!race.acceptedAt;
    const wasAccepted = useRef(accepted);
    const say = useCallback((type, text) => setMessage({ type, text, key: Math.random() }), []);
    const done = useCallback(() => setMessage(null), []);
    const titleRef = useRef(null);
    const ref = useModalAccessibility(true, () => { if (busy) return; if (detail) setDetail(null); else close(); }, { initialFocusRef: titleRef });
    useBodyLock();
    useEffect(() => { if (error) say('error', error); }, [error, say]);
    useEffect(() => {
        if (accepted && !wasAccepted.current) say('success', '操作成功');
        wasAccepted.current = accepted;
    }, [accepted, say]);
    const index = race.modules.findIndex(m => m.id === detail);
    const item = race.modules[index];
    useEffect(() => { if (ref.current) ref.current.scrollTop = 0; }, [ref, detail]);
    // Switching screens unmounts the focused button: keep focus inside the arena.
    const nameRef = useRef(null);
    const shown = useRef(detail);
    useEffect(() => {
        if (shown.current === detail) return;
        const left = shown.current;
        shown.current = detail;
        if (detail) nameRef.current?.focus({ preventScroll: true });
        else (ref.current?.querySelector(`[data-module="${left}"]`) || titleRef.current)?.focus({ preventScroll: true });
    }, [detail, ref]);
    const menu = <UserMenu username={username} onScores={accepted ? showScores : null} close={close}/>;
    function start() {
        if (now < item.startsAt) return say('error', '比赛时间未到');
        if (!accepted) return say('error', '请先接受本场比赛邀请');
        setLaunching(true);
        enter(item);
    }
    return createPortal(<section className={'sim-race ' + (item ? 'is-module' : 'is-index')} role="dialog" aria-modal="true"
        aria-label={race.title} ref={ref} tabIndex={-1}>
        {item ? <ModulePage race={race} item={item} index={index} now={now} busy={busy} start={start} menu={menu}
            siteConfig={siteConfig} nameRef={nameRef} back={() => { if (!busy) setDetail(null); }}/>
            : <ModuleIndex race={race} now={now} busy={busy} open={setDetail} menu={menu} titleRef={titleRef}
                accept={() => { setLaunching(false); accept(); }}/>}
        <Message message={message} done={done}/>
        {busy && launching && <Loading/>}
    </section>, document.body);
}

export default function SimulationRaces({ userId, username, siteConfig, manage, onClose, onEnter, token, dashboardNow }) {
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
            </Overlay> : race && <Arena key={id} race={race} now={now} error={error} busy={busy} close={close}
                username={username} siteConfig={siteConfig} showScores={() => setScoreId(id)}
                accept={() => act()} enter={act}/>}
    </>;
}
