import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Clock3, Loader2, Search, ShieldAlert, Users, VenetianMask, X } from 'lucide-react';
import { api } from '../../utils/api';
import { notify } from '../../utils/uiFeedback';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';

const ROLE_LABELS = { student: '学生', user: '学生', teacher: '教师', admin: '管理员', super_admin: '超级管理员' };
const ROLE_FILTERS = [
    { value: 'all', label: '全部', roles: 'student,teacher,admin' },
    { value: 'student', label: '学生', roles: 'student' },
    { value: 'teacher', label: '教师', roles: 'teacher' },
    { value: 'admin', label: '管理员', roles: 'admin' }
];
const SEARCH_DELAY_MS = 220;
const PAGE_SIZE = 20;
// Load the next page when the list is scrolled to within this many pixels of its end.
const LOAD_MORE_THRESHOLD = 80;

function relativeTime(iso) {
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} 小时前`;
    return `${Math.round(hours / 24)} 天前`;
}

function AccountRow({ account, selected, onSelect, onStart, detail }) {
    const blocked = account.role === 'super_admin' || account.disabled;
    return (
        <li>
            <button type="button" className="impersonate-account" data-selected={selected || undefined}
                disabled={blocked} onClick={() => onSelect(account)} onDoubleClick={() => onStart(account)}
                aria-pressed={selected} title={blocked ? undefined : '双击直接开始模拟'}>
                <span className="impersonate-account__avatar" aria-hidden="true">{account.username.slice(0, 1).toUpperCase()}</span>
                <span className="min-w-0 flex-1 text-left">
                    <span className="impersonate-account__name">{account.username}</span>
                    <span className="impersonate-account__meta">{detail}</span>
                </span>
                <span className="impersonate-account__role" data-role={account.disabled ? 'disabled' : account.role}>
                    {account.disabled ? '已禁用' : account.role === 'super_admin' ? '不可模拟' : ROLE_LABELS[account.role] || account.role}
                </span>
            </button>
        </li>
    );
}

const accountDetail = account => [account.className, account.email || '未绑定邮箱'].filter(Boolean).join(' · ');

/**
 * Super administrator tool: pick an account and continue as that person, to
 * see and reproduce exactly what they see. Every session is audited.
 */
export default function ImpersonateDialog({ onClose, onStart }) {
    const titleId = useId();
    const inputRef = useRef(null);
    const [query, setQuery] = useState('');
    const [roleFilter, setRoleFilter] = useState('all');
    const [accounts, setAccounts] = useState({ items: [], total: 0, page: 0, hasMore: false, loading: true, key: '' });
    const [recent, setRecent] = useState([]);
    const [selected, setSelected] = useState(null);
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState('');
    const dialogRef = useModalAccessibility(true, () => { if (!starting) onClose(); });
    const requestRef = useRef(null);

    useEffect(() => { inputRef.current?.focus(); }, []);

    useEffect(() => {
        let cancelled = false;
        api.get('/auth/impersonate/recent', { retry: 0, fallback: '模拟记录暂时不可用' })
            .then(data => { if (!cancelled) setRecent(data.sessions || []); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    const term = query.trim();
    const listKey = `${roleFilter}\u0000${term}`;

    // Fetches one page of accounts for the current search and role filter.
    // A newer request aborts the older one, so results never arrive out of order.
    const loadPage = useCallback((page, key) => {
        requestRef.current?.abort();
        const controller = new AbortController();
        requestRef.current = controller;
        const [role, search] = key.split('\u0000');
        const params = new URLSearchParams({
            view: 'candidates', search, pageSize: String(PAGE_SIZE), page: String(page),
            role: ROLE_FILTERS.find(item => item.value === role).roles
        });
        setAccounts(current => ({ ...current, loading: true, key }));
        api.get(`/users?${params}`, { signal: controller.signal, retry: 0, fallback: '读取账号列表失败' })
            .then(data => {
                const items = (data.users || []).map(user => ({
                    id: user.id, username: user.username, email: user.email, role: user.role,
                    disabled: Boolean(Number(user.is_disabled)), className: user.class_name || ''
                }));
                setAccounts(current => ({
                    items: page === 1 ? items : [...current.items, ...items.filter(item => !current.items.some(old => old.id === item.id))],
                    total: Number(data.total) || 0,
                    page,
                    hasMore: page < (Number(data.totalPages) || 1),
                    loading: false,
                    key
                }));
            })
            .catch(caught => {
                if (caught.name === 'AbortError') return;
                setAccounts(current => ({ ...current, loading: false, hasMore: false, failed: true }));
            });
    }, []);

    // Reload from the first page when the search or filter changes; typing is debounced.
    useEffect(() => {
        const timer = window.setTimeout(() => loadPage(1, listKey), term ? SEARCH_DELAY_MS : 0);
        return () => window.clearTimeout(timer);
    }, [listKey, loadPage, term]);

    useEffect(() => () => requestRef.current?.abort(), []);

    const loadMore = event => {
        const list = event.currentTarget;
        if (accounts.loading || !accounts.hasMore) return;
        if (list.scrollHeight - list.scrollTop - list.clientHeight < LOAD_MORE_THRESHOLD) loadPage(accounts.page + 1, listKey);
    };

    // The latest session per account, newest first.
    const recentAccounts = useMemo(() => {
        const seen = new Set();
        return recent.filter(item => !seen.has(item.userId) && seen.add(item.userId)).slice(0, 3);
    }, [recent]);
    const showRecent = !term && roleFilter === 'all' && recentAccounts.length > 0;
    const stale = accounts.key !== listKey;

    const target = selected?.username || term;
    const begin = async username => {
        if (!username || starting) return;
        setStarting(true);
        setError('');
        try {
            await onStart(username);
        } catch (caught) {
            setError(caught.message || '模拟账号失败');
            notify(caught.message || '模拟账号失败', 'error');
            setStarting(false);
        }
    };
    const submit = event => {
        event.preventDefault();
        begin(target);
    };

    const choose = account => {
        setSelected(account);
        setError('');
    };
    const startWith = account => {
        setSelected(account);
        begin(account.username);
    };

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--elevated"
            onMouseDown={event => { if (event.target === event.currentTarget && !starting) onClose(); }}>
            <form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
                onSubmit={submit} className="mc-modal impersonate-dialog max-w-lg">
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

                <div className="mc-modal__body space-y-3">
                    <label className="impersonate-search">
                        <Search className="impersonate-search__icon" aria-hidden="true" />
                        <input ref={inputRef} value={query} maxLength={254} autoComplete="off" spellCheck={false}
                            onChange={event => { setQuery(event.target.value); setSelected(null); setError(''); }}
                            placeholder="输入用户名或邮箱" aria-label="要模拟的用户名或邮箱" className="impersonate-search__input" />
                        {accounts.loading && <Loader2 className="impersonate-search__spinner animate-spin" aria-hidden="true" />}
                    </label>

                    <div className="impersonate-filters">
                        <div role="radiogroup" aria-label="按身份筛选" className="impersonate-filters__group">
                            {ROLE_FILTERS.map(item => (
                                <button key={item.value} type="button" role="radio" aria-checked={roleFilter === item.value}
                                    className="impersonate-filter" data-active={roleFilter === item.value || undefined}
                                    onClick={() => { setRoleFilter(item.value); setSelected(null); }}>
                                    {item.label}
                                </button>
                            ))}
                        </div>
                        {!stale && !accounts.loading && <span className="impersonate-filters__count">共 {accounts.total} 个</span>}
                    </div>

                    <div className="impersonate-scroll" onScroll={loadMore} aria-busy={accounts.loading}>
                        {showRecent && (
                            <section aria-labelledby={`${titleId}-recent`} className="mb-3">
                                <h4 id={`${titleId}-recent`} className="impersonate-section-title"><Clock3 className="h-3.5 w-3.5" aria-hidden="true" />最近模拟</h4>
                                <ul className="impersonate-list">
                                    {recentAccounts.map(item => (
                                        <AccountRow key={`recent-${item.id}`} account={{ id: item.userId, username: item.username, role: item.role, disabled: item.disabled }}
                                            selected={selected?.id === item.userId} onSelect={choose} onStart={startWith} detail={relativeTime(item.startedAt)} />
                                    ))}
                                </ul>
                            </section>
                        )}
                        <section aria-labelledby={`${titleId}-accounts`}>
                            <h4 id={`${titleId}-accounts`} className="impersonate-section-title">
                                <Users className="h-3.5 w-3.5" aria-hidden="true" />{term ? '搜索结果' : '全部账号'}
                            </h4>
                            {accounts.items.length > 0 && (
                                <ul className="impersonate-list" style={stale ? { opacity: .55 } : undefined}>
                                    {accounts.items.map(account => (
                                        <AccountRow key={account.id} account={account} selected={selected?.id === account.id}
                                            onSelect={choose} onStart={startWith} detail={accountDetail(account)} />
                                    ))}
                                </ul>
                            )}
                            {accounts.loading && !accounts.items.length && (
                                <p className="impersonate-empty"><Loader2 className="mx-auto h-4 w-4 animate-spin" aria-label="正在加载" /></p>
                            )}
                            {!accounts.loading && !stale && !accounts.items.length && (
                                <p className="impersonate-empty">
                                    {accounts.failed ? '账号列表读取失败，请稍后再试' : term ? '没有匹配的账号，也可以直接按回车按用户名或邮箱查找' : '没有可模拟的账号'}
                                </p>
                            )}
                            {accounts.loading && accounts.items.length > 0 && accounts.page > 0 && !stale && (
                                <p className="impersonate-more"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />正在加载更多</p>
                            )}
                            {!accounts.loading && !accounts.hasMore && accounts.items.length > PAGE_SIZE && (
                                <p className="impersonate-more">已显示全部 {accounts.items.length} 个账号</p>
                            )}
                        </section>
                    </div>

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
