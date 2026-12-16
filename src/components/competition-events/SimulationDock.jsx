import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, ClipboardCheck, Flag, X } from 'lucide-react';
import { api } from '../../utils/api';
import { dateLabel } from './competitionEventDisplay';
import { Spinner } from './CompetitionWait';

function raceNotice(race, now) {
    const live = race.modules.filter(m => m.startsAt <= now && now < m.endsAt);
    const next = Math.min(...race.modules.filter(m => m.startsAt > now).map(m => m.startsAt));
    if (!live.length && !Number.isFinite(next)) return null;
    const started = race.modules.filter(m => m.startsAt <= now).map(m => m.id).join(',');
    const phase = race.id + ':' + started;
    return {
        race, key: phase + (race.acceptedAt ? ':joined' : ':invite'), joinedKey: phase + ':joined',
        heading: !race.acceptedAt ? '模拟比赛邀请' : live.length ? '比赛进行中' : '已接受邀请',
        title: race.title, live: !!live.length,
        info: live.length ? '已开放 · ' + live.map(m => m.title).join('、')
            : race.modules.length + ' 个模块 · ' + dateLabel(next) + ' 开始（北京时间）',
        action: !race.acceptedAt ? '接受邀请' : live.length ? '进入赛场' : '查看赛程'
    };
}

function readSeen(key) {
    try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (Array.isArray(saved)) return saved;
    } catch { /* Storage may be disabled. */ }
    return [];
}

export default function SimulationDock({ races, tasks, now, userId, root, refresh, openRace, openTask, hidden }) {
    const storageKey = 'mcgo.simulation.seen.' + userId;
    const [seen, setSeen] = useState(() => readSeen(storageKey));
    const [manual, setManual] = useState(false);
    const panel = useRef(null);
    const [pending, setPending] = useState(null);
    const [failure, setFailure] = useState(null);
    const items = races.map(r => raceNotice(r, now)).filter(Boolean);
    for (const task of tasks) {
        const live = task.opensAt <= now;
        items.push({ task, live, key: task.id + (live ? ':ready' : ':waiting'), title: task.race,
            heading: '模拟比赛评分邀请', action: live ? '立即评分' : '查看评分安排',
            info: task.title + ' · ' + (live ? task.entered + ' 人待评分' : dateLabel(task.opensAt) + ' 开放') });
    }
    const fresh = item => !seen.includes(item.key);
    items.sort((a, b) => Number(fresh(b)) - Number(fresh(a)) || Number(b.live) - Number(a.live));
    const expanded = manual || items.some(fresh);
    const keys = JSON.stringify(items.map(item => item.key));
    const fold = useCallback(current => {
        setSeen(current);
        try { localStorage.setItem(storageKey, JSON.stringify(current)); } catch { /* In-memory only. */ }
        setManual(false);
        setFailure(null);
    }, [storageKey]);
    useEffect(() => {
        if (hidden || !expanded || manual || pending || failure || !panel.current) return;
        let idle = 0;
        const timer = setInterval(() => {
            const node = panel.current;
            if (!node || document.hidden || node.matches(':hover, :focus-within') || getComputedStyle(node).visibility !== 'visible') {
                idle = 0;
            } else if (++idle >= 12) fold(JSON.parse(keys));
        }, 1000);
        return () => clearInterval(timer);
    }, [hidden, expanded, manual, pending, failure, keys, fold]);

    async function handle(item) {
        if (pending) return;
        if (item.task || item.race.acceptedAt) {
            fold(JSON.parse(keys));
            if (item.task) openTask(item.task);
            else openRace(item.race.id);
            return;
        }
        setPending(item.key);
        setFailure(null);
        try {
            await api.post(root + '/' + item.race.id + '/accept', {}, { retry: 0 });
            fold([...JSON.parse(keys), item.joinedKey]);
            await refresh();
        } catch (e) { setFailure({ id: item.race.id, message: e.message }); }
        finally { setPending(null); }
    }
    if (hidden || !items.length) return null;
    return createPortal(<div className="sim-dock" data-open={expanded}>
        <button type="button" className="sim-tab mc-edge-tab mc-glass" title="打开模拟比赛通知"
            aria-expanded={expanded} aria-label={'打开模拟比赛通知，共 ' + items.length + ' 项'}
            inert={expanded} onClick={() => setManual(true)}>
            <span className="mc-edge-tab__icon" aria-hidden="true">
                <Flag className="h-4 w-4"/>
                <span className="mc-edge-tab__badge">{items.length > 99 ? '99+' : items.length}</span>
            </span>
            <span className="mc-edge-tab__label" aria-hidden="true">模拟比赛</span>
        </button>
        <aside className="sim-invite" aria-label="模拟比赛通知" inert={!expanded}
            ref={panel}
            onKeyDown={e => { if (e.key === 'Escape' && !pending) fold(JSON.parse(keys)); }}>
            <button className="sim-fold" aria-label="收起比赛通知" disabled={!!pending} onClick={() => fold(JSON.parse(keys))}><X size={17}/></button>
            {items.map(item => <section key={item.key}>
                <strong>{item.task ? <ClipboardCheck size={18}/> : <Flag size={18}/>}{item.heading}</strong>
                <h3>{item.title}</h3><p>{item.info}</p>
                {failure?.id && failure.id === item.race?.id && <p role="alert">{failure.message}</p>}
                <button className="sim-go" disabled={!!pending} onClick={() => handle(item)}>
                    {pending === item.key ? <><Spinner/>正在接受…</> : <>{item.action}<ArrowRight size={16}/></>}
                </button>
            </section>)}
        </aside>
    </div>, document.body);
}
