import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, ClipboardCheck, Flag, X } from 'lucide-react';
import { dateLabel } from './competitionEventDisplay';

function raceNotice(race, now) {
    const live = race.modules.filter(m => m.startsAt <= now && now < m.endsAt);
    const next = Math.min(...race.modules.filter(m => m.startsAt > now).map(m => m.startsAt));
    if (!live.length && !Number.isFinite(next)) return null;
    const started = race.modules.filter(m => m.startsAt <= now).map(m => m.id).join(',');
    return {
        race, key: race.id + ':' + started + ':joined',
        heading: live.length ? '比赛进行中' : '模拟比赛邀请',
        title: race.title, live: !!live.length,
        info: live.length ? '已开放 · ' + live.map(m => m.title).join('、')
            : race.modules.length + ' 个模块 · ' + dateLabel(next) + ' 开始（北京时间），可提前进入赛场等候',
        action: '进入赛场'
    };
}

function readSeen(key) {
    try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (Array.isArray(saved)) return saved;
    } catch { /* Storage may be disabled. */ }
    return [];
}

export default function SimulationDock({ races, tasks, now, userId, openRace, openTask, hidden }) {
    const storageKey = 'mcgo.simulation.seen.' + userId;
    const [seen, setSeen] = useState(() => readSeen(storageKey));
    const [manual, setManual] = useState(false);
    const panel = useRef(null);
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
    }, [storageKey]);
    useEffect(() => {
        if (hidden || !expanded || manual || !panel.current) return;
        let idle = 0;
        const timer = setInterval(() => {
            const node = panel.current;
            if (!node || document.hidden || node.matches(':hover, :focus-within') || getComputedStyle(node).visibility !== 'visible') {
                idle = 0;
            } else if (++idle >= 12) fold(JSON.parse(keys));
        }, 1000);
        return () => clearInterval(timer);
    }, [hidden, expanded, manual, keys, fold]);

    function handle(item) {
        fold(JSON.parse(keys));
        if (item.task) openTask(item.task);
        else openRace(item.race.id);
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
            onKeyDown={e => { if (e.key === 'Escape') fold(JSON.parse(keys)); }}>
            <button className="sim-fold" aria-label="收起比赛通知" onClick={() => fold(JSON.parse(keys))}><X size={17}/></button>
            {items.map(item => <section key={item.key}>
                <strong>{item.task ? <ClipboardCheck size={18}/> : <Flag size={18}/>}{item.heading}</strong>
                <h3>{item.title}</h3><p>{item.info}</p>
                <button className="sim-go" onClick={() => handle(item)}>{item.action}<ArrowRight size={16}/></button>
            </section>)}
        </aside>
    </div>, document.body);
}
