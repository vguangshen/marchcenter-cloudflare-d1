import React, { useEffect, useState } from 'react';
import { LogOut, VenetianMask } from 'lucide-react';

const ROLE_LABELS = { student: '学生', user: '学生', teacher: '教师', admin: '管理员', super_admin: '超级管理员' };

function formatRemaining(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const seconds = String(total % 60).padStart(2, '0');
    return hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

/**
 * Shown while a super administrator is impersonating an account. The page
 * underneath is exactly what that person sees; this pill and a thin frame
 * around the window are the only additions, so it is never mistaken for the
 * administrator's own session.
 */
export default function ImpersonationBanner({ user, onExit }) {
    const impersonation = user?.impersonation;
    const expiresAt = impersonation ? Date.parse(impersonation.expiresAt) : 0;
    const [now, setNow] = useState(() => Date.now());
    const [leaving, setLeaving] = useState(false);

    useEffect(() => {
        if (!impersonation) return undefined;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [impersonation]);

    // When the session runs out, go back to the administrator's account.
    useEffect(() => {
        if (impersonation && expiresAt && now >= expiresAt) onExit();
    }, [expiresAt, impersonation, now, onExit]);

    if (!impersonation) return null;
    const remaining = expiresAt - now;
    const exit = () => {
        setLeaving(true);
        onExit();
    };

    return (
        <>
            <div className="impersonation-frame" aria-hidden="true" />
            <div className="impersonation-pill" role="status" aria-live="polite">
                <span className="impersonation-pill__icon" aria-hidden="true"><VenetianMask /></span>
                <span className="impersonation-pill__text">
                    <span className="impersonation-pill__label">正在模拟</span>
                    <strong className="impersonation-pill__name" title={user.username}>{user.username}</strong>
                    <span className="impersonation-pill__role">{ROLE_LABELS[user.role] || user.role}</span>
                </span>
                <span className="impersonation-pill__time" title={`由 ${impersonation.adminUsername} 发起，到期后自动退出`}>
                    {formatRemaining(remaining)}
                </span>
                <button type="button" className="impersonation-pill__exit" onClick={exit} disabled={leaving}>
                    <LogOut aria-hidden="true" />
                    {leaving ? '正在返回…' : '退出模拟'}
                </button>
            </div>
        </>
    );
}
