import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Save, Bot, RefreshCw, CheckSquare, Square, Inbox, Loader2, Plus, Edit2, Trash2, Ellipsis, Cloud, Eraser, Layers3, FolderPlus, ArrowDownToLine } from 'lucide-react';
import { GLASS_INPUT } from '../../constants/config';
import { api } from '../../utils/api';
import { confirmAction, notify } from '../../utils/uiFeedback';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { useModalSizeTransition } from '../../hooks/useModalSizeTransition';
import WindowTransition from '../feedback/WindowTransition';
import { parseSsoConfig } from './competitionEditConfig';
import {
    AGENT_PLATFORM_THEMES, DEFAULT_AGENT_PLATFORMS, DEFAULT_AGENT_PLATFORM_THEME,
    getAgentPlatformTheme, normalizeAgentPlatforms, normalizeAgentPlatformTheme, normalizePlatformKey
} from '../../utils/paasV2Platforms';

const EMPTY_ITEMS = Object.freeze([]);
const OTHER_GROUP_ID = 1;
const samePlatform = (left, right) => normalizePlatformKey(left) !== '' && normalizePlatformKey(left) === normalizePlatformKey(right);
const taskKey = (softwareUnique, plugFlag) => `${normalizePlatformKey(softwareUnique)}\u0000${normalizePlatformKey(plugFlag)}`;
const EMPTY_BOX_FORM = Object.freeze({ code: '', name: '', softwareUnique: '', theme: DEFAULT_AGENT_PLATFORM_THEME });

function normalizeStoredTasks(links) {
    return new Set(links.filter(link => link.ssoMethod === 'paasV2')
        .filter(link => (link.paasV2PlugFlag || link.plugFlag) && (link.paasV2SoftwareUnique || link.softwareUnique))
        .map(link => taskKey(link.paasV2SoftwareUnique || link.softwareUnique, link.paasV2PlugFlag || link.plugFlag)));
}

// One card in the strip of agent boxes. A software platform box shows how much
// of its catalog is imported; a custom box (a display group) has no catalog and
// shows how many agents it holds instead.
function BoxCard({ box, active, menuOpen, disabled, onSelect, onToggleMenu, onEdit, onDelete }) {
    const theme = getAgentPlatformTheme(box.theme);
    const manageable = box.kind === 'platform' || box.id !== OTHER_GROUP_ID;
    return <div data-agent-box={box.key} className={`relative w-[184px] shrink-0 rounded-2xl border transition ${active ? 'border-violet-300 bg-violet-50 shadow-sm dark:border-violet-500/60 dark:bg-violet-950/40' : 'border-slate-200 bg-white hover:border-violet-200 hover:bg-violet-50/40 dark:border-slate-700 dark:bg-slate-900'} ${disabled ? 'opacity-60' : ''}`}>
        <button type="button" disabled={disabled} onClick={() => onSelect(box)} aria-pressed={active} className="block w-full rounded-2xl p-3 pr-10 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500">
            <b className="flex min-w-0 items-center gap-1.5 text-xs text-slate-800 dark:text-slate-100">
                <span className="truncate">{box.code || box.name}</span>
                {box.kind === 'platform'
                    ? <span aria-label={box.status === 'green' ? '任务已全部导入' : box.status === 'yellow' ? '部分任务已导入' : '尚未导入任务'} className={`inline-block h-2 w-2 shrink-0 rounded-full ${box.status === 'green' ? 'bg-emerald-500' : box.status === 'yellow' ? 'bg-yellow-400' : 'bg-red-500'}`} />
                    : <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-px text-[9px] font-bold text-slate-500 dark:bg-slate-800 dark:text-slate-400">{box.id === OTHER_GROUP_ID ? '默认框' : '自定义框'}</span>}
            </b>
            <small className="mt-1 block truncate text-[10px] leading-4 text-slate-400" title={box.name}>{box.kind === 'platform' || box.code ? box.name : box.taskCount ? `${box.taskCount} 个智能体` : '空白框 · 可拖入智能体'}</small>
            <span className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-bold text-slate-400"><i className="h-2 w-2 rounded-full" style={{ background: theme.gradient }} />{theme.label}</span>
        </button>
        {manageable && (!menuOpen ? <button type="button" disabled={disabled} onClick={() => onToggleMenu(box)} aria-label={`${box.kind === 'platform' ? '管理软件平台' : '管理智能体框'} ${box.name}`} aria-expanded={false} className="absolute right-2 top-2 rounded-lg p-1.5 text-slate-400 hover:bg-white hover:text-violet-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"><Ellipsis className="h-4 w-4" /></button>
            : <div className="absolute right-2 top-2 z-20 flex gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-lg" role="group" aria-label={`${box.name} 操作`}>
                <button type="button" disabled={disabled} onClick={() => onEdit(box)} aria-label={`编辑 ${box.name}`} className="rounded-lg p-1.5 text-indigo-600 hover:bg-indigo-50"><Edit2 className="h-3.5 w-3.5" /></button>
                <button type="button" disabled={disabled} onClick={() => onDelete(box)} aria-label={`删除 ${box.name}`} className="rounded-lg p-1.5 text-red-600 hover:bg-red-50"><Trash2 className="h-3.5 w-3.5" /></button>
                <button type="button" disabled={disabled} onClick={() => onToggleMenu(box)} aria-label={`关闭 ${box.name} 操作`} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-3.5 w-3.5" /></button>
            </div>)}
    </div>;
}

// The agent window: every box on the dashboard (software platforms and custom
// boxes) sits in one strip. The selected box is where imported tasks go; a
// platform box imports its own catalog, a custom box imports from any platform
// catalog. A box added without softwareUnique starts empty, to be filled later
// by dragging agents in edit mode.
//
// initialBoxAction: 'new' opens the add-box form, 'group:<id>' edits that box.
const TaskAppModal = ({ isOpen, onClose, onSave, onCatalogRefreshed, onPlatformsChange = () => {}, platforms = DEFAULT_AGENT_PLATFORMS, initialData = null, initialSoftwareUnique = '', initialPlatformSoftwareUnique = '', ssoConfigs = EMPTY_ITEMS, existingLinks = EMPTY_ITEMS, agentGroups = EMPTY_ITEMS, initialBoxAction = '', onGroupsChange }) => {
    const paasConfig = useMemo(() => {
        const row = ssoConfigs.find(item => parseSsoConfig(item).method === 'paasV2');
        return row ? parseSsoConfig(row) : {};
    }, [ssoConfigs]);
    const paasConfigRef = useRef(paasConfig);
    paasConfigRef.current = paasConfig;
    const storedKeys = useMemo(() => normalizeStoredTasks(existingLinks), [existingLinks]);
    const allPlatforms = useMemo(() => normalizeAgentPlatforms(platforms), [platforms]);
    // The catalog source; with a custom box selected it is the platform to import from.
    const [softwareUnique, setSoftwareUnique] = useState('scyxcjrh');
    // The selected custom box, or null when a platform box is selected.
    const [groupBoxId, setGroupBoxId] = useState(null);
    const [catalogTasks, setCatalogTasks] = useState([]);
    const [selectedKeys, setSelectedKeys] = useState(() => new Set());
    const [catalogLoading, setCatalogLoading] = useState(false);
    const [catalogError, setCatalogError] = useState('');
    const [missingTaskCount, setMissingTaskCount] = useState(0);
    const [catalogFallback, setCatalogFallback] = useState(false);
    const [moduleSync, setModuleSync] = useState(null);
    const [importing, setImporting] = useState(false);
    const [saving, setSaving] = useState(false);
    const [importProgress, setImportProgress] = useState(null);
    const [boxForm, setBoxForm] = useState(EMPTY_BOX_FORM);
    const [showBoxForm, setShowBoxForm] = useState(false);
    const [menuKey, setMenuKey] = useState(null);
    const [editingBuiltin, setEditingBuiltin] = useState(false);
    const [editingSoftwareUnique, setEditingSoftwareUnique] = useState(null);
    const [editingGroupId, setEditingGroupId] = useState(null);
    const [boxSaving, setBoxSaving] = useState(false);
    // Opened to add or edit a box: read no catalog until a box is chosen.
    const [catalogDeferred, setCatalogDeferred] = useState(false);
    const catalogRequestRef = useRef(0);
    const catalogAbortRef = useRef(null);
    const initialPlatformRef = useRef('');
    const initialBoxRef = useRef('');
    const catalogPlatform = useMemo(() => allPlatforms.find(item => samePlatform(item.softwareUnique, softwareUnique)), [allPlatforms, softwareUnique]);
    const selectedGroup = groupBoxId === null ? null : agentGroups.find(group => group.id === groupBoxId) || null;
    const [formData, setFormData] = useState({});
    const operationRef = useRef(false);
    const busy = importing || saving || boxSaving || Boolean(moduleSync?.running);
    const closeMain = useCallback(() => { if (!busy && !operationRef.current) onClose(); }, [busy, onClose]);
    const closeBoxForm = useCallback(() => { if (!boxSaving && !operationRef.current) setShowBoxForm(false); }, [boxSaving]);
    const dialogRef = useModalAccessibility(isOpen && !showBoxForm, closeMain);
    const boxDialogRef = useModalAccessibility(isOpen && showBoxForm, closeBoxForm);
    const contentRef = useRef(null);
    useModalSizeTransition(dialogRef, contentRef, { open: isOpen });
    const resetCatalog = useCallback(() => {
        catalogRequestRef.current += 1;
        catalogAbortRef.current?.abort();
        catalogAbortRef.current = null;
        setCatalogTasks([]); setSelectedKeys(new Set()); setCatalogLoading(false); setCatalogError(''); setCatalogFallback(false);
        setMissingTaskCount(0);
    }, []);

    const openBoxForm = useCallback((box = null) => {
        setMenuKey(null);
        if (!box) {
            setEditingSoftwareUnique(null); setEditingGroupId(null); setEditingBuiltin(false); setBoxForm(EMPTY_BOX_FORM);
        } else if (box.kind === 'group') {
            setEditingSoftwareUnique(null); setEditingGroupId(box.id); setEditingBuiltin(false);
            setBoxForm({ code: box.code || '', name: box.name, softwareUnique: '', theme: normalizeAgentPlatformTheme(box.theme) });
        } else {
            setEditingSoftwareUnique(box.softwareUnique); setEditingGroupId(null); setEditingBuiltin(box.builtin);
            setBoxForm({ code: box.code, name: box.name, softwareUnique: box.softwareUnique, theme: normalizeAgentPlatformTheme(box.theme) });
        }
        setShowBoxForm(true);
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        const initialPaasConfig = paasConfigRef.current;
        setFormData({ title: initialData?.title || '', subtitle: initialData?.subtitle || '', url: initialData?.url || initialPaasConfig.jumpBaseUrl || '', category: initialData?.category || '智能体任务', statusText: initialData?.statusText || '长期开放', description: initialData?.description || '', color: initialData?.color || 'violet', plugFlag: initialData?.paasV2PlugFlag || initialData?.plugFlag || '', softwareUnique: initialData?.paasV2SoftwareUnique || initialData?.softwareUnique || 'scyxcjrh', cover: initialData?.paasV2Cover || initialData?.cover || '' });
        resetCatalog(); setMenuKey(null); setShowBoxForm(false); setEditingBuiltin(false); setEditingSoftwareUnique(null); setEditingGroupId(null);
        setBoxForm(EMPTY_BOX_FORM); setGroupBoxId(null); initialBoxRef.current = '';
        if (!initialData?.id) setSoftwareUnique(initialSoftwareUnique || initialPaasConfig.productModuleId || 'scyxcjrh');
        setCatalogDeferred(!initialData?.id && Boolean(initialBoxAction));
    }, [initialData, initialBoxAction, initialSoftwareUnique, isOpen, resetCatalog]);

    // Opened from the dashboard to add a box or edit a custom box.
    useEffect(() => {
        if (!isOpen || initialData?.id || !initialBoxAction || initialBoxRef.current === initialBoxAction) return;
        if (initialBoxAction === 'new') { initialBoxRef.current = initialBoxAction; openBoxForm(); return; }
        const id = Number(String(initialBoxAction).replace(/^group:/, ''));
        const group = agentGroups.find(item => item.id === id);
        if (!group) return;
        initialBoxRef.current = initialBoxAction;
        setGroupBoxId(group.id);
        openBoxForm({ kind: 'group', id: group.id, name: group.title, code: group.code, theme: group.theme });
    }, [agentGroups, initialBoxAction, initialData?.id, isOpen, openBoxForm]);

    useEffect(() => {
        if (!isOpen || initialData?.id || !initialPlatformSoftwareUnique) { initialPlatformRef.current = ''; return; }
        const key = normalizePlatformKey(initialPlatformSoftwareUnique);
        if (initialPlatformRef.current === key) return;
        const platform = allPlatforms.find(item => samePlatform(item.softwareUnique, key));
        if (!platform) return;
        initialPlatformRef.current = key; resetCatalog(); setSoftwareUnique(platform.softwareUnique); setGroupBoxId(null);
        openBoxForm({ ...platform, kind: 'platform' });
    }, [allPlatforms, initialData?.id, initialPlatformSoftwareUnique, isOpen, openBoxForm, resetCatalog]);

    const loadCatalog = useCallback(async ({ force = false, preserveSelection = false } = {}) => {
        if (initialData?.id || !catalogPlatform) { resetCatalog(); return; }
        const requestId = ++catalogRequestRef.current;
        catalogAbortRef.current?.abort();
        if (!force && !preserveSelection) { setCatalogTasks([]); setSelectedKeys(new Set()); }
        setCatalogError(''); setCatalogFallback(false);
        const controller = new AbortController(); catalogAbortRef.current = controller; setCatalogLoading(true);
        try {
            const params = new URLSearchParams({ softwareUnique: catalogPlatform.softwareUnique, platformCode: catalogPlatform.code, platformName: catalogPlatform.name });
            if (force) params.set('force', '1');
            const data = await api.get(`/paas-v2/catalog?${params}`, { fallback: '智能体任务目录读取失败', timeoutMs: 120_000, retry: 0, signal: controller.signal });
            if (catalogRequestRef.current !== requestId) return;
            setCatalogTasks(Array.isArray(data.tasks) ? data.tasks : []);
            setMissingTaskCount(Number(data.missingTaskCount) || 0);
            if (!preserveSelection) setSelectedKeys(new Set());
            setCatalogFallback(data.source === 'database-fallback');
            setCatalogError(data.refreshError ? `刷新失败，已使用已保存目录：${data.refreshError}` : '');
            if (data.source === 'remote') void onCatalogRefreshed?.({ animate: false });
        } catch (error) {
            if (catalogRequestRef.current !== requestId || error.name === 'AbortError') return;
            if (!force && !preserveSelection) { setCatalogTasks([]); setSelectedKeys(new Set()); }
            setCatalogFallback(false); setCatalogError(error.message || '智能体任务目录读取失败');
        } finally {
            if (catalogRequestRef.current === requestId) { setCatalogLoading(false); if (catalogAbortRef.current === controller) catalogAbortRef.current = null; }
        }
    }, [initialData?.id, catalogPlatform, onCatalogRefreshed, resetCatalog]);
    useEffect(() => { if (isOpen && !initialData?.id && !catalogDeferred) loadCatalog(); return () => catalogAbortRef.current?.abort(); }, [isOpen, initialData?.id, catalogDeferred, loadCatalog]);

    const importedCounts = useMemo(() => {
        const counts = new Map();
        for (const key of storedKeys) { const platformKey = key.split('\u0000')[0]; counts.set(platformKey, (counts.get(platformKey) || 0) + 1); }
        return counts;
    }, [storedKeys]);
    const platformStatus = item => {
        const total = samePlatform(item.softwareUnique, softwareUnique) && catalogTasks.length ? catalogTasks.length : item.catalogTaskCount;
        const imported = importedCounts.get(normalizePlatformKey(item.softwareUnique)) || 0;
        return total > 0 ? (imported === 0 ? 'red' : imported >= total ? 'green' : 'yellow') : item.catalogSyncStatus === 'not_found' ? 'red' : imported > 0 || item.taskCount > 0 ? 'green' : 'red';
    };
    // Platforms first in their dashboard order, then custom boxes, then Other.
    const boxes = [
        ...allPlatforms.map(item => ({ ...item, kind: 'platform', key: 'platform:' + normalizePlatformKey(item.softwareUnique), status: platformStatus(item) })),
        ...agentGroups.filter(group => group.id !== OTHER_GROUP_ID)
            .map(group => ({ kind: 'group', key: 'group:' + group.id, id: group.id, name: group.title, code: group.code || '', theme: group.theme, taskCount: Number(group.taskCount) || 0 })),
        ...agentGroups.filter(group => group.id === OTHER_GROUP_ID)
            .map(group => ({ kind: 'group', key: 'group:' + group.id, id: group.id, name: group.title, code: group.code || '', theme: group.theme || 'blue', taskCount: Number(group.taskCount) || 0 }))
    ];
    const boxActive = box => box.kind === 'group' ? groupBoxId === box.id : groupBoxId === null && samePlatform(softwareUnique, box.softwareUnique) && !catalogDeferred;
    const availableTasks = catalogTasks.filter(task => !storedKeys.has(taskKey(softwareUnique, task.plugFlag)));
    const platformsToSync = allPlatforms.filter(item => item.taskCount > 0 || item.catalogTaskCount > 0
        || importedCounts.has(normalizePlatformKey(item.softwareUnique)));
    const selectedCount = availableTasks.filter(task => selectedKeys.has(task.plugFlag)).length;
    const allSelected = availableTasks.length > 0 && availableTasks.every(task => selectedKeys.has(task.plugFlag));
    const toggleTask = plugFlag => setSelectedKeys(current => { const next = new Set(current); if (next.has(plugFlag)) next.delete(plugFlag); else next.add(plugFlag); return next; });
    const toggleAll = () => setSelectedKeys(allSelected ? new Set() : new Set(availableTasks.map(task => task.plugFlag)));
    const selectSource = value => { if (!samePlatform(value, softwareUnique)) resetCatalog(); setSoftwareUnique(value); setCatalogDeferred(false); };
    const selectBox = box => {
        setMenuKey(null);
        if (box.kind === 'group') {
            setGroupBoxId(box.id);
            // Keep the catalog in view as the source; without one yet, use the first platform.
            if (!catalogPlatform && allPlatforms[0]) selectSource(allPlatforms[0].softwareUnique);
            else setCatalogDeferred(false);
            return;
        }
        setGroupBoxId(null); selectSource(box.softwareUnique);
    };
    const syncAllModules = async () => {
        if (busy || operationRef.current || !platformsToSync.length) return;
        operationRef.current = true;
        const total = platformsToSync.length;
        let done = 0;
        let covered = 0;
        const partial = [];
        const failed = [];
        try {
            for (const platform of platformsToSync) {
                setModuleSync({ running: true, done, total, current: platform.name });
                try {
                    const result = await api.post('/paas-v2/catalog/modules/refresh', { softwareUnique: platform.softwareUnique }, {
                        fallback: '分类同步失败', timeoutMs: 30_000, retry: 0
                    });
                    covered += result.classifiedCards || 0;
                    if (result.missingCards > 0 || !result.sourceClassified || result.classifiedCards < result.cardTotal) partial.push(platform.name);
                } catch (error) {
                    failed.push(platform.name);
                    done += 1;
                    if (error.status === 401) break;
                    continue;
                }
                done += 1;
            }
            await onCatalogRefreshed?.({ animate: false });
            if (!catalogDeferred) await loadCatalog({ preserveSelection: true });
        } catch (error) {
            notify(error.message || '无法刷新任务列表', 'error');
        } finally {
            operationRef.current = false;
            setModuleSync({ running: false, done, total, covered, partial, failed });
        }
    };
    const saveBox = async () => {
        if (busy || operationRef.current) return;
        const data = { code: boxForm.code.trim(), name: boxForm.name.trim(), softwareUnique: boxForm.softwareUnique.trim(), theme: normalizeAgentPlatformTheme(boxForm.theme) };
        // Without softwareUnique the box is a custom box: it has no task catalog.
        const custom = editingGroupId !== null || (!editingSoftwareUnique && !data.softwareUnique);
        if (!data.name) { notify('请填写框名称', 'warning'); return; }
        if (custom ? data.name.length > 50 : !data.code) { notify(custom ? '框名称最多 50 个字' : '请填写软件代码', 'warning'); return; }
        if (custom && data.code.length > 20) { notify('框代码最多 20 个字符', 'warning'); return; }
        if (!custom && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(data.softwareUnique)) { notify('softwareUnique 仅支持字母、数字、点、下划线和中划线', 'warning'); return; }
        operationRef.current = true;
        setBoxSaving(true);
        try {
            if (custom) {
                const result = await api.post('/paas-v2/groups', { ...(editingGroupId !== null ? { id: editingGroupId } : {}), title: data.name, code: data.code, theme: data.theme }, { fallback: '智能体框保存失败', retry: 0 });
                await Promise.all([onGroupsChange?.(), editingGroupId !== null ? onSave?.() : null]);
                // A new box becomes the import destination; editing one leaves the selection alone.
                if (editingGroupId === null) {
                    setGroupBoxId(result?.id ?? null); setSelectedKeys(new Set());
                    if (!catalogPlatform && allPlatforms[0]) selectSource(allPlatforms[0].softwareUnique);
                    else setCatalogDeferred(false);
                }
                notify(editingGroupId !== null ? '智能体框已更新' : `已创建空白框「${data.name}」，可在编辑模式中把智能体拖进来，也可以在下方直接导入任务`, 'success');
            } else {
                const result = editingSoftwareUnique ? await api.put(`/paas-v2/platforms/${encodeURIComponent(editingSoftwareUnique)}`, data, { fallback: '软件平台更新失败', retry: 0 }) : await api.post('/paas-v2/platforms', data, { fallback: '软件平台创建失败', retry: 0 });
                await onPlatformsChange(); resetCatalog(); setGroupBoxId(null); setSoftwareUnique(result?.softwareUnique || data.softwareUnique); setCatalogDeferred(false);
                notify(editingSoftwareUnique ? '软件平台已更新并同步到云端' : '软件平台已保存到云端', 'success');
            }
            setEditingSoftwareUnique(null); setEditingGroupId(null); setEditingBuiltin(false); setShowBoxForm(false); setMenuKey(null);
        } catch (error) { notify(error.message || '智能体框保存失败', 'error'); } finally { operationRef.current = false; setBoxSaving(false); }
    };
    const deleteBox = async box => {
        if (busy || operationRef.current) return;
        operationRef.current = true;
        setBoxSaving(true);
        try {
            if (box.kind === 'group') {
                if (!await confirmAction({ title: '删除智能体框', message: box.taskCount > 0 ? `确定删除「${box.name}」吗？框里的 ${box.taskCount} 个智能体不会删除，会回到各自的软件平台框（没有平台的回到 Other智能体）。` : `确定删除空白框「${box.name}」吗？`, confirmText: '删除框' })) return;
                await api.delete(`/paas-v2/groups/${box.id}`, { fallback: '智能体框删除失败', retry: 0 });
                await Promise.all([onGroupsChange?.(), onSave?.()]);
                if (groupBoxId === box.id) setGroupBoxId(null);
                setMenuKey(null); notify('智能体框已删除，框内智能体已归位', 'success');
                return;
            }
            const count = Number(box.taskCount) || 0;
            if (!await confirmAction({ title: '删除智能体模块', message: count > 0 ? `确定删除「${box.code} · ${box.name}」及其 ${count} 个智能体任务吗？任务进度和关联数据也会删除，且无法恢复。` : `确定删除「${box.code} · ${box.name}」这个软件平台吗？删除后无法恢复。`, confirmText: count > 0 ? '删除模块和任务' : '删除平台' })) return;
            await api.delete(`/paas-v2/platforms/${encodeURIComponent(box.softwareUnique)}`, { fallback: '软件平台删除失败', retry: 0 });
            const remaining = await onPlatformsChange();
            if (samePlatform(softwareUnique, box.softwareUnique)) { resetCatalog(); setSoftwareUnique(remaining?.[0]?.softwareUnique || ''); }
            setMenuKey(null); notify('软件平台已从云端删除', 'success');
        } catch (error) { notify(error.message || '删除失败', 'error'); } finally { operationRef.current = false; setBoxSaving(false); }
    };
    const saveSingle = async () => {
        if (busy || operationRef.current) return;
        if (!formData.title || !formData.plugFlag || !formData.url || !formData.softwareUnique) { notify('请填写任务名称、跳转地址、任务编码和软件标识', 'warning'); return; }
        const data = { title: formData.title, subtitle: formData.subtitle, url: formData.url, category: formData.category, statusText: formData.statusText, description: formData.description, color: formData.color, ssoMethod: 'paasV2', paasV2PlugFlag: formData.plugFlag, paasV2SoftwareUnique: formData.softwareUnique, paasV2Cover: formData.cover };
        operationRef.current = true;
        setSaving(true);
        try { await api.put(`/competitions/${initialData.id}`, data, { fallback: '智能体任务更新失败' }); await onSave?.(); notify('智能体任务已更新', 'success'); onClose(); }
        catch (error) { notify(error.message || '保存失败', 'error'); } finally { operationRef.current = false; setSaving(false); }
    };
    const importSelected = async () => {
        if (busy || operationRef.current) return;
        if (!selectedCount) { notify('请至少选择一个未导入的任务', 'warning'); return; }
        operationRef.current = true;
        setImporting(true);
        try {
            const selected = availableTasks.filter(task => selectedKeys.has(task.plugFlag));
            const covers = [...new Set(selected.map(task => task.cover).filter(Boolean))];
            let coverMap = {}; let partialCovers = false;
            setImportProgress({ total: selected.length, done: 0, phase: covers.length ? 'cover' : 'tasks' });
            for (let offset = 0; offset < covers.length; offset += 100) {
                try {
                    const result = await api.post('/paas-v2/covers/cache', { urls: covers.slice(offset, offset + 100) }, { fallback: '智能体封面缓存失败', timeoutMs: 180_000, retry: 0 });
                    Object.assign(coverMap, result?.covers || {});
                } catch (error) {
                    if (error?.code !== 'cover_url_not_allowed') throw error;
                    partialCovers = true;
                }
            }
            setImportProgress({ total: selected.length, done: 0, phase: 'tasks' });
            const tasks = selected.map(task => ({ title: task.title, subtitle: '', url: task.trainJumpPath || paasConfig.jumpBaseUrl || '', category: catalogPlatform?.name || '智能体任务', statusText: '长期开放', description: task.introduce || '', color: 'violet', ssoMethod: 'paasV2', paasV2PlugFlag: task.plugFlag, paasV2SoftwareUnique: softwareUnique, paasV2Cover: task.cover ? coverMap[task.cover] || task.cover : '' }));
            // A custom box receives the tasks; a platform box keeps them under their platform.
            const group = groupBoxId !== null ? { id: groupBoxId } : null;
            const result = await api.post('/competitions/batch-paas-v2', group ? { tasks, group } : { tasks }, { fallback: '智能体任务导入失败', timeoutMs: 120_000, retry: 0 });
            const reportedCount = Number(result?.created);
            const created = Number.isFinite(reportedCount) ? Math.max(0, Math.min(selected.length, reportedCount)) : selected.length;
            setImportProgress({ total: selected.length, done: created, phase: 'tasks' });
            await Promise.all([onSave?.(), group ? onGroupsChange?.() : null]);
            const into = result?.group?.title ? `到「${result.group.title}」` : '';
            notify(`已导入 ${created} 个智能体任务${into}${partialCovers ? '（部分封面未缓存）' : ''}`, partialCovers ? 'warning' : 'success'); onClose();
        } catch (error) { notify(error.message || '导入失败', 'error'); } finally { operationRef.current = false; setImporting(false); setImportProgress(null); }
    };

    if (!isOpen) return null;
    const update = (key, value) => setFormData(current => ({ ...current, [key]: value }));
    const editingCustom = editingGroupId !== null;
    const addingCustom = !editingCustom && !editingSoftwareUnique && !boxForm.softwareUnique.trim();
    const destination = selectedGroup ? selectedGroup.title : catalogPlatform ? `${catalogPlatform.code} · ${catalogPlatform.name}` : '';
    return <>
        <div className="mc-modal-backdrop mc-modal-backdrop--elevated" inert={showBoxForm} onMouseDown={event => { if (event.target === event.currentTarget) closeMain(); }}>
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="task-app-modal-title" aria-describedby="task-app-modal-description" tabIndex={-1} className="mc-modal mc-modal--medium mc-modal--resizable max-h-[92vh]">
                <div className="mc-modal__header !px-6 !py-4"><div className="flex items-center gap-3"><span className="grid h-11 w-11 place-items-center rounded-2xl bg-violet-100 text-violet-600"><Bot className="h-5 w-5" /></span><div><h2 id="task-app-modal-title" className="text-lg font-black text-slate-900 dark:text-white">{initialData?.id ? '编辑智能体任务' : '创建智能体'}</h2><p id="task-app-modal-description" className="text-[10px] text-slate-400">{initialData?.id ? '修改单个 task_app 卡片' : '选择一个智能体框，再勾选要导入的 task_app 任务'}</p></div></div><button type="button" onClick={closeMain} disabled={busy} aria-label="关闭智能体任务窗口" className="mc-icon-button mc-modal__close"><X className="h-5 w-5" /></button></div>
                <div className="mc-modal__body custom-scrollbar !p-6">
                    <div ref={contentRef} className="mc-modal__content">
                        {initialData?.id ? <div className="mt-5 grid gap-3 md:grid-cols-2">
                            {[['title', '任务名称'], ['subtitle', '副标题'], ['cover', '封面图片 Cover URL'], ['url', '跳转地址 trainJumpPath'], ['plugFlag', '任务编码 plugFlag']].map(([key, label]) => <label key={key} className="space-y-2"><span className="text-[10px] font-bold text-slate-500">{label}</span><input value={formData[key] || ''} onChange={event => update(key, event.target.value)} className={`${GLASS_INPUT} h-10 w-full px-3`} /></label>)}
                            <label className="space-y-2"><span className="text-[10px] font-bold text-slate-500">答题类型 answerType</span><input value="1" readOnly className={`${GLASS_INPUT} h-10 w-full px-3`} /></label>
                            <label className="space-y-2"><span className="text-[10px] font-bold text-slate-500">软件标识 softwareUnique</span><select value={formData.softwareUnique} onChange={event => update('softwareUnique', event.target.value)} className={`${GLASS_INPUT} h-10 w-full px-3`}>{allPlatforms.map(item => <option key={item.softwareUnique} value={item.softwareUnique}>{item.code} · {item.name}</option>)}{!allPlatforms.some(item => samePlatform(item.softwareUnique, formData.softwareUnique)) && <option value={formData.softwareUnique}>{formData.softwareUnique} · 当前平台</option>}</select></label>
                            {[['category', '分类'], ['statusText', '状态文字']].map(([key, label]) => <label key={key} className="space-y-2"><span className="text-[10px] font-bold text-slate-500">{label}</span><input value={formData[key] || ''} onChange={event => update(key, event.target.value)} className={`${GLASS_INPUT} h-10 w-full px-3`} /></label>)}
                        </div> : <div className="space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0"><h3 className="text-xs font-black text-slate-700 dark:text-slate-200">智能体框</h3><p className="text-[10px] leading-4 text-slate-400">和首页的智能体大框一一对应；软件平台框导入自己的任务目录，自定义框可从任一平台导入，也能在编辑模式拖入。</p></div>
                                <button type="button" onClick={syncAllModules} disabled={busy || catalogLoading || !platformsToSync.length} className="mc-button mc-button--secondary mc-button--compact shrink-0">
                                    {moduleSync?.running ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Layers3 aria-hidden="true" className="h-3.5 w-3.5" />}同步全部分类
                                </button>
                            </div>
                            {moduleSync && <div role="status" className="space-y-1 rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
                                <p>{moduleSync.running ? `正在同步 ${moduleSync.done + 1}/${moduleSync.total} · ${moduleSync.current}` : `已检查 ${moduleSync.done}/${moduleSync.total} 个平台，${moduleSync.covered} 张任务卡已匹配分类`}</p>
                                {!moduleSync.running && moduleSync.partial.length > 0 && <p>服务器分类不完整 · {moduleSync.partial.join('、')}</p>}
                                {!moduleSync.running && moduleSync.failed.length > 0 && <p>同步失败 · {moduleSync.failed.join('、')}</p>}
                            </div>}
                            <div className="flex gap-2 overflow-x-auto pb-3 pt-1">
                                {boxes.map(box => <BoxCard key={box.key} box={box} active={boxActive(box)} menuOpen={menuKey === box.key} disabled={busy}
                                    onSelect={selectBox} onToggleMenu={selected => setMenuKey(current => current === selected.key ? null : selected.key)} onEdit={openBoxForm} onDelete={deleteBox} />)}
                                <button type="button" onClick={() => openBoxForm()} disabled={busy} aria-label="添加智能体框" className="grid min-h-[76px] w-[104px] shrink-0 place-items-center rounded-2xl border-2 border-dashed border-violet-200 bg-violet-50/40 text-violet-500 dark:border-violet-800 dark:bg-violet-950/20"><span className="grid place-items-center gap-1"><Plus className="h-5 w-5" /><span className="text-[10px] font-bold">添加智能体框</span></span></button>
                            </div>
                            {selectedGroup && <div className="rounded-2xl border border-violet-100 bg-violet-50/50 px-3 py-2.5 dark:border-violet-900/60 dark:bg-violet-950/20">
                                <p className="flex items-center gap-1.5 text-[11px] font-bold text-violet-700 dark:text-violet-300"><ArrowDownToLine aria-hidden="true" className="h-3.5 w-3.5" />导入到「{selectedGroup.title}」· 从哪个平台的任务目录导入：</p>
                                <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="任务目录来源">
                                    {allPlatforms.map(item => { const checked = samePlatform(item.softwareUnique, softwareUnique) && !catalogDeferred; return <button key={item.softwareUnique} type="button" role="radio" aria-checked={checked} disabled={busy} onClick={() => selectSource(item.softwareUnique)} title={item.name} className={`rounded-full border px-2.5 py-1 text-[10px] font-bold transition ${checked ? 'border-violet-400 bg-white text-violet-700 shadow-sm dark:bg-slate-900 dark:text-violet-300' : 'border-slate-200 bg-white/70 text-slate-500 hover:border-violet-200 dark:border-slate-700 dark:bg-slate-900/60'}`}>{item.code}</button>; })}
                                </div>
                                <p className="mt-1.5 text-[10px] leading-4 text-slate-400">导入后任务保留原软件平台和学习进度，只是显示在这个框里。也可以不导入，关闭窗口后在编辑模式把智能体拖进来。</p>
                            </div>}
                            {!catalogDeferred && <div className="flex items-center justify-between gap-2"><span className="inline-flex min-w-0 items-center gap-1 text-[10px] font-bold text-slate-400"><Cloud className="h-3.5 w-3.5 shrink-0 text-emerald-500" /><span className="truncate">任务目录已保存到云端数据库 · 共 {catalogTasks.length} 个任务，已导入 {catalogTasks.length - availableTasks.length} 个，选中 {selectedCount} 个</span></span><button type="button" onClick={() => loadCatalog({ force: true })} disabled={catalogLoading || busy} className="flex h-9 shrink-0 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-[10px] font-bold text-slate-600 disabled:opacity-50"><RefreshCw className={`h-3.5 w-3.5 ${catalogLoading ? 'animate-spin' : ''}`} />刷新目录</button></div>}
                            {catalogError && <p className={`rounded-xl px-3 py-2 text-xs font-bold ${catalogFallback ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-600'}`}>{catalogError}</p>}
                            {missingTaskCount > 0 && <p role="status" className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">云端目录缺少 {missingTaskCount} 个已导入任务，已保留这些卡片的分类。</p>}
                            <div className="max-h-[420px] overflow-y-auto rounded-2xl border border-slate-100 dark:border-slate-700"><div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-100 bg-white/95 px-4 py-2 dark:border-slate-700 dark:bg-slate-900/95"><button type="button" onClick={toggleAll} disabled={busy || catalogLoading || !availableTasks.length} className="flex items-center gap-2 text-[10px] font-bold text-violet-600 disabled:opacity-40">{allSelected ? <Eraser className="h-4 w-4" /> : <CheckSquare className="h-4 w-4" />}{allSelected ? '清空选择' : '全选未导入'}</button><span className="truncate pl-2 text-[10px] text-slate-400">{catalogDeferred ? '尚未选择智能体框' : `${catalogPlatform?.code || softwareUnique || '智能体'} 任务目录${destination ? ` → ${destination}` : ''}`}</span></div>
                                {catalogLoading ? <div className="flex h-48 items-center justify-center gap-2 text-xs font-bold text-slate-400"><Loader2 className="h-4 w-4 animate-spin text-violet-500" />正在读取任务目录…</div> : !catalogTasks.length ? <div className="flex h-48 flex-col items-center justify-center text-slate-400"><Inbox className="h-8 w-8" /><span className="mt-2 text-xs font-bold">{catalogDeferred ? '点击上方任一智能体框，查看可导入的任务' : '没有可导入的任务'}</span></div> : <div className="grid gap-2 p-2 sm:grid-cols-2">{catalogTasks.map(task => { const already = storedKeys.has(taskKey(softwareUnique, task.plugFlag)); const checked = selectedKeys.has(task.plugFlag); return <button key={task.plugFlag} type="button" disabled={already || busy} aria-pressed={checked} onClick={() => toggleTask(task.plugFlag)} className={`group flex min-h-[76px] items-start gap-3 rounded-2xl border p-3 text-left transition ${already ? 'cursor-default border-emerald-100 bg-emerald-50/60 opacity-70' : checked ? 'border-violet-300 bg-violet-50 shadow-sm' : 'border-slate-200 bg-white hover:border-violet-200 hover:bg-violet-50/40'}`}><span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border ${checked ? 'border-violet-500 bg-violet-500 text-white' : 'border-slate-300 bg-white'}`}>{checked ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5 text-slate-400" />}</span><span className="min-w-0 flex-1"><b className="block truncate text-xs text-slate-800">{task.title}</b><small className="mt-1 block font-mono text-[10px] text-slate-400">plugFlag {task.plugFlag}</small><small className="mt-0.5 block text-[10px] text-slate-400">answerType {task.answerType}</small></span>{already && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-black text-emerald-700">已导入</span>}</button>; })}</div>}
                            </div></div>}
                        {importing && importProgress && <div className="mt-4" role="status" aria-live="polite"><div className="mb-1.5 flex justify-between text-[10px] font-bold text-slate-500"><span>{importProgress.phase === 'cover' ? '正在缓存任务封面…' : `正在导入任务 ${importProgress.done}/${importProgress.total}`}</span></div><div className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className={`h-full bg-gradient-to-r from-indigo-500 to-violet-500 ${importProgress.phase === 'cover' ? 'w-full animate-pulse' : ''}`} style={importProgress.phase === 'cover' ? undefined : { width: `${Math.round(importProgress.done / Math.max(importProgress.total, 1) * 100)}%` }} /></div></div>}
                    </div>
                </div>
                <div className="mc-modal__footer !px-6 !py-4"><button type="button" onClick={closeMain} disabled={busy} className="mc-button mc-button--secondary mc-button--compact">{initialData?.id ? '取消' : '关闭'}</button><button type="button" onClick={initialData?.id ? saveSingle : importSelected} disabled={busy || (!initialData?.id && !selectedCount)} className="mc-button mc-button--primary mc-button--compact">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}{initialData?.id ? saving ? '保存中…' : '保存' : importing ? '导入中…' : '导入所选任务'}</button></div>
            </div>
        </div>
        <WindowTransition>{showBoxForm && <div className="mc-modal-backdrop mc-modal-backdrop--critical" onMouseDown={event => { if (event.target === event.currentTarget) closeBoxForm(); }}><div ref={boxDialogRef} role="dialog" aria-modal="true" aria-labelledby="agent-box-title" aria-describedby="agent-box-description" tabIndex={-1} className="mc-modal mc-modal--compact !p-6">
            <div className="flex items-center justify-between gap-4"><div><h3 id="agent-box-title" className="text-base font-black text-slate-900 dark:text-white">{editingCustom ? '编辑智能体框' : editingBuiltin ? '编辑内置平台' : editingSoftwareUnique ? '编辑软件平台' : '添加智能体框'}</h3><p id="agent-box-description" className="text-[10px] text-slate-400">{editingCustom ? '修改后首页对应的大框同步更新，框内智能体保持不变' : editingBuiltin ? '修改后会同步到所有用户，softwareUnique 保持不变' : editingSoftwareUnique ? '修改后会同步更新已有任务的平台归属' : '填写 softwareUnique 会接入软件平台并读取任务目录；留空则创建空白框'}</p></div><button type="button" onClick={closeBoxForm} disabled={boxSaving} aria-label="关闭智能体框窗口" className="mc-icon-button mc-modal__close"><X className="h-5 w-5" /></button></div>
            <div className="mt-5 space-y-3">
                {[['code', addingCustom || editingCustom ? '框代码（可选）' : '软件代码', addingCustom || editingCustom ? '例如 PT0405，显示为框的水印' : '例如 PT0405'], ['name', addingCustom || editingCustom ? '框名称' : '软件名称', addingCustom || editingCustom ? '例如 安徽赛题（网店营销与运营推广）' : '例如 物流人机协同产教融合平台']].map(([key, label, placeholder]) => <label key={key} className="block space-y-1"><span className="text-[10px] font-bold text-slate-500">{label}</span><input value={boxForm[key]} onChange={event => setBoxForm(current => ({ ...current, [key]: event.target.value }))} placeholder={placeholder} maxLength={key === 'code' && (addingCustom || editingCustom) ? 20 : undefined} disabled={boxSaving} className={`${GLASS_INPUT} h-10 w-full px-3 disabled:opacity-60`} /></label>)}
                {!editingCustom && <label className="block space-y-1"><span className="text-[10px] font-bold text-slate-500">softwareUnique{!editingSoftwareUnique && <span className="font-normal text-slate-400">（可选）</span>}</span><input value={boxForm.softwareUnique} onChange={event => setBoxForm(current => ({ ...current, softwareUnique: event.target.value }))} placeholder={editingSoftwareUnique ? '输入 softwareUnique' : '留空则创建空白框'} disabled={boxSaving || editingBuiltin} className={`${GLASS_INPUT} h-10 w-full px-3 disabled:opacity-60`} />
                    {addingCustom && <span className="block text-[10px] leading-4 text-slate-400">空白框没有任务目录。创建后可在首页编辑模式里，把智能体从「Other智能体」等框拖进来；也可以回到这个窗口，选中它后从任一平台目录导入。</span>}</label>}
                <fieldset className="space-y-2"><legend className="text-[10px] font-bold text-slate-500">主题色</legend><div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="主题色">{AGENT_PLATFORM_THEMES.map(theme => { const checked = normalizeAgentPlatformTheme(boxForm.theme) === theme.value; return <button key={theme.value} type="button" role="radio" aria-checked={checked} onClick={() => setBoxForm(current => ({ ...current, theme: theme.value }))} disabled={boxSaving} className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-[10px] font-bold ${checked ? 'border-violet-400 bg-violet-50 text-slate-800 shadow-sm' : 'border-slate-200 bg-white text-slate-500'}`}><i className="h-5 w-5 shrink-0 rounded-full" style={{ background: theme.gradient }} /><span className="min-w-0 flex-1 truncate">{theme.label}</span>{checked && <span>✓</span>}</button>; })}</div><p className="text-[10px] leading-4 text-slate-400">主题色会同步应用到首页大框外框、智能体图标、卡片渐变条和进入任务按钮。</p></fieldset>
            </div>
            <div className="mc-modal__footer !-mx-6 !-mb-6 !mt-6 !px-6 !py-4"><button type="button" onClick={closeBoxForm} disabled={boxSaving} className="mc-button mc-button--secondary mc-button--compact">取消</button><button type="button" onClick={saveBox} disabled={boxSaving} className="mc-button mc-button--primary mc-button--compact">{boxSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : addingCustom ? <FolderPlus className="h-3.5 w-3.5" /> : <Cloud className="h-3.5 w-3.5" />}{boxSaving ? '正在保存…' : editingCustom || editingSoftwareUnique ? '保存修改' : addingCustom ? '创建空白框' : '保存并获取任务'}</button></div>
        </div></div>}</WindowTransition>
    </>;
};

export default TaskAppModal;
