import SimulationDock from './SimulationDock';
import SimulationJudging from './SimulationJudging';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trophy } from 'lucide-react';
import { api } from '../../utils/api';
import { clearRaceFromHome, markRaceFromHome, raceUrl } from '../../utils/raceRoute';
import { dateLabel } from './competitionEventDisplay';
import Overlay from './SimulationOverlay';
import RaceSpinner from './RaceSpinner';
import SimulationBoard from './SimulationBoard';
import SimulationManager from './SimulationManager';

const ROOT = '/competition-events/simulations';
// A same-tab navigation still on this page after this long was cancelled.
const LEAVE_TIMEOUT_MS = 2000;

// The MCGo side of simulation races: invitations, judging, history and the
// organiser's manager. A race itself opens as its own page, /race/<id>.
export default function SimulationRaces({ userId, manage, onClose, token, dashboardNow }) {
    const [scoreId, setScoreId] = useState(null);
    const [judging, setJudging] = useState(null);
    const [tasks, setTasks] = useState([]);
    const [previous, setPrevious] = useState([]);
    const [races, setRaces] = useState([]);
    const [now, setNow] = useState(Date.now);
    const [leaving, setLeaving] = useState(false);
    const offset = useRef(0);
    const generation = useRef(0);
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
        } catch { /* The dock simply stays as it was. */ }
    }, [token]);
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
    // Back from the arena may restore this page from the back/forward cache.
    useEffect(() => {
        const shown = event => { if (event.persisted) { setLeaving(false); clearRaceFromHome(); } };
        window.addEventListener('pageshow', shown);
        return () => window.removeEventListener('pageshow', shown);
    }, []);
    // A navigation cancelled on this page (a beforeunload "Stay") never
    // unloads it: take the spinner and the hand-off back.
    useEffect(() => {
        if (!leaving) return undefined;
        let gone = false;
        const hide = () => { gone = true; };
        window.addEventListener('pagehide', hide);
        const timer = window.setTimeout(() => {
            if (gone || document.visibilityState !== 'visible') return;
            setLeaving(false);
            clearRaceFromHome();
        }, LEAVE_TIMEOUT_MS);
        return () => { window.removeEventListener('pagehide', hide); window.clearTimeout(timer); };
    }, [leaving]);
    function openRace(raceId) {
        if (leaving) return;
        setLeaving(true);
        markRaceFromHome(raceId);
        // Same tab, a new document: the arena is a system of its own.
        window.location.assign(raceUrl(raceId));
    }
    return <>
        <SimulationDock races={races} tasks={tasks} now={now} userId={userId} root={ROOT} refresh={refresh}
            hidden={!!(manage || scoreId || judging || leaving)} openTask={setJudging} openRace={openRace}/>
        {judging && !manage && !scoreId && <SimulationJudging root={ROOT} Overlay={Overlay}
            task={tasks.find(t => t.id === judging.id) || judging} refresh={refresh}
            offset={offset.current} close={() => { setJudging(null); void refresh(); }}/>}
        {previous.length > 0 && <details className="sim-history">
            <summary><Trophy size={17}/>模拟比赛成绩 · 最近 {previous.length} 场</summary>
            {previous.map(item => <button key={item.id} onClick={() => setScoreId(item.id)}>
                <b>{item.title}</b><span>{dateLabel(item.endTime)} · 查看排名 →</span></button>)}
        </details>}
        {scoreId ? <Overlay title="成绩与排名" close={() => setScoreId(null)}>
            <SimulationBoard root={ROOT} id={scoreId} back={() => setScoreId(null)}/>
        </Overlay> : manage && <SimulationManager Overlay={Overlay} root={ROOT} onClose={onClose} token={token} />}
        {leaving && createPortal(<div className="sim-race-leave"><RaceSpinner/></div>, document.body)}
    </>;
}
