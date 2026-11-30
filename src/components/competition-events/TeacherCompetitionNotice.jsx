import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, Bell, ChevronsRight, GraduationCap, Loader2, Timer, Trophy } from 'lucide-react';
import { api } from '../../utils/api';
import { prefersReducedMotion } from '../../utils/motionPreferences';
import { getTabToken } from '../../utils/tabSession';
import LoadErrorNotice from '../feedback/LoadErrorNotice';
import { dateLabel } from './competitionEventDisplay';

const ROOT = '/competition-events';
const POLL_MS = 20_000;
const AUTO_COLLAPSE_MS = 10_000;
const COLLAPSE_ANIMATION_MS = 220;

/**
 * One clock drives both the seconds label and the bar, and it only advances
 * while the page is visible and the panel is neither hovered nor focused.
 */
function AutoCollapseCountdown({ panelRef, onElapsed }) {
    const bar = useRef(null);
    const elapsedCallback = useRef(onElapsed);
    const [state, setState] = useState({ seconds: AUTO_COLLAPSE_MS / 1000, paused: false });

    useEffect(() => { elapsedCallback.current = onElapsed; }, [onElapsed]);

    useEffect(() => {
        const panel = panelRef.current;
        if (!panel) return undefined;
        let remaining = AUTO_COLLAPSE_MS;
        let last = performance.now();
        let frame = 0;
        let hovered = panel.matches(':hover');
        let focused = panel.contains(document.activeElement);
        const isPaused = () => hovered || focused || document.visibilityState !== 'visible';
        const tick = now => {
            const paused = isPaused();
            // Frames stop in a background tab; never count that gap as viewing time.
            if (!paused) remaining = Math.max(0, remaining - Math.min(now - last, 100));
            last = now;
            if (bar.current) bar.current.style.transform = `scaleX(${remaining / AUTO_COLLAPSE_MS})`;
            const seconds = Math.ceil(remaining / 1000);
            setState(previous => previous.seconds === seconds && previous.paused === paused ? previous : { seconds, paused });
            if (remaining <= 0) return elapsedCallback.current();
            frame = window.requestAnimationFrame(tick);
        };
        const listeners = {
            pointerenter: () => { hovered = true; },
            pointerleave: () => { hovered = false; },
            focusin: () => { focused = true; },
            focusout: event => { focused = panel.contains(event.relatedTarget); }
        };
        for (const [name, listener] of Object.entries(listeners)) panel.addEventListener(name, listener);
        frame = window.requestAnimationFrame(tick);
        return () => {
            window.cancelAnimationFrame(frame);
            for (const [name, listener] of Object.entries(listeners)) panel.removeEventListener(name, listener);
        };
    }, [panelRef]);

    return (
        <>
            <span ref={bar} className="competition-notice__countdown-bar" data-paused={state.paused || undefined} aria-hidden="true" />
            <p className="competition-notice__countdown">
                {state.paused ? '已暂停，移开后继续倒计时' : `${state.seconds} 秒后收起到右侧边缘`}
            </p>
        </>
    );
}

/**
 * Invitations open automatically when the page loads (and when a new one
 * arrives), then tuck into a tab on the window edge after a short countdown.
 * Hovering or focusing the panel pauses the countdown.
 */
export default function TeacherCompetitionNotice({ token, onEnter }) {
    const panelId = useId();
    const headingId = useId();
    const edgeTab = useRef(null);
    const collapseButton = useRef(null);
    const panelRef = useRef(null);
    const handled = useRef({ token: null, ids: new Set(), introduced: false });
    const launching = useRef(null);
    const collapseTimer = useRef(null);
    const [snapshot, setSnapshot] = useState(null);
    // { token, auto, closing } while the panel is shown; null when tucked into the edge.
    const [view, setView] = useState(null);
    const [launch, setLaunch] = useState(null);
    const events = snapshot?.token === token ? snapshot.events : [];
    const panel = events.length && view?.token === token ? view : null;
    const activeLaunch = launch?.token === token ? launch : null;

    useEffect(() => () => window.clearTimeout(collapseTimer.current), []);

    useEffect(() => {
        if (!token) return undefined;
        const controller = new AbortController();
        let pending = false;
        let boundaryTimer;
        const refresh = async () => {
            if (pending || document.visibilityState !== 'visible' || getTabToken() !== token) return;
            pending = true;
            try {
                const data = await api.get(`${ROOT}/mine`, { signal: controller.signal, retry: 0 });
                if (controller.signal.aborted || getTabToken() !== token) return;
                const current = data.events || [];
                window.clearTimeout(boundaryTimer);
                const now = data.serverNow ?? Date.now();
                const transitions = current.map(event => Date.parse(event.status === 'scheduled' ? event.startedAt : event.expiresAt) - now)
                    .filter(ms => ms > 0 && ms < POLL_MS);
                if (transitions.length) boundaryTimer = window.setTimeout(refresh, Math.min(...transitions) + 30);
                if (handled.current.token !== token) handled.current = { token, ids: new Set(), introduced: false };
                const incoming = current.filter(event => !event.seenAt && !handled.current.ids.has(event.id));
                for (const event of incoming) handled.current.ids.add(event.id);
                // Every page visit introduces open invitations once; new ones re-open the panel.
                const introduce = current.length > 0 && !handled.current.introduced;
                if (current.length) handled.current.introduced = true;
                if (introduce || incoming.length) {
                    window.clearTimeout(collapseTimer.current);
                    setView(previous => previous?.token === token && !previous.auto && !previous.closing
                        ? previous : { token, auto: true, closing: false, cycle: Date.now() });
                }
                if (!current.length) setView(null);
                setSnapshot({ token, events: current });
            } catch {
                // An intermittent refresh leaves the last available notification in place.
            } finally {
                pending = false;
            }
        };
        void refresh();
        const timer = window.setInterval(refresh, POLL_MS);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            controller.abort();
            window.clearInterval(timer);
            window.clearTimeout(boundaryTimer);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [token]);

    function markSeen(items) {
        if (getTabToken() !== token) return;
        for (const event of items) {
            if (event.seenAt) continue;
            api.post(`${ROOT}/${event.id}/seen`, {}, { retry: 0 }).then(({ event: updated }) => {
                if (!updated?.seenAt || getTabToken() !== token) return;
                setSnapshot(previous => previous?.token === token
                    ? { token, events: previous.events.map(item => item.id === updated.id ? { ...item, seenAt: updated.seenAt } : item) }
                    : previous);
            }).catch(() => { /* The entry remains available in the notice list. */ });
        }
    }

    function collapse({ restoreFocus = false } = {}) {
        window.clearTimeout(collapseTimer.current);
        const finish = () => {
            setView(null);
            if (restoreFocus) window.requestAnimationFrame(() => edgeTab.current?.focus({ preventScroll: true }));
        };
        if (prefersReducedMotion()) return finish();
        setView(previous => previous && { ...previous, closing: true });
        collapseTimer.current = window.setTimeout(finish, COLLAPSE_ANIMATION_MS);
    }

    function expand() {
        window.clearTimeout(collapseTimer.current);
        setView({ token, auto: false, closing: false, cycle: Date.now() });
        window.requestAnimationFrame(() => collapseButton.current?.focus({ preventScroll: true }));
    }

    function dismiss() {
        collapse({ restoreFocus: true });
    }

    function hide({ restoreFocus = true } = {}) {
        collapse({ restoreFocus });
    }

    async function enter(event) {
        if (launching.current?.token === token || event.status === 'scheduled') return;
        const request = { token, id: event.id };
        launching.current = request;
        setLaunch({ ...request, pending: true });
        try {
            const opened = await onEnter(event);
            if (launching.current !== request || getTabToken() !== token) return;
            if (opened) {
                markSeen([event]);
                setLaunch(null);
                if (events.length === 1) hide({ restoreFocus: false });
            } else {
                setLaunch({ ...request, error: '未能打开学生端，请检查入口提示后重试。' });
            }
        } catch (error) {
            if (launching.current === request && getTabToken() === token) {
                setLaunch({ ...request, error: error.message || '未能打开学生端，请重试。' });
            }
        } finally {
            if (launching.current === request) launching.current = null;
        }
    }

    if (!events.length) return null;
    const unread = events.filter(event => !event.seenAt).length;
    const count = events.length > 99 ? '99+' : events.length;
    return (
        <aside className="competition-notice-dock" aria-label="参赛邀请" data-state={panel ? 'open' : 'edge'}>
            <span className="sr-only" role="status">{unread ? `你有 ${unread} 条新竞赛通知` : ''}</span>
            {panel ? (
                <section ref={panelRef} id={panelId} aria-labelledby={headingId} className="competition-notice mc-glass"
                    data-closing={panel.closing || undefined}
                    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); dismiss(); } }}>
                    <header className="flex items-center gap-3 border-b border-[var(--mc-color-border)] px-4 py-2.5">
                        <span className="competition-event-mark"><Trophy className="h-5 w-5" aria-hidden="true" /></span>
                        <div className="min-w-0 flex-1">
                            <h2 id={headingId} className="text-sm font-black">竞赛通知</h2>
                            <p className="mt-0.5 text-xs text-[var(--mc-color-muted)]">通过学生端参加受邀竞赛</p>
                        </div>
                        <button type="button" ref={collapseButton} onClick={dismiss} aria-label="收起竞赛通知到右侧边缘" title="收起到边缘"
                            className="mc-icon-button !h-9 !w-9 !min-w-9"><ChevronsRight className="h-4 w-4" aria-hidden="true" /></button>
                    </header>
                    <ul className="competition-notice__list">
                        {events.map(event => {
                            const expiry = new Date(event.expiresAt);
                            const busy = activeLaunch?.id === event.id && activeLaunch.pending;
                            const scheduled = event.status === 'scheduled';
                            return (
                                <li key={event.id}>
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <p className="break-words text-sm font-extrabold">{event.title}</p>
                                            {event.cardTitle !== event.title && <p className="mt-0.5 break-words text-xs text-[var(--mc-color-muted)]">{event.cardTitle}</p>}
                                            {event.className && (
                                                <p className="mt-1 flex items-start gap-1 text-xs text-[var(--mc-color-muted)]">
                                                    <GraduationCap className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                                    <span className="wrap-anywhere">{event.className}</span>
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--mc-color-muted)]">
                                        {event.scheduled && event.startedAt && <time dateTime={event.startedAt}>{dateLabel(event.startedAt)} 开始</time>}
                                        {event.expiresAt && Number.isFinite(expiry.getTime()) && (
                                            <span className="inline-flex items-center gap-1"><Timer className="h-3.5 w-3.5" aria-hidden="true" />
                                                <time dateTime={expiry.toISOString()}>{dateLabel(expiry)} 截止（北京时间）</time></span>
                                        )}
                                    </div>
                                    {activeLaunch?.id === event.id && activeLaunch.error && (
                                        <div className="mt-2"><LoadErrorNotice compact message={activeLaunch.error} /></div>
                                    )}
                                    <button type="button" className="mc-button mc-button--accent mc-button--compact mt-2 w-full"
                                        disabled={Boolean(activeLaunch?.pending) || scheduled} onClick={() => { void enter(event); }}>
                                        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowUpRight className="h-4 w-4" aria-hidden="true" />}
                                        {busy ? '正在打开…' : scheduled ? '尚未开赛' : '进入学生端'}
                                    </button>
                                    {!event.seenAt && <button type="button" className="mc-button mc-button--ghost mc-button--compact mt-1 w-full"
                                        onClick={() => markSeen([event])}>标记已读</button>}
                                </li>
                            );
                        })}
                    </ul>
                    <footer className="competition-notice__footer">
                        {panel.auto && !panel.closing && (
                            <AutoCollapseCountdown key={panel.cycle} panelRef={panelRef} onElapsed={collapse} />
                        )}
                        <button type="button" className="mc-button mc-button--ghost mc-button--compact ml-auto" onClick={dismiss}>稍后</button>
                    </footer>
                </section>
            ) : (
                <button ref={edgeTab} type="button" className="mc-edge-tab mc-glass" data-attention={unread > 0 || undefined}
                    aria-expanded={false} aria-label={`竞赛通知：${events.length} 场受邀竞赛，点击展开`}
                    onClick={expand}>
                    <span className="mc-edge-tab__icon">
                        <Bell className="h-4 w-4" aria-hidden="true" />
                        <span className="mc-edge-tab__badge" aria-hidden="true">{count}</span>
                    </span>
                    <span className="mc-edge-tab__label" aria-hidden="true">竞赛通知</span>
                </button>
            )}
        </aside>
    );
}
