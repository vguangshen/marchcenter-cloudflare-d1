import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Clock3, Loader2, Search, ShieldAlert, VenetianMask, X } from 'lucide-react';
import { api } from '../../utils/api';
import { notify } from '../../utils/uiFeedback';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';

const ROLE_LABELS = { student: '学生', user: '学生', teacher: '教师', admin: '管理员', super_admin: '超级管理员' };
const SEARCH_DELAY_MS = 220;

function relativeTime(iso) {
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} 小时前`;
    return `${Math.round(hours / 24)} 天前`;
}

function AccountRow({ account, selected, onSelect, detail }) {
    const blocked = account.role === 'super_admin' || account.disabled;
    return (
        <li>
            <button type="button" className="impersonate-account" data-selected={selected || undefined}
                disabled={blocked} onClick={() => onSelect(account)} aria-pressed={selected}>
                <span className="impersonate-account__avatar" aria-hidden="true">{account.username.slice(0, 1).toUpperCase()}</span>
                <span className="min-w-0 flex-1 text-left">
                    <span className="impersonate-account__name">{account.username}</span>
                    <span className="impersonate-account__meta">{detail}</span>
                </span>
                <span className="impersonate-account__role">
                    {account.disabled ? '已禁用' : account.role === 'super_admin' ? '不可模拟' : ROLE_LABELS[account.role] || account.role}
                </span>
            </button>
        </li>
    );
}

/**
 * Super administrator tool: pick an account and continue as that person, to
 * see and reproduce exactly what they see. Every session is audited.
 */
export default function ImpersonateDialog({ onClose, onStart }) {
    const titleId = useId();
    const inputRef = useRef(null);
    const [query, setQuery] = useState('');
    const [results, setResults] = useState([]);
    const [searching, setSearching] = useState(false);
    const [recent, setRecent] = useState([]);
    const [selected, setSelected] = useState(null);
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState('');
    const dialogRef = useModalAccessibility(true, () => { if (!starting) onClose(); });

    useEffect(() => { inputRef.current?.focus(); }, []);

    useEffect(() => {
        let cancelled = false;
        api.get('/auth/impersonate/recent', { retry: 0, fallback: '模拟记录暂时不可用' })
            .then(data => { if (!cancelled) setRecent(data.sessions || []); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    const term = query.trim();
    useEffect(() => {
        if (!term) {
            setResults([]);
            setSearching(false);
            return undefined;
        }
        setSearching(true);
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            const params = new URLSearchParams({ view: 'candidates', search: term, pageSize: '6' });
            api.get(`/users?${params}`, { signal: controller.signal, retry: 0, fallback: '搜索账号失败' })
                .then(data => setResults((data.users || []).map(user => ({
                    id: user.id, username: user.username, email: user.email, role: user.role
                }))))
                .catch(caught => { if (caught.name !== 'AbortError') setResults([]); })
                .finally(() => { if (!controller.signal.aborted) setSearching(false); });
        }, SEARCH_DELAY_MS);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [term]);

    // The latest session per account, newest first.
    const recentAccounts = useMemo(() => {
        const seen = new Set();
        return recent.filter(item => !seen.has(item.userId) && seen.add(item.userId)).slice(0, 5);
    }, [recent]);

    const target = selected?.username || term;
    const start = async event => {
        event.preventDefault();
        if (!target || starting) return;
        setStarting(true);
        setError('');
        try {
            await onStart(target);
        } catch (caught) {
            setError(caught.message || '模拟账号失败');
            notify(caught.message || '模拟账号失败', 'error');
            setStarting(false);
        }
    };

    const choose = account => {
        setSelected(account);
        setQuery(account.username);
        setError('');
    };

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--elevated"
            onMouseDown={event => { if (event.target === event.currentTarget && !starting) onClose(); }}>
            <form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
                onSubmit={start} className="mc-modal impersonate-dialog max-w-lg">
                <div className="mc-modal__header">
                    <div className="flex min-w-0 items-center gap-3">
                        <span className="impersonate-dialog__icon" aria-hidden="true"><VenetianMask className="h-5 w-5" /></span>
                        <div className="min-w-0">
                            <h3 id={titleId} className="text-base font-black text-slate-900 dark:text-white">模拟账号</h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400">以对方身份进入，看到的界面与对方完全一致</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} disabled={starting} aria-label="关闭模拟账号窗口" className="mc-icon-button mc-modal__close"><X className="h-5 w-5" /></button>
                </div>

                <div className="mc-modal__body space-y-4">
                    <label className="impersonate-search">
                        <Search className="impersonate-search__icon" aria-hidden="true" />
                        <input ref={inputRef} value={query} maxLength={254} autoComplete="off" spellCheck={false}
                            onChange={event => { setQuery(event.target.value); setSelected(null); setError(''); }}
                            placeholder="输入用户名或邮箱" aria-label="要模拟的用户名或邮箱" className="impersonate-search__input" />
                        {searching && <Loader2 className="impersonate-search__spinner animate-spin" aria-hidden="true" />}
                    </label>

                    {term ? (
                        <section aria-label="搜索结果">
                            {results.length ? (
                                <ul className="impersonate-list">
                                    {results.map(account => (
                                        <AccountRow key={account.id} account={account} selected={selected?.id === account.id}
                                            onSelect={choose} detail={account.email || '未绑定邮箱'} />
                                    ))}
                                </ul>
                            ) : !searching && (
                                <p className="impersonate-empty">没有匹配的账号，也可以直接按回车按用户名或邮箱查找</p>
                            )}
                        </section>
                    ) : recentAccounts.length > 0 && (
                        <section aria-labelledby={`${titleId}-recent`}>
                            <h4 id={`${titleId}-recent`} className="impersonate-section-title"><Clock3 className="h-3.5 w-3.5" aria-hidden="true" />最近模拟</h4>
                            <ul className="impersonate-list">
                                {recentAccounts.map(item => (
                                    <AccountRow key={item.id} account={{ id: item.userId, username: item.username, role: item.role, disabled: item.disabled }}
                                        selected={selected?.id === item.userId} onSelect={choose} detail={relativeTime(item.startedAt)} />
                                ))}
                            </ul>
                        </section>
                    )}

                    <div className="impersonate-notice">
                        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <ul>
                            <li>模拟期间的所有操作都以对方身份进行，并记录发起人与时间。</li>
                            <li>不能修改对方的密码、邮箱和个人设置。</li>
                            <li>最长 2 小时；随时点击底部「退出模拟」回到你的账号。</li>
                        </ul>
                    </div>
                    {error && <p role="alert" className="impersonate-error">{error}</p>}
                </div>

                <div className="mc-modal__footer">
                    <button type="button" onClick={onClose} disabled={starting} className="mc-button mc-button--secondary">取消</button>
                    <button type="submit" disabled={!target || starting} className="mc-button mc-button--primary">
                        {starting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <VenetianMask className="h-4 w-4" aria-hidden="true" />}
                        <span className="impersonate-dialog__submit-label">{starting ? '正在进入…' : target ? `模拟 ${target}` : '开始模拟'}</span>
                    </button>
                </div>
            </form>
        </div>
    );
}
