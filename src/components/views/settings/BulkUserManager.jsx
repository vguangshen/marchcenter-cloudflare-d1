import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Check, CheckCircle2, FolderInput, KeyRound, Minus, ShieldCheck, Trash2, UserCog, X } from 'lucide-react';
import AccountReviewList from './AccountReviewList';
import RoleSwitchDialog from './RoleSwitchDialog';
import GroupMoveDialog from './GroupMoveDialog';
import WindowTransition from '../../feedback/WindowTransition';
import { useModalAccessibility } from '../../../hooks/useModalAccessibility';
import { notify } from '../../../utils/uiFeedback';
import { actionTargets, performUserBatch } from './userBatch';

const PermissionModal = lazy(() => import('../../modals/PermissionModal'));

const actions = {
    permissions: { label: '分配权限', icon: ShieldCheck },
    enable: { label: '启用', icon: CheckCircle2, note: '启用后，账号可重新登录并使用原有权限。' },
    disable: { label: '禁用', icon: Ban, note: '禁用后，用户将无法登录。已有权限会保留，之后可以重新启用。' },
    role: { label: '切换身份', icon: UserCog },
    group: { label: '转移用户组', icon: FolderInput },
    reset: { label: '重置密码', icon: KeyRound, note: '将采用与单个账号相同的重置规则。旧登录按当前会话策略撤销，用户登录后会被提醒修改密码（逾期是否锁定由“到期强制改密”开关决定）。' },
    delete: { label: '删除', icon: Trash2, note: '将永久删除账号和关联数据，无法恢复。教师班级仍有学生时，请先转移或删除学生。' }
};

function ConfirmBatch({ action, selected, onSubmit, onClose, busy, error, progress }) {
    const ref = useModalAccessibility(true, onClose);
    const targets = actionTargets(selected, action);
    const skipped = selected.length - targets.length;
    const { label, icon: Icon, note } = actions[action];
    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--overlay">
            <div role="alertdialog" aria-modal="true" aria-labelledby="bulk-title" aria-describedby="bulk-note"
                className="mc-modal mc-modal--compact" ref={ref} tabIndex={-1}>
                <div className="mc-modal__header flex items-center justify-between gap-2">
                    <h3 id="bulk-title" className="flex items-center gap-2 font-bold"><Icon size={19} />批量{label}</h3>
                    <button type="button" aria-label="关闭" className="mc-icon-button" onClick={onClose} disabled={busy}><X size={18} /></button>
                </div>
                <div className="mc-modal__body space-y-3 text-sm">
                    <p className="font-bold">将对 {targets.length} 个账号执行{label}{skipped ? `，跳过 ${skipped} 个状态相同的账号` : ''}</p>
                    <p id="bulk-note" className="text-xs leading-5 text-slate-600 dark:text-slate-300">{note}</p>
                    <AccountReviewList targets={targets} disabled={busy} />
                    {targets.length > 200 && <p className="text-xs">每 200 人提交一次，已完成的批次不会因后续失败而撤销。</p>}
                    {busy && <p role="status">{progress}</p>}
                    {error && <p role="alert" className="mc-alert mc-alert--error">{error}</p>}
                </div>
                <div className="mc-modal__footer">
                    <button type="button" className="mc-button mc-button--secondary" onClick={onClose} disabled={busy}>取消</button>
                    <button type="button" className={`mc-button ${action === 'delete' ? 'bulk-confirm-delete' : 'mc-button--primary'}`}
                        onClick={() => onSubmit({})} disabled={busy || !targets.length}>
                        {busy ? '处理中…' : `确认${label} (${targets.length})`}
                    </button>
                </div>
            </div>
        </div>
    );
}

export function BulkSelectControls({ list, pending }) {
    const { rows, selection: selectedIds, total } = list;
    const checked = rows.filter(user => selectedIds.has(user.id)).length;
    const all = checked > 0 && checked === rows.length;
    const mixed = checked > 0 && !all;
    return (
        <div className="bulk-checks">
            <label className="inline-flex cursor-pointer items-center gap-2" title="仅选择本页已展开、已加载的匹配账号">
                <span className="user-select-box">
                    <input type="checkbox" checked={all} disabled={pending || !rows.length}
                        ref={el => { if (el) el.indeterminate = mixed; }}
                        onChange={() => list.selectRows(rows, !all)} />
                    <span className="user-select-box__mark">{all ? <Check size={13} strokeWidth={3} /> : mixed && <Minus size={13} strokeWidth={3} />}</span>
                </span>
                全选本页
            </label>
            {!pending && total > 0 && <button type="button" onClick={() => list.selectAll()}>选中全部 {total} 个结果</button>}
        </div>
    );
}

function SelectedAccounts({ list, onClose }) {
    const ref = useModalAccessibility(true, onClose);
    const remove = user => {
        list.selectRows([user], false);
        if (list.selected.length === 1) onClose();
    };
    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--overlay">
            <div role="dialog" aria-modal="true" aria-labelledby="selected-title" className="mc-modal mc-modal--compact" ref={ref} tabIndex={-1}>
                <div className="mc-modal__header flex items-center justify-between gap-2">
                    <h3 id="selected-title" className="font-bold">已选账号</h3>
                    <button type="button" aria-label="关闭" className="mc-icon-button" onClick={onClose}><X size={18} /></button>
                </div>
                <div className="mc-modal__body space-y-3">
                    <p className="text-sm" role="status">共 {list.selected.length} 个账号，包含其他页和筛选条件下的选择</p>
                    <AccountReviewList targets={list.selected} onRemove={remove} />
                </div>
                <div className="mc-modal__footer">
                    <button type="button" className="mc-button mc-button--primary" onClick={onClose}>完成</button>
                </div>
            </div>
        </div>
    );
}

export default function BulkUserManager({ list, currentUser, classes, groups,
    allLinks = [], agentPlatforms = [], onChanged, onBatchDelete, isDarkMode, id }) {
    const { selected, reading, action, setAction } = list;
    const [progress, setProgress] = useState('');
    const [error, setError] = useState('');
    const busy = Boolean(progress);
    const active = useRef(true);
    useEffect(() => {
        active.current = true;
        return () => { active.current = false; };
    }, []);
    const superAdmin = currentUser.role === 'super_admin';
    const grantorTimeRules = useMemo(() => superAdmin ? {} : Object.fromEntries(
        allLinks.filter(link => link._overrideTime).map(link => [link.id, link._overrideTime])
    ), [superAdmin, allLinks]);
    const close = () => { if (!busy) { setAction(''); setError(''); } };
    const submit = async payload => {
        if (busy) return;
        const targets = action === 'group'
            ? actionTargets(selected, action, payload.groupKey, groups)
            : actionTargets(selected, action, payload.role);
        if (action === 'group') payload = payload.request;
        if (!targets.length) return;
        setError('');
        setProgress('正在提交…');
        try {
            const result = await performUserBatch({ targets, action, payload, onBatchDelete, progress: setProgress, isActive: () => active.current });
            if (!active.current) return;
            const count = result.completed.size;
            if (result.error) {
                const remaining = targets.filter(user => !result.completed.has(user.id));
                list.replaceSelection(remaining);
                setError(`已完成 ${count} 个，保留 ${remaining.length} 个待核对账号。${result.error}`);
            } else {
                if (action === 'enable' || action === 'disable') {
                    list.replaceSelection(selected.map(user => ({ ...user, is_disabled: action === 'disable' })));
                } else if (action !== 'permissions') list.replaceSelection([]);
                setAction('');
                notify(`${actions[action].label}完成，共处理 ${count} 个账号`, 'success');
            }
            onChanged?.();
        } finally {
            setProgress('');
        }
    };
    const dialogProps = { busy, progress, error, onClose: close };
    const disabledCount = selected.filter(user => user.is_disabled).length;
    const teacherCount = selected.filter(user => user.role === 'teacher').length;
    return (
        <div id={id} className="bulk-tray">
            <div className="bulk-summary">
                <strong role="status">已选 <b>{selected.length}</b> 个账号</strong>
                {reading ? (
                    <button type="button" onClick={list.cancelRead}>正在选择 {reading.count} / {reading.total} · 取消</button>
                ) : selected.length > 0 && <>
                    <button type="button" onClick={() => setAction('review')}>查看已选</button>
                    <button type="button" onClick={() => list.replaceSelection([])}>清空</button>
                </>}
            </div>
            <div className="bulk-actions" role="group" aria-label="批量管理操作">
                {Object.entries(actions).map(([key, { label, icon: Icon }]) => {
                    if ((key === 'role' || key === 'group') && !superAdmin) return null;
                    const disabled = Boolean(reading) || !selected.length || (key === 'disable' && disabledCount === selected.length) || (key === 'enable' && !disabledCount)
                        || (key === 'group' && !teacherCount);
                    return <button key={key} type="button" className={`bulk-action bulk-action--${key}`} onClick={() => setAction(key)} disabled={disabled}>
                        <Icon size={15} aria-hidden="true" />{label}
                    </button>;
                })}
            </div>
            {list.readError && <p role="alert" className="w-full text-xs text-red-600 dark:text-red-300">{list.readError}</p>}
            {createPortal(<div className={isDarkMode ? 'dark' : ''}>
                <WindowTransition>{action === 'review' && <SelectedAccounts list={list} onClose={close} />}</WindowTransition>
                <Suspense fallback={<div className="mc-modal-backdrop mc-modal-backdrop--overlay" role="status">正在加载权限配置…</div>}>
                    <WindowTransition>{action === 'permissions' && (
                        <PermissionModal isOpen allLinks={allLinks} agentPlatforms={agentPlatforms} onClose={close} onSave={submit}
                            batch={{ count: selected.length, sampleNames: selected.slice(0, 3).map(user => user.username), grantorTimeRules, busy, progress, error }} />
                    )}</WindowTransition>
                </Suspense>
                <WindowTransition>{action === 'role' && superAdmin && (
                    <RoleSwitchDialog users={selected} classes={classes} groups={groups} onBatchSubmit={submit} {...dialogProps} />
                )}</WindowTransition>
                <WindowTransition>{action === 'group' && superAdmin && (
                    <GroupMoveDialog users={selected} groups={groups} onSubmit={submit} {...dialogProps} />
                )}</WindowTransition>
                <WindowTransition>{action && !['permissions', 'role', 'group', 'review'].includes(action) && (
                    <ConfirmBatch action={action} selected={selected} onSubmit={submit} {...dialogProps} />
                )}</WindowTransition>
            </div>, document.body)}
        </div>
    );
}
