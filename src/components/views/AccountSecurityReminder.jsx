import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, KeyRound, ShieldAlert, Timer } from 'lucide-react';
import { EmailBindForm, PasswordChangeForm } from './AccountSecurityForms';
import { ACCOUNT_REMINDER_COLLAPSED_KEY, passwordChangeDue, remainingDaysLabel } from './accountSecurity';

// Remembered for the rest of this sign-in only: every new login opens the card once.
// Opened on its own, the card folds into the edge tab after this long unless
// the user starts filling it in.
const AUTO_COLLAPSE_MS = 10_000;
const collapsedKey = userId => `${ACCOUNT_REMINDER_COLLAPSED_KEY}${userId}`;

function readCollapsed(userId) {
    try { return sessionStorage.getItem(collapsedKey(userId)) === '1'; } catch { return false; }
}

function writeCollapsed(userId, collapsed) {
    try {
        if (collapsed) sessionStorage.setItem(collapsedKey(userId), '1');
        else sessionStorage.removeItem(collapsedKey(userId));
    } catch { /* storage unavailable: the state just isn't remembered */ }
}

// Keeps a finished step mounted while its height folds away.
function Section({ show, className = '', children }) {
    const [mounted, setMounted] = useState(show);
    const [visible, setVisible] = useState(show);
    useEffect(() => {
        if (show) {
            setMounted(true);
            const frame = requestAnimationFrame(() => setVisible(true));
            return () => cancelAnimationFrame(frame);
        }
        setVisible(false);
        const timer = window.setTimeout(() => setMounted(false), 600);
        return () => window.clearTimeout(timer);
    }, [show]);
    if (!mounted) return null;
    return (
        <div className={`acct-section ${visible ? '' : 'acct-section--hidden'}`} aria-hidden={!show}
            onTransitionEnd={event => {
                if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows' && !show) setMounted(false);
            }}>
            <div><div className={className}>{children}</div></div>
        </div>
    );
}

/**
 * Floating reminder shown during the grace period for an administrator
 * chosen password and/or while the account has no email. It never blocks the
 * workbench; when the super administrator has the lock switched on and the
 * deadline passes, App switches to the locked screen.
 *
 * phase: enter → open → closing → collapsed → enter …, and finishing → gone
 * once both steps are done. Every transition waits for its animation to end.
 */
export default function AccountSecurityReminder({ user, isDarkMode, onUserUpdated, onPasswordChanged }) {
    const needsPassword = Boolean(user.passwordChangeRecommended);
    const needsEmail = !user.email;
    const pending = needsPassword || needsEmail;

    const [phase, setPhase] = useState(() => (!pending ? 'gone' : readCollapsed(user.id) ? 'collapsed' : 'enter'));
    const [now, setNow] = useState(() => Date.now());
    // True while the card opened by itself and nobody has touched its fields.
    const [autoCollapse, setAutoCollapse] = useState(() => phase === 'enter');
    // The running countdown ({ run } restarts the ring), its whole seconds left,
    // and a short "kept open" note once the user starts filling the card in.
    const [autoTimer, setAutoTimer] = useState(null);
    const [secondsLeft, setSecondsLeft] = useState(AUTO_COLLAPSE_MS / 1000);
    const [kept, setKept] = useState(false);
    const runs = useRef(0);
    const lastDue = useRef(passwordChangeDue(user, now));
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 60_000);
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        if (!pending && phase !== 'gone' && phase !== 'finishing') {
            setPhase(phase === 'collapsed' ? 'gone' : 'finishing');
        }
    }, [pending, phase]);

    // animationend drives the phases; this fallback keeps them moving if the
    // animation never runs (stylesheet missing, element hidden, etc.).
    useEffect(() => {
        const next = { enter: 'open', closing: 'collapsed', finishing: 'gone' }[phase];
        if (!next) return undefined;
        const timer = window.setTimeout(() => setPhase(current => (current === phase ? next : current)), 700);
        return () => window.clearTimeout(timer);
    }, [phase]);

    // Counts only while the page is visible, so a background tab does not
    // fold the card away before anyone has seen it.
    const showing = phase === 'enter' || phase === 'open';
    useEffect(() => {
        if (!autoCollapse || !showing) return undefined;
        let timer = null;
        let tick = null;
        const stop = () => {
            window.clearTimeout(timer);
            window.clearInterval(tick);
            timer = tick = null;
        };
        const start = () => {
            stop();
            // Hidden: wait, then give the full time again once it is seen.
            if (document.visibilityState === 'hidden') return setAutoTimer(null);
            const endsAt = Date.now() + AUTO_COLLAPSE_MS;
            runs.current += 1;
            setAutoTimer({ run: runs.current });
            setSecondsLeft(AUTO_COLLAPSE_MS / 1000);
            tick = window.setInterval(() => setSecondsLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))), 250);
            timer = window.setTimeout(() => {
                window.clearInterval(tick);
                setSecondsLeft(0);
                setPhase(current => (current === 'open' || current === 'enter' ? 'closing' : current));
                writeCollapsed(user.id, true);
            }, AUTO_COLLAPSE_MS);
        };
        start();
        document.addEventListener('visibilitychange', start);
        return () => {
            stop();
            document.removeEventListener('visibilitychange', start);
            setAutoTimer(null);
        };
    }, [autoCollapse, showing, user.id]);

    useEffect(() => {
        if (!kept) return undefined;
        const timer = window.setTimeout(() => setKept(false), 1800);
        return () => window.clearTimeout(timer);
    }, [kept]);

    if (phase === 'gone') return null;

    const due = passwordChangeDue(user, now);
    // Keep the last date only while the password step folds away after a change.
    if (due !== null || needsPassword) lastDue.current = due;
    const shownDue = lastDue.current;
    const countdown = shownDue !== null ? remainingDaysLabel(shownDue, now) : '';
    const dueDate = shownDue !== null ? new Date(shownDue).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }) : '';

    const collapse = () => { if (phase === 'open' || phase === 'enter') { setPhase('closing'); writeCollapsed(user.id, true); } };
    // Opened on purpose: it stays until the user folds it away.
    const expand = () => { setAutoCollapse(false); setPhase('enter'); writeCollapsed(user.id, false); };
    // Starting to fill in a field keeps the card open.
    const engage = event => {
        if (!autoCollapse || !event.target.matches?.('input, textarea, select')) return;
        setAutoCollapse(false);
        if (autoTimer) setKept(true);
    };
    const counting = autoCollapse && autoTimer !== null;
    const onCardAnimationEnd = event => {
        if (event.target !== event.currentTarget) return;
        if (phase === 'enter') setPhase('open');
        else if (phase === 'closing') setPhase('collapsed');
        else if (phase === 'finishing') setPhase('gone');
    };

    if (phase === 'collapsed') {
        // Tucked into the right window edge like the support and notice tabs.
        return (
            <div className={`${isDarkMode ? 'dark' : ''} account-reminder-dock`} data-state="edge">
                <button type="button" onClick={expand} aria-expanded="false" data-attention
                    aria-label={`账号安全待完善${needsPassword && countdown ? `，${countdown}` : ''}，点击展开`}
                    className="account-reminder-tab mc-edge-tab mc-glass">
                    <span className="mc-edge-tab__icon">
                        <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                        <span className="mc-edge-tab__badge" aria-hidden="true">!</span>
                    </span>
                    <span className="mc-edge-tab__label" aria-hidden="true">
                        账号安全{needsPassword && countdown ? ` · ${countdown}` : ''}
                    </span>
                </button>
            </div>
        );
    }

    const animation = phase === 'enter' ? 'acct-card--enter' : phase === 'open' ? '' : 'acct-card--exit';
    return (
        <div className={`${isDarkMode ? 'dark' : ''} account-reminder-dock fixed bottom-5 right-5 z-[150] w-[min(calc(100vw-2.5rem),360px)]`} data-state="open">
            <section role="region" aria-labelledby="account-reminder-title" onAnimationEnd={onCardAnimationEnd} onFocus={engage} onInput={engage}
                className={`acct-glass ${animation} max-h-[calc(100dvh-2.5rem)] overflow-y-auto rounded-3xl p-5`}>
                <header className="flex items-start gap-3">
                    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white shadow-lg shadow-amber-400/30">
                        <KeyRound className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <h2 id="account-reminder-title" className="text-sm font-black text-slate-900 dark:text-white">完善账号安全</h2>
                        <p className="mt-0.5 text-[11px] leading-5 text-slate-600 dark:text-slate-300">
                            {needsPassword
                                ? (dueDate
                                    ? `当前使用的是管理员设置的密码，请在 ${dueDate} 前修改，逾期后需修改密码才能继续使用。`
                                    : '当前使用的是管理员设置的密码，建议尽快修改为只有你知道的新密码。')
                                : needsEmail ? '绑定邮箱后，可使用邮箱验证码登录和找回密码。' : '账号安全设置已完成。'}
                        </p>
                    </div>
                    <button type="button" onClick={collapse} aria-label="收起提醒" title={counting ? `${secondsLeft} 秒后自动收起，点击立即收起` : '收起提醒'} aria-expanded="true"
                        className="acct-collapse-toggle relative -mr-1 -mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-full text-slate-500 transition-colors hover:bg-white/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100">
                        {counting && (
                            // Drains toward the button the card folds into.
                            <svg key={autoTimer.run} aria-hidden="true" viewBox="0 0 32 32" className="acct-timer-ring" style={{ '--acct-timer-ms': `${AUTO_COLLAPSE_MS}ms` }}>
                                <circle className="acct-timer-ring__track" cx="16" cy="16" r="14.5" />
                                <circle className="acct-timer-ring__bar" cx="16" cy="16" r="14.5" pathLength="100" />
                            </svg>
                        )}
                        <ChevronDown className="h-4 w-4" />
                    </button>
                </header>

                <Section show={counting || kept} className="pt-2.5">
                    {/* Once the user starts filling it in, it stays on that message while it folds away. */}
                    <p className={`acct-timer-note ${autoCollapse ? '' : 'is-kept'}`}>
                        {!autoCollapse ? (
                            <><Check aria-hidden="true" className="h-3 w-3" />已保持展开</>
                        ) : (
                            <><Timer aria-hidden="true" className="h-3 w-3" /><b className="tabular-nums">{secondsLeft}</b> 秒后自动收起<span className="acct-timer-note__hint"><span aria-hidden="true" className="opacity-50">·</span>开始填写可保持展开</span></>
                        )}
                    </p>
                </Section>

                <Section show={needsPassword && Boolean(countdown)} className="pt-3">
                    <span className="inline-flex items-center rounded-full border border-amber-200/70 bg-amber-50/70 px-2.5 py-1 text-[11px] font-black text-amber-700 dark:border-amber-400/20 dark:bg-amber-400/10 dark:text-amber-300">
                        {countdown}
                    </span>
                </Section>

                <Section show={needsEmail} className="pt-4">
                    <EmailBindForm onBound={onUserUpdated} />
                </Section>

                <Section show={needsPassword} className={needsEmail ? 'acct-divider mt-1 pt-4' : 'pt-4'}>
                    <PasswordChangeForm onChanged={onPasswordChanged} />
                    <p className="mt-2 text-center text-[10px] text-slate-500 dark:text-slate-400">修改成功后，其他设备上的旧登录会自动失效。</p>
                </Section>
            </section>
        </div>
    );
}
