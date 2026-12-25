import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bot, ChevronLeft, ChevronRight, FolderPlus, FolderInput, Pencil, RefreshCw, X } from 'lucide-react';
import { api } from '../../../utils/api';
import { confirmAction, notify } from '../../../utils/uiFeedback';
import AgentTaskGroups from './AgentTaskGroups';

const empty = { groups: [], entries: [] };
const action = 'mc-button mc-button--secondary mc-button--compact !px-3 !text-xs';
const field = 'h-9 min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-white';
const itemKey = item => item.directory ? 'entry:' + item.flag : 'card:' + item.id;

export function useAgentDirectory(token, admin, links, searchTerm) {
    const [state, setState] = useState(null);
    const [error, setError] = useState('');
    // Loads overlap (group created, moved, renamed); only the newest may apply.
    const latest = useRef(0);
    const load = useCallback(async signal => {
        if (!token || !admin) return;
        const request = ++latest.current;
        const current = () => !signal?.aborted && latest.current === request;
        try {
            const data = await api.get('/paas-v2/groups', { signal, fallback: '智能体分组读取失败' });
            if (current()) { setState({ token, data }); setError(''); }
        } catch (err) { if (current()) setError(err.message); }
    }, [admin, token]);
    useEffect(() => {
        const controller = new AbortController();
        load(controller.signal);
        return () => controller.abort();
    }, [load]);
    const data = admin && token && state?.token === token ? state.data : empty;
    const entries = useMemo(() => {
        const existing = new Set(links.filter(link => link.ssoMethod === 'paasV2').map(link => String(link.paasV2PlugFlag).toLowerCase()));
        const keyword = searchTerm.trim().toLowerCase();
        const names = new Map(data.groups.map(g => [g.id, g.title]));
        return data.entries.filter(row => !existing.has(row.flag.toLowerCase())
            && (!keyword || [row.title, row.flag, names.get(row.groupId)].some(s => s?.toLowerCase().includes(keyword))))
            .map(row => ({ ...row, directory: true, agentGroupId: row.groupId, agentGroupTitle: names.get(row.groupId) }));
    }, [data, links, searchTerm]);
    return { groups: data.groups, entries, load, error: admin ? error : '' };
}

/** Compares Other智能体 with the official square and adds the new agents on confirmation. */
function OfficialRefresh({ busy, setBusy, refresh }) {
    // Leaving the page or hiding the group drops a pending result.
    const shown = useRef(false);
    useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
    const call = body => api.post('/paas-v2/groups/refresh', body, { fallback: '刷新官方智能体失败', timeoutMs: 90_000, retry: 0 });
    const run = async () => {
        if (busy) return;
        setBusy('正在读取官方…');
        try {
            const found = await call({});
            if (!shown.current) return;
            const notes = (found.listed ? `另有 ${found.listed} 个属于软件平台目录，请到对应平台导入。` : '')
                + (found.missing ? `有 ${found.missing} 个已不在官方列表，卡片会保留。` : '');
            if (!found.fresh) return notify(`已是最新，官方共 ${found.total} 个智能体。` + notes, 'success');
            if (!await confirmAction({
                title: `发现 ${found.fresh} 个新智能体`,
                message: found.titles.map(title => '「' + title + '」').join('、') + (found.fresh > found.titles.length ? ' 等' : '')
                    + '将加入 Other智能体。普通用户需授权后可见。' + notes,
                confirmText: '全部加入'
            })) return;
            setBusy('正在加入…');
            const { added } = await call({ apply: true });
            await refresh();
            notify(`已加入 ${added} 个官方智能体`, 'success');
        } catch (err) { notify(err.message, 'error'); }
        finally { setBusy(''); }
    };
    return <button className={action} disabled={!!busy} aria-busy={!!busy} title="从大渔平台读取最新的官方智能体" onClick={run}>
        <RefreshCw size={14} className={busy ? 'animate-spin' : ''} aria-hidden="true" />{busy || '刷新官方智能体'}</button>;
}

export function GroupNameForm({ onSaved, group, onClose }) {
    const [title, setTitle] = useState(group?.title || '');
    const [busy, setBusy] = useState(false);
    const submit = async event => {
        event.preventDefault();
        if (busy || !title.trim()) return;
        setBusy(true);
        try {
            const result = await api.post('/paas-v2/groups', { id: group?.id, title: title.trim() }, { retry: 0, fallback: '保存分组失败' });
            await onSaved(result);
            notify(group ? '已更新分组名称' : '已创建分组「' + result.title + '」', 'success');
            onClose();
        } catch (err) { notify(err.message, 'error'); }
        finally { setBusy(false); }
    };
    return <form onSubmit={submit} className="flex flex-wrap items-center gap-2 py-2">
        <input className={field + ' w-44 flex-auto'} aria-label="分组名称" autoFocus placeholder="输入分组名称" maxLength={50} value={title} onChange={e => setTitle(e.target.value)} />
        <button className="mc-button mc-button--primary mc-button--compact" disabled={!title.trim() || busy}>{group ? '保存名称' : '创建分组'}</button>
        <button type="button" className={action} onClick={onClose} disabled={busy}>取消</button>
    </form>;
}

function DirectoryCard({ item }) {
    const [failed, setFailed] = useState(false);
    return <article className="agent-task-card flex h-full flex-col gap-3 rounded-2xl border bg-white p-4 shadow-sm dark:bg-slate-900">
        <div className="flex items-center gap-3">
            {item.cover && !failed ? <img src={item.cover} referrerPolicy="no-referrer" loading="lazy" onError={() => setFailed(true)} alt="" className="h-12 w-12 shrink-0 rounded-xl object-cover" />
                : <span className="agent-task-module-icon grid h-12 w-12 shrink-0 place-items-center rounded-xl text-white"><Bot size={24} /></span>}
            <h4 className="line-clamp-2 break-words text-sm font-bold text-slate-900 dark:text-white" title={item.title}>{item.title}</h4>
        </div>
        <p className="line-clamp-3 break-words text-xs leading-5 text-slate-500 dark:text-slate-400" title={item.description}>{item.description || '暂无简介'}</p>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500 dark:text-slate-400">
            <span className="max-w-full truncate" title={item.flag}>ID {item.flag}</span>
            <span className="rounded-lg bg-amber-50 px-2 py-1 font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-200">待绑定入口</span>
        </div>
    </article>;
}

const pageSize = 24;
export function AgentGroupBody({ drop, editing, returnedTask, group, directory, manage, refresh, renderTask }) {
    const [operation, setOperation] = useState('');
    const [selection, setSelection] = useState(new Set());
    const [target, setTarget] = useState('');
    const [creating, setCreating] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refreshing, setRefreshing] = useState('');
    const [index, setIndex] = useState(0);
    const [filter, setFilter] = useState('');
    const moving = manage && operation === 'move';
    const selected = group.items.filter(item => selection.has(itemKey(item)));
    const cards = group.items.filter(item => !item.directory);
    const entries = group.items.filter(item => item.directory);
    const source = moving || group.custom ? group.items : entries;
    const returnedIndex = returnedTask && group.custom ? group.items.findIndex(item => item.id === returnedTask) : -1;
    useEffect(() => {
        const offset = returnedIndex;
        if (offset >= 0) setIndex(Math.floor(offset / pageSize));
    }, [returnedIndex]);
    const rows = source.filter(item => !filter.trim() || [item.title, item.flag, item.paasV2PlugFlag].some(value => String(value || '').toLowerCase().includes(filter.trim().toLowerCase())));
    const shownDrop = useRef(null);
    useLayoutEffect(() => {
        if (!drop || shownDrop.current === drop || !group.custom) return;
        const position = group.items.findIndex(item => item.id === drop.id);
        if (position < 0) return;
        shownDrop.current = drop;
        const filtered = rows.findIndex(item => item.id === drop.id);
        if (filtered < 0) setFilter('');
        setIndex(Math.floor((filtered < 0 ? position : filtered) / pageSize));
    }, [drop, group.custom, group.items, rows]);
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.min(pages - 1, index);
    const current = rows.slice(page * pageSize, (page + 1) * pageSize);
    const close = () => { setSelection(new Set()); setOperation(''); setTarget(''); setCreating(false); setFilter(''); setIndex(0); };
    const move = async () => {
        if (!selected.length || !target || busy) return;
        setBusy(true);
        try {
            const result = await api.post('/paas-v2/groups/move', {
                groupId: target === 'reset' ? null : Number(target),
                flags: selected.filter(item => item.directory).map(item => item.flag),
                cards: selected.filter(item => !item.directory).map(item => item.id)
            }, { fallback: '移动智能体失败', retry: 0 });
            close();
            await refresh();
            notify('已移动 ' + result.moved + ' 个智能体', 'success');
        } catch (err) { notify(err.message, 'error'); }
        finally { setBusy(false); }
    };
    return <>
        {manage && <div className="mb-3 flex flex-wrap items-center gap-2">
            {!moving && group.items.length > 0 && <button className={action} disabled={!!refreshing} onClick={() => { setOperation('move'); setIndex(0); }}><FolderInput size={14} />移动智能体</button>}
            {!operation && group.id === 1 && <OfficialRefresh busy={refreshing} setBusy={setRefreshing} refresh={refresh} />}
            {!operation && group.id > 1 && <button className={action} onClick={() => setOperation('rename')}><Pencil size={13} />重命名</button>}
            {operation === 'rename' && <GroupNameForm group={group} onSaved={refresh} onClose={close} />}
            {moving && <>
                <button className={action} disabled={busy} onClick={() => setSelection(new Set(rows.map(itemKey)))}>全选 {rows.length} 项</button>
                <button className={action} onClick={() => setSelection(new Set())}>清空</button>
                <select aria-label="目标分组" className={field + ' max-w-48'} value={target} onChange={e => setTarget(e.target.value)}>
                    <option value="">选择目标分组</option>
                    {directory.groups.filter(g => g.id !== group.id).map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
                    {group.custom && <option value="reset">恢复默认归属</option>}
                </select>
                <button className={action} onClick={() => setCreating(true)}><FolderPlus size={14} />新建分组</button>
                <button className="mc-button mc-button--primary mc-button--compact" disabled={!target || !selected.length || busy} onClick={move}>移动所选 ({selected.length})</button>
                <button aria-label="取消移动" className={action} onClick={close} disabled={busy}><X size={14} /></button>
                {creating && <GroupNameForm onSaved={async g => { await directory.load(); setTarget(String(g.id)); }} onClose={() => setCreating(false)} />}
            </>}
        </div>}
        {!moving && !group.custom && cards.length > 0 && <AgentTaskGroups items={cards} label={group.label} renderTask={renderTask} />}
        {source.length > 0 && <>
            {(moving || source.length > pageSize || filter || entries.length > 0) && <>
            <div className="my-3 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <input aria-label={'搜索' + group.title} placeholder="搜索名称或 ID" className={field + ' w-44'} value={filter} onChange={e => { setFilter(e.target.value); setIndex(0); }} />
                <span className="mr-auto">{moving ? '勾选后移动，保留原软件和进度' : rows.length + ' 个匹配任务'}</span>
                <button className={action} aria-label="上一页" disabled={!page} onClick={() => setIndex(page - 1)}><ChevronLeft size={14} /></button>
                <span className="tabular-nums">{page + 1} / {pages}</span>
                <button className={action} aria-label="下一页" disabled={page + 1 >= pages} onClick={() => setIndex(page + 1)}><ChevronRight size={14} /></button>
            </div>
            </>}
            {!rows.length && <p className="py-5 text-center text-sm text-slate-500">没有匹配的智能体</p>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {current.map(item => {
                    const key = itemKey(item);
                    if (!moving) return item.directory ? <DirectoryCard key={key} item={item} /> : renderTask(item);
                    return <label key={key} className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm has-[:checked]:border-violet-500 has-[:checked]:bg-violet-50 dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:has-[:checked]:bg-violet-950">
                        <input type="checkbox" className="h-4 w-4 shrink-0 accent-violet-600" checked={selection.has(key)} disabled={busy} onChange={() => {
                            const next = new Set(selection);
                            if (next.has(key)) next.delete(key); else next.add(key);
                            setSelection(next);
                        }} />
                        <span className="min-w-0 break-words">{item.title}<small className="block truncate text-slate-500 dark:text-slate-400">{item.directory ? item.flag : item.category + ' · ' + item.paasV2PlugFlag}</small></span>
                    </label>;
                })}
            </div>
        </>}
        {!group.items.length && <p className="py-5 text-center text-sm text-slate-500">{editing ? '将智能体卡片拖到这里' : '从其他分组选择「移动智能体」，即可移到这里。'}</p>}
    </>;
}
