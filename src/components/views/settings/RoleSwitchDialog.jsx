import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, GraduationCap, Info, Loader2, Presentation, ShieldCheck, UserCog, X } from 'lucide-react';
import { api } from '../../../utils/api';
import { notify } from '../../../utils/uiFeedback';
import { useModalAccessibility } from '../../../hooks/useModalAccessibility';
import AccountReviewList, { ROLE_LABELS } from './AccountReviewList';
import { actionTargets, roleOf } from './userBatch';

const ROLE_OPTIONS = [
    { value: 'student', label: '学生', icon: GraduationCap, description: '加入一个教师班级，使用教师分配的模块。' },
    { value: 'teacher', label: '教师', icon: Presentation, description: '拥有自己的班级，可创建学生并向下分配模块。' },
    { value: 'admin', label: '管理员', icon: ShieldCheck, description: '管理自己创建的教师和学生，按白名单使用模块。' }
];
const groupLabel = group => group.kind === 'custom' ? group.name : `${group.username} 的组`;
const classLabel = item => item.teacherUsername && item.teacherUsername !== item.name ? `${item.name}（${item.teacherUsername}）` : item.name;

function BatchReview({ targets, role, destination, acknowledged, onAcknowledge, disabled }) {
    const headingRef = useRef(null);
    useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, []);

    return (
        <>
            <div className="space-y-1 [overflow-wrap:anywhere]">
                <h4 ref={headingRef} tabIndex={-1} className="text-base font-black text-slate-900 outline-none dark:text-white">将 {targets.length} 个账号切换为{ROLE_LABELS[role]}</h4>
                {destination && <p className="text-sm text-slate-600 dark:text-slate-300">{role === 'teacher' ? '所属用户组' : '加入班级'} · {destination}</p>}
            </div>
            <AccountReviewList targets={targets} role={role} disabled={disabled} />
            {role === 'admin' && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                    <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-amber-600" checked={acknowledged} disabled={disabled}
                        onChange={event => onAcknowledge(event.target.checked)} />
                    我已核对名单，确认授予以上 {targets.length} 个账号管理员身份，允许他们创建和管理教师及其学生。
                </label>
            )}
        </>
    );
}

/**
 * A single teacher can move between groups. A batch only changes identities,
 * so accounts already in the chosen role keep their classes and groups.
 */
export default function RoleSwitchDialog({ user, users, classes = [], groups = [], onClose, onSwitched, onBatchSubmit, busy = false, progress, error }) {
    const titleId = useId();
    const batch = Array.isArray(users);
    const currentRole = batch ? '' : roleOf(user);
    const [role, setRole] = useState(currentRole);
    const [reviewedAccounts, setReviewedAccounts] = useState(null);
    const [acknowledged, setAcknowledged] = useState(false);
    const [classId, setClassId] = useState('');
    const ownGroup = currentRole === 'teacher'
        ? (user.custom_group_id ? `g${user.custom_group_id}` : user.group_owner_name ? String(user.group_owner_id) : 'direct')
        : 'direct';
    const [groupOwnerId, setGroupOwnerId] = useState(ownGroup);
    const [submitting, setSubmitting] = useState(false);
    const saving = submitting || busy;
    const dialogRef = useModalAccessibility(true, () => { if (!saving) onClose(); });

    const targets = batch ? actionTargets(users, 'role', role) : [user];
    const skipped = batch ? users.length - targets.length : 0;
    // If only failed accounts remain after a partial save, review that list again.
    const accountKey = targets.map(account => `${account.id}:${roleOf(account)}`).join(',');
    const reviewing = reviewedAccounts === accountKey;
    const targetIds = new Set(targets.map(account => Number(account.id)));
    const adminGroups = groups.filter(group => group.id !== 'direct' && (group.kind === 'custom' || !targetIds.has(Number(group.id))));
    const joinableClasses = classes.filter(item => !targetIds.has(Number(item.teacherUserId)));
    const selectedClass = joinableClasses.find(item => String(item.id) === classId);
    const selectedGroup = adminGroups.find(group => String(group.id) === groupOwnerId);
    const leavingTeachers = role && role !== 'teacher' ? targets.filter(account => account.role === 'teacher') : [];
    // Cross-page selection can contain lightweight account rows without a student count.
    const counts = new Map(classes.map(item => [Number(item.teacherUserId), Number(item.studentCount)]));
    const occupied = leavingTeachers.filter(account => Number(account.studentCount) > 0 || counts.get(Number(account.id)) > 0);
    const ownedTeachers = groups.reduce((total, group) => targetIds.has(Number(group.id)) ? total + Number(group.teacherCount || 0) : total, 0);
    const unchanged = batch ? !targets.length : role === currentRole && (role !== 'teacher' || groupOwnerId === ownGroup);
    const missingClass = role === 'student' && !selectedClass;
    const missingGroup = role === 'teacher' && groupOwnerId !== 'direct' && !selectedGroup;
    const canSubmit = Boolean(role) && !unchanged && !occupied.length && !missingClass && !missingGroup && !saving
        && (!reviewing || role !== 'admin' || acknowledged);

    const submit = async event => {
        event.preventDefault();
        if (!canSubmit) return;
        if (batch && !reviewing) {
            setAcknowledged(false);
            setReviewedAccounts(accountKey);
            return;
        }
        const payload = {
            role,
            ...(role === 'student' ? { classId: Number(classId) } : {}),
            ...(role === 'teacher' ? { groupOwnerId: groupOwnerId === 'direct' ? null : groupOwnerId.startsWith('g') ? groupOwnerId : Number(groupOwnerId) } : {})
        };
        setSubmitting(true);
        try {
            if (batch) {
                await onBatchSubmit(payload);
                return;
            }
            await api.patch(`/users/${user.id}/role`, payload, { fallback: '切换身份失败', retry: 0 });
            notify(role === currentRole ? `已把 ${user.username} 移到新的用户组` : `${user.username} 已切换为${ROLE_LABELS[role]}`, 'success');
            onSwitched();
            onClose();
        } catch (error) {
            notify(error.message || '切换身份失败', 'error');
        } finally {
            setSubmitting(false);
        }
    };

    const destination = role === 'teacher' ? (selectedGroup ? groupLabel(selectedGroup) : '超级管理员直属')
        : role === 'student' && selectedClass ? classLabel(selectedClass) : '';
    const singleAction = unchanged ? '请选择新身份' : role === currentRole ? '移动到该组' : `切换为${ROLE_LABELS[role]}`;
    const batchAction = saving ? '正在切换…' : reviewing ? `确认切换为${ROLE_LABELS[role]}` : '核对名单';

    return (
        <div className="mc-window-backdrop fixed inset-0 z-[300] flex items-center justify-center bg-slate-950/50 p-3 backdrop-blur-sm sm:p-5"
            onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
            <form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onSubmit={submit}
                className="role-switch-dialog relative flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-[1.75rem] border border-slate-200 bg-white shadow-2xl outline-none dark:border-slate-700 dark:bg-slate-900">
                <header className="flex shrink-0 items-start gap-3 border-b border-slate-100 p-4 sm:px-6 sm:pt-6 dark:border-slate-800">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300"><UserCog className="h-5 w-5" /></span>
                    <div className="min-w-0 flex-1">
                        <h3 id={titleId} className="text-lg font-black text-slate-900 dark:text-white">{batch ? '批量切换身份' : '切换身份'}</h3>
                        <p className="mt-0.5 text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
                            {batch ? <span role="status" className="flex flex-wrap gap-x-2">
                                <span>已选 {users.length}<span className={role ? 'hidden sm:inline' : ''}> 个账号</span></span>
                                {role && <>
                                    <strong className="text-indigo-700 dark:text-indigo-300">变更 {targets.length}</strong>
                                    <span>跳过 {skipped}</span>
                                </>}
                            </span>
                                : <><strong className="text-slate-700 dark:text-slate-200">{user.username}</strong> · 当前为{ROLE_LABELS[currentRole]}</>}
                        </p>
                    </div>
                    <button type="button" onClick={onClose} disabled={saving} aria-label="关闭" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
                </header>

                <div key={reviewing ? 'review' : 'choose'} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:px-6 sm:py-5">
                    {reviewing ? (
                        <BatchReview targets={targets} role={role} destination={destination} disabled={saving}
                            acknowledged={acknowledged} onAcknowledge={setAcknowledged} />
                    ) : (
                        <fieldset className="min-w-0 space-y-4" disabled={saving}>
                            <legend className="mb-2 text-xs font-bold text-slate-500 dark:text-slate-400">新身份</legend>
                            <div className="grid gap-2 sm:grid-cols-3">
                                {ROLE_OPTIONS.map(option => {
                                    const Icon = option.icon;
                                    const selected = role === option.value;
                                    return (
                                        <label key={option.value} className="role-switch-option relative" data-selected={selected || undefined}>
                                            <input type="radio" name="role" value={option.value} aria-label={option.label} checked={selected} onChange={() => setRole(option.value)}
                                                className={batch ? 'absolute right-3 top-3.5 h-4 w-4 cursor-pointer accent-indigo-600' : 'sr-only'} />
                                            <span className="flex items-center justify-between gap-2">
                                                <span className="inline-flex items-center gap-1.5 text-sm font-black"><Icon className="h-4 w-4" aria-hidden="true" />{option.label}</span>
                                                {option.value === currentRole && <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-500 dark:bg-slate-800">当前</span>}
                                            </span>
                                            <span className="mt-1 block text-[11px] leading-4 text-slate-500 dark:text-slate-400">{option.description}</span>
                                        </label>
                                    );
                                })}
                            </div>

                            {role === 'teacher' && (!batch || targets.length > 0) && (
                                <label className="block text-slate-500 dark:text-slate-400">
                                    <span className="mb-1.5 block text-xs font-bold">所属用户组</span>
                                    <select value={groupOwnerId} onChange={event => setGroupOwnerId(event.target.value)} aria-label="所属用户组" className="mc-input w-full">
                                        <option value="direct">超级管理员直属</option>
                                        {adminGroups.map(group => <option key={group.id} value={String(group.id)}>{groupLabel(group)}</option>)}
                                    </select>
                                    <span className="mt-1 block text-[11px]">加入管理员的组后，该管理员可以管理组内教师及其学生。独立用户组由超级管理员管理。</span>
                                </label>
                            )}

                            {role === 'student' && !unchanged && (
                                <label className="block text-slate-500 dark:text-slate-400">
                                    <span className="mb-1.5 block text-xs font-bold">加入班级</span>
                                    <select value={classId} onChange={event => setClassId(event.target.value)} className="mc-input w-full" required disabled={!joinableClasses.length}>
                                        <option value="">{joinableClasses.length ? '请选择教师班级' : '没有可加入的教师班级'}</option>
                                        {joinableClasses.map(item => <option key={item.id} value={item.id}>{classLabel(item)}</option>)}
                                    </select>
                                </label>
                            )}
                        </fieldset>
                    )}

                    {batch && skipped > 0 && (
                        <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">
                            {skipped} 个账号已经是{ROLE_LABELS[role]}，将自动跳过。{role === 'teacher' && '原有教师的用户组不变。'}{role === 'student' && '原有学生的班级不变。'}
                        </p>
                    )}
                    {occupied.length > 0 && (
                        <p role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-5 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                            {batch ? <span className="[overflow-wrap:anywhere]">{occupied.slice(0, 3).map(item => item.username).join('、')}{occupied.length > 3 ? `等 ${occupied.length} 名教师` : ''} 的班级仍有学生。请先转移学生，或取消勾选这些教师。</span>
                                : `该教师班级还有 ${user.studentCount || counts.get(Number(user.id))} 名学生。请先在学生的「管理」里把他们调到其他班级，再切换身份。`}
                        </p>
                    )}
                    {!occupied.length && leavingTeachers.length > 0 && (
                        <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />{batch ? `切换后将解散 ${leavingTeachers.length} 名教师的空班级。` : '切换后将解散该教师的空班级。'}</p>
                    )}
                    {role && role !== 'admin' && ownedTeachers > 0 && (
                        <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />原管理员组内的 {ownedTeachers} 名教师及其学生将转为超级管理员直属。</p>
                    )}
                    {role && role !== currentRole && !unchanged && (
                        <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />原有的模块权限会保留，切换后可在「权限配置」中调整。对方下一次操作即按新身份生效。</p>
                    )}
                </div>

                <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-100 bg-slate-50/70 p-4 sm:px-6 dark:border-slate-800 dark:bg-slate-900/60">
                    {progress && <p role="status" className="w-full text-xs text-indigo-700 dark:text-indigo-300">{progress}</p>}
                    {error && <p role="alert" className="max-h-20 w-full overflow-y-auto text-xs leading-5 text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>}
                    <button type="button" onClick={reviewing ? () => setReviewedAccounts(null) : onClose} disabled={saving}
                        className="mc-button mc-button--ghost">{reviewing ? '上一步' : '取消'}</button>
                    <button type="submit" disabled={!canSubmit} className="mc-button mc-button--accent disabled:opacity-50">
                        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                        {batch ? batchAction : singleAction}
                    </button>
                </footer>
            </form>
        </div>
    );
}
