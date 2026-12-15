import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    ArrowLeft, Ban, Check, CheckCircle2, ChevronLeft, ChevronRight, KeyRound, ListChecks,
    Minus, Search, ShieldCheck, Trash2, UserCog, X
} from 'lucide-react';
import SettingsPageHeader from './SettingsPageHeader';
import AccountReviewList from './AccountReviewList';
import ClassPicker from './ClassPicker';
import UserGroupPicker from './UserGroupPicker';
import UserAccountRow from './UserAccountRow';
import RoleSwitchDialog from './RoleSwitchDialog';
import PermissionModal from '../../modals/PermissionModal';
import LoadErrorNotice from '../../feedback/LoadErrorNotice';
import WindowTransition from '../../feedback/WindowTransition';
import { useModalAccessibility } from '../../../hooks/useModalAccessibility';
import { notify } from '../../../utils/uiFeedback';
import { actionTargets, performUserBatch } from './userBatch';
import { useBulkSelection } from './useBulkSelection';

const actions = {
    permissions: { label: '分配权限', icon: ShieldCheck },
    enable: { label: '启用', icon: CheckCircle2, note: '启用后，账号可重新登录并使用原有权限。' },
    disable: { label: '禁用', icon: Ban, note: '禁用后，用户将无法登录。已有权限会保留，之后可以重新启用。' },
    role: { label: '切换身份', icon: UserCog },
    reset: { label: '重置密码', icon: KeyRound, note: '将采用与单个账号相同的重置规则。旧登录按当前会话策略撤销，用户需在规定期限内修改密码。' },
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

function BulkFilters({ list, currentUser, groups, classes, teacher }) {
    const { filter, filters, keyword, setKeyword } = list;
    const superAdmin = currentUser.role === 'super_admin';
    const owners = new Set(groups.filter(group => group.kind !== 'custom').map(group => Number(group.id)));
    const classOptions = classes.filter(item => {
        if (filters.group === 'all') return true;
        if (filters.group === 'direct') return !item.groupId && !owners.has(Number(item.groupOwnerId));
        if (String(filters.group).startsWith('g')) return filters.group === `g${item.groupId}`;
        return Number(item.groupOwnerId) === Number(filters.group);
    }).filter(item => item.teacherUserId).map(item => ({ ...item, id: item.teacherUserId }));
    if (teacher && filters.teacherId === teacher.id && !classOptions.some(item => item.id === teacher.id)) {
        classOptions.push({ id: teacher.id, name: teacher.class_name || teacher.username });
    }
    return (
        <div className="bulk-filters">
            <label className="bulk-search">
                <Search size={16} aria-hidden="true" />
                <input type="search" aria-label="搜索用户名、邮箱或 IP" placeholder="搜索用户名、邮箱或 IP"
                    value={keyword} onChange={event => setKeyword(event.target.value)} />
            </label>
            {superAdmin && <UserGroupPicker groups={groups} selected={filters.group} isSuperAdmin
                onSelect={group => filter({ group: String(group), teacherId: '' })} />}
            {currentUser.role !== 'teacher' && <>
                <select aria-label="筛选身份" value={filters.role} onChange={event => filter({ role: event.target.value, teacherId: '' })}>
                    <option value="">全部身份</option>
                    {superAdmin && <option value="admin">管理员</option>}
                    <option value="teacher">教师</option>
                    <option value="student">学生</option>
                </select>
                <ClassPicker filter classes={[{ id: '', name: '全部班级' }, ...classOptions]} value={filters.teacherId}
                    label="按班级筛选学生" className="user-toolbar-btn" onChange={id => filter({ teacherId: id, role: id ? 'student' : '' })} />
            </>}
            <select aria-label="筛选状态" value={filters.status} onChange={event => filter({ status: event.target.value })}>
                <option value="">全部状态</option><option value="enabled">已启用</option><option value="disabled">已禁用</option>
            </select>
        </div>
    );
}

function BulkTable({ list, currentUser }) {
    const { rows, page, pages, total, selection, selectRows, loading, error, review, reading } = list;
    const checked = rows.filter(user => selection.has(user.id)).length;
    const all = checked > 0 && checked === rows.length;
    const mixed = checked > 0 && !all;
    const scroll = useRef(null);
    useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [page, review, list.filters]);
    return (
        <div className="bulk-table">
            <div className="bulk-head">
                <div className="bulk-checks">
                    <label className="inline-flex cursor-pointer items-center gap-2">
                        <span className="user-select-box">
                            <input type="checkbox" checked={all} disabled={!rows.length || reading !== null}
                                ref={el => { if (el) el.indeterminate = mixed; }}
                                onChange={() => selectRows(rows, !all)} />
                            <span className="user-select-box__mark">{all ? <Check size={13} strokeWidth={3} /> : mixed && <Minus size={13} strokeWidth={3} />}</span>
                        </span>
                        全选本页
                    </label>
                    {reading !== null
                        ? <button type="button" onClick={list.cancelRead}>正在选择 {reading} / {total} · 取消</button>
                        : !review && total > 0 && <button type="button" onClick={list.selectAll}>选中全部 {total} 个结果</button>}
                </div>
                <span className="bulk-columns">身份</span><span className="bulk-columns">班级</span><span className="bulk-columns">状态</span>
            </div>
            {error && <div className="p-3"><LoadErrorNotice compact message={error} onRetry={list.refresh} /></div>}
            <ul ref={scroll} aria-busy={loading} aria-label={review ? '已选账号' : '可选账号'} className="bulk-rows custom-scrollbar" inert={reading !== null}>
                {rows.map(user => <li key={user.id}>
                    <UserAccountRow user={user} currentUser={currentUser} selectMode selectedIds={selection}
                        onToggleSelect={item => selectRows([item], !selection.has(item.id))} />
                </li>)}
            </ul>
            {!rows.length && !error && <p role="status" className="bulk-empty">{loading ? '正在读取账号…' : '没有匹配的可管理账号'}</p>}
            <nav aria-label="批量账号分页" className="bulk-pagination">
                <span>{review ? '已选' : '匹配'} {total} 个账号</span>
                <button type="button" aria-label="上一页" disabled={page <= 1 || reading !== null} onClick={() => list.goTo(page - 1)}><ChevronLeft size={16} /></button>
                {page} / {Math.max(page, pages)}
                <button type="button" aria-label="下一页" disabled={page >= pages || reading !== null} onClick={() => list.goTo(page + 1)}><ChevronRight size={16} /></button>
            </nav>
        </div>
    );
}

export default function BulkUserManager({ currentUser, classes, groups, initialGroup, initialSearch, teacher,
    allLinks = [], agentPlatforms = [], onChanged, onBatchDelete, onExit, isDarkMode }) {
    const list = useBulkSelection(initialGroup, initialSearch, teacher);
    const { selected, review, reading } = list;
    const [action, setAction] = useState('');
    const [progress, setProgress] = useState('');
    const [error, setError] = useState('');
    const busy = Boolean(progress);
    const active = useRef(true);
    const root = useRef(null);
    useEffect(() => {
        active.current = true;
        root.current?.scrollIntoView({ block: 'start' });
        return () => { active.current = false; };
    }, []);
    const superAdmin = currentUser.role === 'super_admin';
    const grantorTimeRules = useMemo(() => superAdmin ? {} : Object.fromEntries(
        allLinks.filter(link => link._overrideTime).map(link => [link.id, link._overrideTime])
    ), [superAdmin, allLinks]);
    const close = () => { if (!busy) { setAction(''); setError(''); } };
    const submit = async payload => {
        if (busy) return;
        const targets = actionTargets(selected, action, payload.role);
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
            list.refresh();
            onChanged?.();
        } finally {
            setProgress('');
        }
    };
    const dialogProps = { busy, progress, error, onClose: close };
    const disabledCount = selected.filter(user => user.is_disabled).length;
    return (
        <div className="user-directory bulk-users" ref={root} inert={Boolean(action)}>
            <SettingsPageHeader icon={ListChecks} title="批量操作"
                description="翻页和切换筛选时保留勾选，可随时查看已选名单。"
                actions={<button type="button" aria-label="返回用户管理" className="user-toolbar-btn bulk-back" disabled={busy} onClick={onExit}><ArrowLeft size={16} /><span>返回用户管理</span></button>} />
            <div inert={reading !== null || busy}>
                {!review && <BulkFilters list={list} currentUser={currentUser} groups={groups} classes={classes} teacher={teacher} />}
                <div className="bulk-tray">
                    <div className="bulk-summary">
                        <strong role="status">已选 <b>{selected.length}</b> 个账号</strong>
                        {selected.length > 0 && <>
                            <button type="button" onClick={list.toggleReview} aria-pressed={review}>{review ? '返回筛选' : '查看已选'}</button>
                            <button type="button" onClick={() => list.replaceSelection([])}>清空</button>
                        </>}
                    </div>
                    <div className="bulk-actions" role="group" aria-label="批量管理操作">
                        {Object.entries(actions).map(([key, { label, icon: Icon }]) => {
                            if (key === 'role' && !superAdmin) return null;
                            const disabled = !selected.length || (key === 'disable' && disabledCount === selected.length) || (key === 'enable' && !disabledCount);
                            return <button key={key} type="button" className={`bulk-action bulk-action--${key}`} onClick={() => setAction(key)} disabled={disabled}>
                                <Icon size={15} aria-hidden="true" />{label}
                            </button>;
                        })}
                    </div>
                </div>
            </div>
            <BulkTable list={list} currentUser={currentUser} />
            {createPortal(<div className={isDarkMode ? 'dark' : ''}>
                <WindowTransition>{action === 'permissions' && (
                    <PermissionModal isOpen allLinks={allLinks} agentPlatforms={agentPlatforms} onClose={close} onSave={submit}
                        batch={{ count: selected.length, sampleNames: selected.slice(0, 3).map(user => user.username), grantorTimeRules, busy, progress, error }} />
                )}</WindowTransition>
                <WindowTransition>{action === 'role' && superAdmin && (
                    <RoleSwitchDialog users={selected} classes={classes} groups={groups} onBatchSubmit={submit} {...dialogProps} />
                )}</WindowTransition>
                <WindowTransition>{action && !['permissions', 'role'].includes(action) && (
                    <ConfirmBatch action={action} selected={selected} onSubmit={submit} {...dialogProps} />
                )}</WindowTransition>
            </div>, document.body)}
        </div>
    );
}
