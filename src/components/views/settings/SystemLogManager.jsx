import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    AlertOctagon, AlertTriangle, CheckCheck, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight,
    Copy, Info, Loader2, RefreshCw, ScrollText, Search, Trash2
} from 'lucide-react';
import SettingsPageHeader from './SettingsPageHeader';
import LoadErrorNotice from '../../feedback/LoadErrorNotice';
import { GLASS_INPUT } from '../../../constants/config';
import { api } from '../../../utils/api';
import { confirmAction, notify } from '../../../utils/uiFeedback';

const LEVELS = {
    error: { label: '错误', icon: AlertOctagon, badge: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300', bar: 'bg-rose-500' },
    warning: { label: '警告', icon: AlertTriangle, badge: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300', bar: 'bg-amber-500' },
    info: { label: '记录', icon: Info, badge: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300', bar: 'bg-sky-500' }
};
const STATUSES = [
    { id: 'open', label: '未处理' },
    { id: 'resolved', label: '已处理' },
    { id: 'all', label: '全部' }
];
const SEARCH_DELAY_MS = 300;

// Stored as UTC "YYYY-MM-DD HH:MM:SS".
function parseLogTime(value) {
    if (!value) return null;
    const text = String(value).replace(' ', 'T');
    const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`);
    return Number.isNaN(date.getTime()) ? null : date;
}

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
});

function formatLogTime(value) {
    const date = parseLogTime(value);
    return date ? timeFormatter.format(date) : '—';
}

function relativeLogTime(value, now = Date.now()) {
    const date = parseLogTime(value);
    if (!date) return '';
    const minutes = Math.round((now - date.getTime()) / 60_000);
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} 小时前`;
    const days = Math.round(hours / 24);
    return days < 30 ? `${days} 天前` : formatLogTime(value);
}

// Whose side a platform launch failure was on, as the server classified it.
const FAILURE_SIDE_STYLES = {
    platform: 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
    config: 'bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300',
    client: 'bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300'
};

function LogEntry({ entry, expanded, onToggle, onResolve, resolving, disabled }) {
    const level = LEVELS[entry.level] || LEVELS.error;
    const failure = entry.details?.failure && typeof entry.details.failure === 'object' ? entry.details.failure : null;
    const failureSide = failure && Object.hasOwn(FAILURE_SIDE_STYLES, failure.side) ? failure.side : null;
    const LevelIcon = level.icon;
    const detailsId = `system-log-${entry.id}`;
    const copyRequestId = async () => {
        try {
            await navigator.clipboard.writeText(entry.requestId);
            notify('已复制请求编号', 'success');
        } catch {
            notify('复制失败，请手动选择', 'warning');
        }
    };
    return (
        <li className={`relative overflow-hidden rounded-2xl border bg-white/80 dark:bg-slate-900/70 ${entry.resolvedAt ? 'border-slate-200/70 opacity-80 dark:border-slate-800' : 'border-slate-200 dark:border-slate-700'}`}>
            <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${level.bar}`} />
            <div className="flex flex-col gap-2 p-3 pl-4 sm:flex-row sm:items-start">
                <button type="button" onClick={onToggle} aria-expanded={expanded} aria-controls={detailsId}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left">
                    <ChevronDown aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                    <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-black ${level.badge}`}>
                                <LevelIcon aria-hidden="true" className="h-3 w-3" />{level.label}
                            </span>
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">{entry.categoryLabel}</span>
                            {failureSide && (
                                <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${FAILURE_SIDE_STYLES[failureSide]}`} title="问题出在哪一方">
                                    {failure.sideLabel || failureSide}
                                </span>
                            )}
                            {entry.occurrences > 1 && (
                                <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[11px] font-black text-white tabular-nums dark:bg-slate-200 dark:text-slate-900" title={`首次 ${formatLogTime(entry.firstSeenAt)}`}>
                                    ×{entry.occurrences}
                                </span>
                            )}
                            {entry.resolvedAt && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                                    <CheckCircle2 aria-hidden="true" className="h-3 w-3" />已处理
                                </span>
                            )}
                        </span>
                        <span className={`mt-1.5 block break-words text-sm font-bold text-slate-800 dark:text-slate-100 ${expanded ? '' : 'line-clamp-2'}`}>{entry.message}</span>
                        <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="font-mono">{entry.source}</span>
                            {entry.username && <span>用户 {entry.username}</span>}
                            {entry.competitionId && <span>卡片 {entry.competitionTitle || `#${entry.competitionId}`}</span>}
                            <span title={formatLogTime(entry.lastSeenAt)}>最近 {relativeLogTime(entry.lastSeenAt)}</span>
                        </span>
                    </span>
                </button>
                {!entry.resolvedAt && (
                    <button type="button" onClick={() => onResolve(entry)} disabled={disabled} aria-busy={resolving}
                        className="mc-button mc-button--secondary mc-button--compact shrink-0 self-end !text-[11px] sm:self-start">
                        {resolving ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck aria-hidden="true" className="h-3.5 w-3.5" />}
                        标记已处理
                    </button>
                )}
            </div>
            {expanded && (
                <div id={detailsId} className="border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-950/40">
                    <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
                        <div className="flex gap-2"><dt className="shrink-0 text-slate-400">首次出现</dt><dd className="tabular-nums">{formatLogTime(entry.firstSeenAt)}</dd></div>
                        <div className="flex gap-2"><dt className="shrink-0 text-slate-400">最近出现</dt><dd className="tabular-nums">{formatLogTime(entry.lastSeenAt)}</dd></div>
                        <div className="flex gap-2"><dt className="shrink-0 text-slate-400">出现次数</dt><dd className="tabular-nums">{entry.occurrences}</dd></div>
                        {entry.statusCode && <div className="flex gap-2"><dt className="shrink-0 text-slate-400">响应状态</dt><dd className="tabular-nums">{entry.statusCode}</dd></div>}
                        {entry.requestId && (
                            <div className="flex min-w-0 items-center gap-2 sm:col-span-2">
                                <dt className="shrink-0 text-slate-400">请求编号</dt>
                                <dd className="min-w-0 truncate font-mono" title="用户看到“服务器内部错误”时附带的编号">{entry.requestId}</dd>
                                <button type="button" onClick={copyRequestId} aria-label="复制请求编号" className="shrink-0 rounded-md p-1 text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800">
                                    <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        )}
                        {failure?.message && <div className="flex gap-2 sm:col-span-2"><dt className="shrink-0 text-slate-400">用户看到</dt><dd className="min-w-0 break-words">{failure.message}</dd></div>}
                        {failure?.platformDetail && <div className="flex gap-2 sm:col-span-2"><dt className="shrink-0 text-slate-400">平台原文</dt><dd className="min-w-0 whitespace-pre-wrap break-all">{String(failure.platformDetail)}</dd></div>}
                        {failure?.platformMessage && failure.platformMessage !== failure.platformDetail && <div className="flex gap-2 sm:col-span-2"><dt className="shrink-0 text-slate-400">平台原话</dt><dd className="min-w-0 break-words">{failure.platformMessage}</dd></div>}
                        {failure?.targetHost && <div className="flex min-w-0 gap-2"><dt className="shrink-0 text-slate-400">平台地址</dt><dd className="min-w-0 truncate font-mono">{failure.targetHost}</dd></div>}
                        {failure?.code && <div className="flex min-w-0 gap-2"><dt className="shrink-0 text-slate-400">错误代码</dt><dd className="min-w-0 truncate font-mono">{failure.code}</dd></div>}
                        {entry.resolvedAt && <div className="flex gap-2 sm:col-span-2"><dt className="shrink-0 text-slate-400">处理</dt><dd>{entry.resolvedBy} · {formatLogTime(entry.resolvedAt)}</dd></div>}
                    </dl>
                    {entry.details && (
                        <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-slate-900 p-3 font-mono text-[11px] leading-5 text-slate-100">{JSON.stringify(entry.details, null, 2)}</pre>
                    )}
                </div>
            )}
        </li>
    );
}

export default function SystemLogManager({ active = true }) {
    const [filters, setFilters] = useState({ status: 'open', level: '', category: '' });
    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [expandedId, setExpandedId] = useState(null);
    const [busy, setBusy] = useState('');
    const requestRef = useRef(0);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setSearch(searchInput.trim());
            setPage(1);
        }, SEARCH_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [searchInput]);

    const load = useCallback(async () => {
        const request = ++requestRef.current;
        setLoading(true);
        setLoadError('');
        try {
            const query = new URLSearchParams({ status: filters.status, page: String(page), pageSize: '20' });
            if (filters.level) query.set('level', filters.level);
            if (filters.category) query.set('category', filters.category);
            if (search) query.set('q', search);
            const result = await api.get(`/system-logs?${query}`, { fallback: '日志读取失败' });
            if (request !== requestRef.current) return;
            setData(result);
            if (result.page !== page) setPage(result.page);
        } catch (error) {
            if (request === requestRef.current) setLoadError(error.message || '日志读取失败');
        } finally {
            if (request === requestRef.current) setLoading(false);
        }
    }, [filters, page, search]);

    // Reload whenever the page is shown or its filters change.
    useEffect(() => {
        if (active) void load();
    }, [active, load]);
    // After an action, reload with the filters on screen by then, not the
    // ones from when the button was pressed.
    const loadRef = useRef(load);
    useEffect(() => {
        loadRef.current = load;
    }, [load]);

    const changeFilter = (name, value) => {
        setFilters(previous => ({ ...previous, [name]: value }));
        setPage(1);
        setExpandedId(null);
    };

    // One action at a time; every action button is disabled while one runs.
    const busyRef = useRef(false);
    const runAction = async (kind, action, failure) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(kind);
        try {
            await action();
            await loadRef.current();
        } catch (error) {
            notify(error.message || failure, 'error');
        } finally {
            busyRef.current = false;
            setBusy('');
        }
    };

    const resolve = id => runAction(`resolve:${id}`, () => (
        api.post('/system-logs/resolve', { ids: [id] }, { fallback: '标记失败', retry: 0 })
    ), '标记失败');

    const resolveAll = async () => {
        if (busyRef.current) return;
        const scope = { level: filters.level, category: filters.category, q: search };
        if (!await confirmAction({
            title: '全部标记为已处理',
            message: '当前筛选条件（级别、类别和搜索词）下的所有未处理日志都会标记为已处理，包括其他页的。之后再次出现的问题会重新记录。',
            confirmText: '全部标记'
        })) return;
        await runAction('resolve', async () => {
            const result = await api.post('/system-logs/resolve', { all: true, filters: scope }, { fallback: '标记失败', retry: 0 });
            notify(`已标记 ${result.count} 条日志`, 'success');
        }, '标记失败');
    };

    const clearResolved = async () => {
        if (busyRef.current) return;
        if (!await confirmAction({
            title: '清空已处理日志',
            message: `全部 ${resolvedCount} 条已处理的日志都会被永久删除（不受当前筛选影响），无法恢复。未处理的日志不受影响。`,
            confirmText: '清空',
            danger: true
        })) return;
        await runAction('clear', async () => {
            const result = await api.delete('/system-logs/resolved', { fallback: '清空失败', retry: 0 });
            notify(`已删除 ${result.count} 条已处理日志`, 'success');
        }, '清空失败');
    };

    const summary = data?.summary?.open || { error: 0, warning: 0, info: 0 };
    const items = data?.items || [];
    const categories = data?.categories || [];
    const openErrors = summary.error || 0;
    const resolvedCount = data?.summary?.resolved || 0;
    // The bulk actions cover every matching entry, not only this page.
    const canResolveAll = filters.status === 'open'
        ? (data?.total || 0) > 0
        : (summary.error || 0) + (summary.warning || 0) + (summary.info || 0) > 0;

    return (
        <div className="space-y-5">
            <SettingsPageHeader
                icon={ScrollText}
                title="日志管理"
                badge={openErrors ? `${openErrors} 个未处理错误` : null}
                description="后台接口报错、定时任务和到期自动删班的记录。同类问题合并计数；标记已处理后若再次出现，会重新记录。已处理的日志保留 30 天，所有日志最多保留 90 天。"
                actions={(
                    <button type="button" onClick={() => load()} disabled={loading} aria-busy={loading} className="mc-button mc-button--secondary mc-button--compact">
                        <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
                    </button>
                )}
            />

            <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {Object.entries(LEVELS).map(([id, level]) => {
                    const Icon = level.icon;
                    const selected = filters.level === id && filters.status === 'open';
                    return (
                        <button key={id} type="button" aria-pressed={selected}
                            onClick={() => { changeFilter('status', 'open'); changeFilter('level', selected ? '' : id); }}
                            className={`flex flex-col items-start gap-1.5 rounded-2xl border p-3 text-left transition sm:flex-row sm:items-center sm:gap-2 ${selected ? 'border-slate-900 bg-white shadow-sm dark:border-slate-200 dark:bg-slate-900' : 'border-slate-200 bg-white/60 hover:bg-white dark:border-slate-800 dark:bg-slate-900/50'}`}>
                            <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${level.badge}`}><Icon aria-hidden="true" className="h-4 w-4" /></span>
                            <span className="min-w-0">
                                <span className="block text-lg font-black leading-tight tabular-nums text-slate-900 dark:text-white">{summary[id] || 0}</span>
                                <span className="block text-[11px] font-bold text-slate-500">未处理{level.label}</span>
                            </span>
                        </button>
                    );
                })}
            </div>

            <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
                <div role="group" aria-label="处理状态" className="flex shrink-0 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
                    {STATUSES.map(status => (
                        <button key={status.id} type="button" aria-pressed={filters.status === status.id} onClick={() => changeFilter('status', status.id)}
                            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${filters.status === status.id ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}>
                            {status.label}
                        </button>
                    ))}
                </div>
                <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-[auto_auto_1fr]">
                    <select aria-label="级别" value={filters.level} onChange={event => changeFilter('level', event.target.value)} className={`${GLASS_INPUT} mc-input--compact h-10 rounded-xl px-3 text-xs font-bold`}>
                        <option value="">全部级别</option>
                        {Object.entries(LEVELS).map(([id, level]) => <option key={id} value={id}>{level.label}</option>)}
                    </select>
                    <select aria-label="类别" value={filters.category} onChange={event => changeFilter('category', event.target.value)} className={`${GLASS_INPUT} mc-input--compact h-10 rounded-xl px-3 text-xs font-bold`}>
                        <option value="">全部类别</option>
                        {categories.map(category => (
                            <option key={category.id} value={category.id}>
                                {category.label}{data?.summary?.categories?.[category.id] ? `（${data.summary.categories[category.id]} 未处理）` : ''}
                            </option>
                        ))}
                    </select>
                    <label className="relative col-span-2 sm:col-span-1">
                        <span className="sr-only">搜索日志</span>
                        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 z-10 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                        <input type="search" value={searchInput} onChange={event => setSearchInput(event.target.value)} placeholder="搜索报错内容、接口、用户或请求编号"
                            className={`${GLASS_INPUT} mc-input--compact h-10 w-full rounded-xl pl-8 pr-3 text-xs`} />
                    </label>
                </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-500" aria-live="polite">
                    {data ? `共 ${data.total} 条` : loading ? '正在读取…' : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                    {filters.status !== 'resolved' && (
                        <button type="button" onClick={resolveAll} disabled={Boolean(busy) || !canResolveAll} className="mc-button mc-button--secondary mc-button--compact !text-xs">
                            {busy === 'resolve' ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck aria-hidden="true" className="h-3.5 w-3.5" />}
                            全部标记为已处理
                        </button>
                    )}
                    {filters.status !== 'open' && (
                        <button type="button" onClick={clearResolved} disabled={Boolean(busy) || resolvedCount === 0} className="mc-button mc-button--danger mc-button--compact !text-xs">
                            {busy === 'clear' ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />}
                            清空已处理
                        </button>
                    )}
                </div>
            </div>

            <LoadErrorNotice message={loadError} onRetry={() => load()} />

            {!data && loading ? (
                <div className="flex min-h-[240px] items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-indigo-500" /></div>
            ) : items.length === 0 && !loadError ? (
                <div className="flex min-h-[240px] flex-col items-center justify-center gap-2 rounded-3xl border border-dashed border-slate-300 text-center dark:border-slate-700">
                    <CheckCircle2 aria-hidden="true" className="h-8 w-8 text-emerald-500" />
                    <p className="text-sm font-bold text-slate-600 dark:text-slate-300">
                        {filters.status === 'open' && !filters.level && !filters.category && !search ? '没有未处理的日志，后台运行正常' : '没有符合条件的日志'}
                    </p>
                </div>
            ) : (
                <ul className={`space-y-2 transition-opacity ${loading ? 'opacity-60' : ''}`}>
                    {items.map(entry => (
                        <LogEntry key={entry.id} entry={entry}
                            expanded={expandedId === entry.id}
                            onToggle={() => setExpandedId(current => current === entry.id ? null : entry.id)}
                            onResolve={item => resolve(item.id)}
                            resolving={busy === `resolve:${entry.id}`}
                            disabled={Boolean(busy)} />
                    ))}
                </ul>
            )}

            {data && data.totalPages > 1 && (
                <nav aria-label="日志分页" className="flex items-center justify-center gap-3">
                    <button type="button" onClick={() => setPage(current => Math.max(1, current - 1))} disabled={page <= 1 || loading} aria-label="上一页" className="mc-button mc-button--secondary mc-button--compact">
                        <ChevronLeft aria-hidden="true" className="h-4 w-4" />
                    </button>
                    <span className="text-xs font-bold tabular-nums text-slate-600 dark:text-slate-300">{data.page} / {data.totalPages}</span>
                    <button type="button" onClick={() => setPage(current => Math.min(data.totalPages, current + 1))} disabled={page >= data.totalPages || loading} aria-label="下一页" className="mc-button mc-button--secondary mc-button--compact">
                        <ChevronRight aria-hidden="true" className="h-4 w-4" />
                    </button>
                </nav>
            )}
        </div>
    );
}
