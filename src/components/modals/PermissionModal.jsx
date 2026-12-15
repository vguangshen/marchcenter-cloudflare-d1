import React, { useState, useEffect, useRef } from 'react';
import { CalendarClock, CheckCheck, Eraser, Loader2, Minus, Plus, Replace, ShieldCheck, X, Search } from 'lucide-react';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useModalSizeTransition } from '../../hooks/useModalSizeTransition';
import { confirmAction, notify } from '../../utils/uiFeedback';
import { applySelectedTimeRules, clearSelectedTimeRules, getPermissionCounts, permissionRulesForForm, permissionRulesForSave } from '../../utils/permissionTime';
import { BatchPermissionTimeEditor, ModulePermissionGroups, useModuleGroups } from './ModulePermissionSelector';

const MODES = {
    add: { label: '追加', icon: Plus, hint: '仅添加缺少的模块，保留已有权限和开放时间。' },
    remove: { label: '移除', icon: Minus, hint: '仅撤销勾选的模块和对应的开放时间，其他模块保持不变。' },
    replace: { label: '覆盖', icon: Replace, hint: '在你能管理的范围内，只保留勾选的模块，并重新设置其开放时间。' }
};

function PermissionModes({ mode, onChange, inheritsTimes }) {
    return (
        <div className="mb-2 flex flex-col gap-2 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:gap-4 dark:border-slate-700">
            <div role="group" aria-label="权限分配方式" className="grid shrink-0 grid-cols-3 gap-1 rounded-xl bg-slate-200/70 p-1 dark:bg-slate-950">
                {Object.entries(MODES).map(([key, { label, icon: Icon }]) => (
                    <button key={key} type="button" aria-pressed={mode === key} onClick={() => onChange(key)}
                        className="inline-flex min-h-8 items-center justify-center gap-1 rounded-lg px-2 text-xs font-bold text-slate-600 transition-colors hover:bg-white/60 aria-pressed:bg-white aria-pressed:text-indigo-700 aria-pressed:shadow-sm sm:px-4 dark:text-slate-300 dark:hover:bg-slate-800 dark:aria-pressed:bg-indigo-600 dark:aria-pressed:text-white">
                        <Icon aria-hidden="true" size={14} />{label}
                    </button>
                ))}
            </div>
            <p aria-live="polite" className={`text-xs leading-5 ${mode === 'add' ? 'text-slate-600 dark:text-slate-300' : 'font-semibold text-amber-800 dark:text-amber-300'}`}>
                {MODES[mode].hint}{mode !== 'remove' && inheritsTimes && '授权时间默认沿用你的设置。'}
            </p>
        </div>
    );
}

function rulesForBatch(links, draft, grantorRules = {}) {
    // Sorting, filtering and deselecting modules must never send stale rules.
    const selected = {};
    for (const link of links) {
        const rule = draft[link.id];
        if (rule?.unlockTime || rule?.lockTime) selected[link.id] = rule;
    }
    const rules = permissionRulesForSave(selected, grantorRules);
    const bounds = permissionRulesForForm(grantorRules);
    const original = permissionRulesForSave(bounds, grantorRules);
    for (const link of links) {
        const { unlockTime, lockTime } = rules[link.id] || {};
        if (unlockTime && lockTime && unlockTime >= lockTime) throw new Error(`「${link.title}」的结束时间必须晚于开始时间。`);
        const limit = original[link.id];
        if (limit?.unlockTime && (!unlockTime || unlockTime < limit.unlockTime)) {
            throw new Error(`「${link.title}」的开始时间不能早于 ${bounds[link.id].unlockTime.replace('T', ' ')}。`);
        }
        if (limit?.lockTime && (!lockTime || lockTime > limit.lockTime)) {
            throw new Error(`「${link.title}」的结束时间不能晚于 ${bounds[link.id].lockTime.replace('T', ' ')}。`);
        }
    }
    return rules;
}

const PermissionModal = ({ isOpen, onClose, user, allLinks = [], agentPlatforms = [], currentPermissions, currentUserTimeRules, onSave, batch }) => {
    const isBatch = Boolean(batch);
    const [mode, setMode] = useState('add');
    const [submitting, setSubmitting] = useState(false);
    const [formError, setFormError] = useState('');
    const busy = submitting || Boolean(batch?.busy);
    const showTime = mode !== 'remove';
    const [selectedIds, setSelectedIds] = useState([]);
    const [timeRules, setTimeRules] = useState(() => permissionRulesForForm(batch?.grantorTimeRules || {}));
    const [expandedTimeId, setExpandedTimeId] = useState(null);
    const [showBatchTimeEditor, setShowBatchTimeEditor] = useState(false);
    const [batchTime, setBatchTime] = useState({ unlockTime: '', lockTime: '' });
    const [searchTerm, setSearchTerm] = useState('');
    const groups = useModuleGroups(allLinks, agentPlatforms, searchTerm);
    const { requestClose, guardProps } = useUnsavedChangesGuard(isOpen, { selectedIds, timeRules }, onClose);
    const dialogRef = useModalAccessibility(isOpen, () => { if (!busy) requestClose(); });
    const contentRef = useRef(null);
    useModalSizeTransition(dialogRef, contentRef, { open: isOpen });
    useEffect(() => {
        if (isBatch && showBatchTimeEditor && contentRef.current) contentRef.current.parentElement.scrollTop = 0;
    }, [showBatchTimeEditor, isBatch]);
    useEffect(() => { setFormError(''); }, [mode, selectedIds, timeRules]);

    useEffect(() => {
        if (isOpen && user) {
            setSelectedIds(currentPermissions || []);
            setTimeRules(permissionRulesForForm(currentUserTimeRules || {}));
            setSearchTerm('');
            setShowBatchTimeEditor(false);
            setBatchTime({ unlockTime: '', lockTime: '' });
        }
    }, [isOpen, user, currentPermissions, currentUserTimeRules]);

    const toggleId = id => setSelectedIds(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]);
    const toggleGroup = links => setSelectedIds(previous => {
        const next = new Set(previous);
        const remove = links.every(link => next.has(link.id));
        for (const link of links) {
            if (remove) next.delete(link.id);
            else next.add(link.id);
        }
        return [...next];
    });
    const updateTimeRule = (linkId, type, value) => setTimeRules(previous => ({ ...previous, [linkId]: { ...previous[linkId], [type]: value } }));
    const updateBatchTime = (field, value) => setBatchTime(previous => ({ ...previous, [field]: value }));
    const applyBatchTime = () => {
        if (!selectedIds.length || (!batchTime.unlockTime && !batchTime.lockTime)) return;
        setTimeRules(previous => applySelectedTimeRules(previous, selectedIds, batchTime));
        setShowBatchTimeEditor(false);
        notify(`已为 ${selectedIds.length} 个模块统一设置时间`, 'success');
    };
    const clearBatchTime = () => {
        if (!selectedIds.length) return;
        setTimeRules(previous => {
            const cleared = clearSelectedTimeRules(previous, selectedIds);
            if (!batch) return cleared;
            const inherited = permissionRulesForForm(batch.grantorTimeRules || {});
            for (const id of selectedIds) if (inherited[id]) cleared[id] = inherited[id];
            return cleared;
        });
        setBatchTime({ unlockTime: '', lockTime: '' });
        setShowBatchTimeEditor(false);
        notify(batch ? '已恢复所选模块的默认开放时间' : `已清空 ${selectedIds.length} 个模块的专属时间`, 'success');
    };

    if (!isOpen) return null;

    const counts = getPermissionCounts(allLinks, selectedIds);
    const selectedCount = counts.selectedPlatform + counts.selectedAgent;
    const searching = isBatch && Boolean(searchTerm.trim());
    const selectedSet = new Set(selectedIds);
    const visibleLinks = searching ? [...groups.regularGroups, ...groups.agentGroups].flatMap(([, links]) => links) : allLinks;
    const allSelected = visibleLinks.length > 0 && visibleLinks.every(link => selectedSet.has(link.id));
    const toggleAll = () => batch ? toggleGroup(visibleLinks) : setSelectedIds(allSelected ? [] : allLinks.map(link => link.id));
    const selectLabel = searching ? (allSelected ? '取消全选匹配项' : '全选匹配项') : (allSelected ? '清空已选模块' : '全选模块');
    const saveBatch = async () => {
        if (busy || !selectedCount || !batch.count) return;
        setFormError('');
        try {
            const modules = allLinks.filter(link => selectedSet.has(link.id));
            const rules = showTime ? rulesForBatch(modules, timeRules, batch.grantorTimeRules) : {};
            const label = MODES[mode].label;
            if (mode !== 'add' && !await confirmAction({
                title: `批量${label}权限`,
                message: `此次操作将影响 ${batch.count} 个账号，已选 ${modules.length} 个模块。${MODES[mode].hint}`,
                confirmText: `确认${label}`,
                cancelText: '返回检查'
            })) return;
            setSubmitting(true);
            await onSave({ mode, permissions: modules.map(link => Number(link.id)), timeRules: rules });
        } catch (error) {
            setFormError(error.message || '权限保存失败，请重试');
        } finally {
            setSubmitting(false);
        }
    };
    const timeEditor = showTime && showBatchTimeEditor && (
        <div id="permission-batch-time-editor" className="mc-modal__pane--enter">
            <BatchPermissionTimeEditor selectedCount={selectedCount} selectedPlatformCount={counts.selectedPlatform} selectedAgentCount={counts.selectedAgent}
                unlockTime={batchTime.unlockTime} lockTime={batchTime.lockTime} onChange={updateBatchTime} onApply={applyBatchTime} onClear={clearBatchTime} />
        </div>
    );

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--overlay grid-cols-1">
            <div ref={dialogRef} {...guardProps} role="dialog" aria-modal="true" aria-labelledby="permission-modal-title" tabIndex={-1}
                className="mc-modal mc-modal--medium mc-modal--resizable min-w-0 [@media(max-height:550px)]:overflow-y-auto">
                <div className="mc-modal__header mc-modal__header--dark flex-wrap">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div className="p-2 bg-white/10 rounded-xl backdrop-blur-md border border-white/10"><ShieldCheck className="w-6 h-6 text-emerald-400" /></div>
                        <div className="min-w-0">
                            <h3 id="permission-modal-title" className="text-base font-bold tracking-tight text-balance sm:text-lg">{batch ? '批量分配权限' : '模块权限与时间控制'}</h3>
                            {batch ? (
                                <p className="mt-0.5 flex gap-2 text-xs text-slate-300">
                                    <strong className="shrink-0 text-emerald-300">已选 {batch.count} 个账号</strong>
                                    <span className="truncate">{batch.sampleNames?.slice(0, 3).join('、')}{batch.sampleNames?.length > 0 && batch.count > Math.min(batch.sampleNames.length, 3) ? ' 等' : ''}</span>
                                </p>
                            ) : <p className="text-xs text-slate-400 font-medium">正在编辑 <span className="text-white font-bold [overflow-wrap:anywhere]">{user?.username}</span></p>}
                        </div>
                    </div>
                    <label className="relative order-last w-full sm:order-none sm:w-56">
                        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-300" />
                        <input type="text" disabled={busy} aria-label="搜索模块或类目名称" value={searchTerm} onChange={event => setSearchTerm(event.target.value)} placeholder="搜索模块 / 类目名称" className="w-full rounded-lg border border-white/15 bg-white/10 py-2 pl-9 pr-3 text-sm text-white placeholder:text-slate-400 outline-none focus:border-white/40" />
                    </label>
                    <button type="button" onClick={requestClose} disabled={busy} aria-label="关闭权限设置窗口" className="mc-icon-button mc-modal__close !text-white/60 hover:!bg-white/10 hover:!text-white"><X className="w-5 h-5" /></button>
                </div>
                <fieldset disabled={busy} className="min-w-0 shrink-0 border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-5 dark:border-slate-700 dark:bg-slate-800">
                    {batch && <PermissionModes mode={mode} inheritsTimes={Object.keys(batch.grantorTimeRules || {}).length > 0}
                        onChange={key => { setMode(key); setShowBatchTimeEditor(false); }} />}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-slate-500">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="dark:text-slate-300">已选</span><span className="text-indigo-600 dark:text-indigo-300">{counts.selectedPlatform} 个平台</span><span className="text-slate-300">·</span><span className="text-violet-600 dark:text-violet-300">{counts.selectedAgent} 个智能体</span>
                            <span className="ml-1 text-[10px] font-medium text-slate-500 dark:text-slate-400">{searching ? `匹配 ${visibleLinks.length} 个模块` : `共 ${counts.totalPlatform} 个平台 · ${counts.totalAgent} 个智能体`}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                            <button type="button" onClick={toggleAll} disabled={!visibleLinks.length} className={`mc-button mc-button--ghost mc-button--compact px-2 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${allSelected ? 'text-red-600 dark:text-red-300' : 'text-indigo-600 dark:text-indigo-300'}`} aria-label={selectLabel}>
                                {allSelected ? <Eraser className="h-3.5 w-3.5" /> : <CheckCheck className="h-3.5 w-3.5" />}{searching ? selectLabel : allSelected ? '清空' : '全选'}
                            </button>
                            {showTime && <button type="button" onClick={() => setShowBatchTimeEditor(previous => !previous)} disabled={selectedCount === 0 && !showBatchTimeEditor} aria-expanded={showBatchTimeEditor} aria-controls="permission-batch-time-editor" className="mc-button mc-button--secondary mc-button--compact border-violet-200 px-2.5 text-xs text-violet-600 dark:border-violet-500/50 dark:text-violet-300"><CalendarClock className="h-3.5 w-3.5" />{showBatchTimeEditor ? '收起时间' : '统一设置时间'}</button>}
                        </div>
                    </div>
                    {!batch && timeEditor}
                </fieldset>
                <div className="mc-modal__body custom-scrollbar min-w-0 [@media(max-height:550px)]:shrink-0">
                    <fieldset ref={contentRef} disabled={busy} className="mc-modal__content min-w-0">
                        {batch && timeEditor && <div className="mb-4">{timeEditor}</div>}
                        <ModulePermissionGroups groups={groups} selectedIds={selectedIds} timeRules={timeRules} expandedTimeId={expandedTimeId}
                            onToggleId={toggleId} onToggleGroup={batch ? toggleGroup : undefined} showTime={showTime} onUpdateTimeRule={updateTimeRule} onToggleTime={setExpandedTimeId} />
                    </fieldset>
                </div>
                {batch && (formError || batch.error) && <p role="alert" className="mc-alert mc-alert--error mx-4 mb-2 max-h-20 shrink-0 overflow-auto [overflow-wrap:anywhere]">{formError || batch.error}</p>}
                <div className="mc-modal__footer items-center [@media(max-height:550px)]:sticky [@media(max-height:550px)]:bottom-0 [@media(max-height:550px)]:bg-slate-50 dark:[@media(max-height:550px)]:bg-slate-800">
                    {batch && <p role="status" className="mr-auto w-full text-xs font-semibold text-slate-600 md:w-auto dark:text-slate-300">{busy ? batch.progress || '正在分配权限…' : `${batch.count} 个账号 · ${selectedCount} 个模块`}</p>}
                    <button type="button" onClick={requestClose} disabled={busy} className="mc-button mc-button--secondary max-md:!flex-auto">取消</button>
                    {batch ? (
                        <button type="button" onClick={saveBatch} disabled={!batch.count || !selectedCount || busy}
                            className={`mc-button max-md:!flex-auto ${mode === 'add' ? 'mc-button--primary' : 'mc-button--danger'}`}>
                            {busy && <Loader2 size={16} className="animate-spin"/>}{busy ? '正在保存' : `${MODES[mode].label}权限`}
                        </button>
                    ) : <button type="button" onClick={() => onSave(user.id, selectedIds, permissionRulesForSave(timeRules, currentUserTimeRules))} className="mc-button mc-button--primary">保存设置</button>}
                </div>
            </div>
        </div>
    );
};

export default PermissionModal;
