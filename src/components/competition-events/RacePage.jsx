import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../utils/api';
import { getTabToken } from '../../utils/tabSession';
import { normalizeSiteConfig } from '../../constants/config';
import { CACHED_SITE_CONFIG_KEY, readStoredJson } from '../../utils/uiThemeSettings';
import { isPasswordChangeEnforced } from '../views/accountSecurity';
import { cameFromHome, claimRaceFromHome, raceUrl, rememberLoginReturn } from '../../utils/raceRoute';
import { launchSimulationModule } from './simulationLaunch';
import Arena from './SimulationArena';
import RaceSpinner from './RaceSpinner';
import Overlay from './SimulationOverlay';

const SimulationBoard = lazy(() => import('./SimulationBoard'));
const ROOT = '/competition-events/simulations';
// Long enough to read as "entering another system", short enough not to wait for nothing.
const MIN_SPINNER_MS = 400;

function goHome() {
    // Opened by the MCGo homepage in this tab (marked by the homepage, never
    // guessed from the referrer): going back restores it as it was.
    if (cameFromHome()) {
        window.history.back();
        return;
    }
    window.location.assign('/');
}

function signIn() {
    rememberLoginReturn(window.location.pathname + window.location.search);
    window.location.replace('/');
}

// The original's plain message page: the arena background, one white box.
function RaceNotice({ title, text, retry }) {
    const heading = useRef(null);
    useEffect(() => { heading.current?.focus(); }, [title]);
    return <main className="sim-race is-index sim-race-notice-page" aria-label={title}>
        <div className="sim-race-notice-box" role={retry ? 'alert' : 'status'}>
            <h2 ref={heading} tabIndex={-1}>{title}</h2>
            {text && <p>{text}</p>}
            <div className="sim-race-notice-actions">
                {retry && <button type="button" className="sim-el-button is-primary" onClick={retry}>重 试</button>}
                <button type="button" className={'sim-el-button' + (retry ? '' : ' is-primary')} onClick={goHome}>返回首页</button>
            </div>
        </div>
    </main>;
}

/**
 * /race/<raceId>: the student race arena as a page of its own, without the
 * MCGo workbench. Shows the original white spinner while the session and the
 * race load, then the arena; Back or 返回 MCGo returns to the homepage.
 */
export default function RacePage({ raceId, moduleId }) {
    const [token] = useState(getTabToken);
    const [user, setUser] = useState(null);
    const [races, setRaces] = useState(null);
    const [failure, setFailure] = useState('');
    const [settled, setSettled] = useState(false);
    const [now, setNow] = useState(Date.now);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [scores, setScores] = useState(false);
    const [siteConfig, setSiteConfig] = useState(() => normalizeSiteConfig(readStoredJson(CACHED_SITE_CONFIG_KEY) || {}));
    const offset = useRef(0);
    const generation = useRef(0);
    const shown = useRef(false);
    const race = races?.find(x => String(x.id) === raceId);

    useEffect(() => { claimRaceFromHome(raceId); }, [raceId]);

    useEffect(() => {
        const timer = window.setTimeout(() => setSettled(true), MIN_SPINNER_MS);
        return () => window.clearTimeout(timer);
    }, []);

    // This page belongs to the account of this tab, like the workbench: a
    // sign-in or sign-out in another tab reloads it.
    useEffect(() => {
        const check = () => { if (localStorage.getItem('authToken') !== token) window.location.reload(); };
        const onStorage = event => { if (event.storageArea === localStorage && (event.key === 'authToken' || event.key === null)) check(); };
        window.addEventListener('storage', onStorage);
        window.addEventListener('pageshow', check);
        return () => {
            window.removeEventListener('storage', onStorage);
            window.removeEventListener('pageshow', check);
        };
    }, [token]);

    useEffect(() => {
        if (!token) return;
        api.get('/config/site', { retry: 0, fallback: '站点配置读取失败' })
            .then(data => setSiteConfig(normalizeSiteConfig(data?.data || data)))
            .catch(() => { /* The cached or default brand is fine here. */ });
    }, [token]);

    const refresh = useCallback(async quiet => {
        const key = ++generation.current;
        try {
            const result = await api.get(ROOT + '?arena=' + encodeURIComponent(raceId), { retry: 0, fallback: '读取模拟比赛失败' });
            if (key !== generation.current || localStorage.getItem('authToken') !== token) return;
            if (!Array.isArray(result?.races)) throw new Error('读取模拟比赛失败');
            offset.current = result.serverNow - Date.now();
            setNow(result.serverNow);
            setRaces(result.races);
            shown.current = true;
            setFailure('');
        } catch (e) {
            if (key !== generation.current) return;
            if (e.status === 401) return signIn();
            // Once the arena is showing, a failed refresh keeps it and says so.
            if (shown.current && quiet === true) return;
            if (shown.current) setError(e.message || '读取模拟比赛失败');
            else setFailure(e.message || '读取模拟比赛失败，请检查网络后重试');
        }
    }, [raceId, token]);

    const load = useCallback(async () => {
        if (!token) return signIn();
        setFailure('');
        try {
            const data = await api.get('/auth/me', { retry: 0, fallback: '登录状态校验失败' });
            if (localStorage.getItem('authToken') !== token) return;
            // The workbench shows the required password change first.
            if (!data?.user || isPasswordChangeEnforced(data.user)) return window.location.replace('/');
            setUser(data.user);
        } catch (e) {
            if (e.status === 401) return signIn();
            setFailure(e.message || '登录状态暂时无法校验，请检查网络后重试');
            return;
        }
        await refresh();
    }, [token, refresh]);

    useEffect(() => {
        const invalidate = () => { generation.current++; };
        void load();
        return invalidate;
    }, [load]);

    // The organiser may extend a module while its players wait on this page.
    useEffect(() => {
        if (!user) return undefined;
        const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(true); }, 60000);
        return () => clearInterval(timer);
    }, [user, refresh]);

    // A tab coming back to the front re-reads the race, as the workbench does.
    useEffect(() => {
        if (!user) return undefined;
        const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
        document.addEventListener('visibilitychange', visible);
        return () => document.removeEventListener('visibilitychange', visible);
    }, [user, refresh]);

    useEffect(() => {
        if (!races?.length) return undefined;
        const timer = setInterval(() => setNow(Date.now() + offset.current), 1000);
        const time = Date.now() + offset.current;
        const times = races.flatMap(r => r.modules.flatMap(m => [m.startsAt, m.endsAt]));
        const delay = Math.min(...times.filter(t => t > time)) - time;
        const sync = delay < 2147483000 ? setTimeout(refresh, delay + 150) : null;
        return () => { clearInterval(timer); clearTimeout(sync); };
    }, [races, refresh]);

    useEffect(() => {
        if (race) document.title = race.title;
    }, [race]);

    const keepModule = useCallback(module => {
        const url = raceUrl(raceId, module);
        if (url !== window.location.pathname + window.location.search) window.history.replaceState(window.history.state, '', url);
    }, [raceId]);

    async function enter(module) {
        setBusy(true);
        setError('');
        try {
            if (!await launchSimulationModule(module, token)) throw new Error('未能打开比赛模块，请检查弹窗设置或稍后重试。');
            await refresh();
        } catch (e) { setError(e.message); }
        finally { setBusy(false); }
    }
    function close() {
        if (!busy) goHome();
    }

    if (failure && settled) return <RaceNotice title="暂时无法进入比赛" text={failure} retry={() => { void load(); }}/>;
    if (!settled || !user || !races) return <RaceSpinner/>;
    if (!race) return <RaceNotice title="这场比赛已结束或当前账号未受邀" text="请返回首页查看可参加的比赛。"/>;
    return <>
        <Arena race={race} now={now} error={error} busy={busy} close={close} username={user.username}
            siteConfig={siteConfig} initialModule={moduleId} onModule={keepModule} inactive={scores}
            showScores={() => setScores(true)} enter={enter}/>
        {scores && <Overlay title="成绩与排名" close={() => setScores(false)}>
            <Suspense fallback={null}>
                <SimulationBoard root={ROOT} id={race.id} back={() => setScores(false)}/>
            </Suspense>
        </Overlay>}
    </>;
}
