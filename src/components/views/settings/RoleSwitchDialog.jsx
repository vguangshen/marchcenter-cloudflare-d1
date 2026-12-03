import React, { useId, useState } from 'react';
import { AlertTriangle, GraduationCap, Info, Loader2, Presentation, ShieldCheck, UserCog, X } from 'lucide-react';
import { api } from '../../../utils/api';
import { notify } from '../../../utils/uiFeedback';
import { useModalAccessibility } from '../../../hooks/useModalAccessibility';

const ROLE_OPTIONS = [
    { value: 'student', label: '学生', icon: GraduationCap, description: '加入一个教师班级，使用教师分配的模块。' },
    { value: 'teacher', label: '教师', icon: Presentation, description: '拥有自己的班级，可创建学生并向下分配模块。' },
    { value: 'admin', label: '管理员', icon: ShieldCheck, description: '管理自己创建的教师和学生，按白名单使用模块。' }
];
const ROLE_LABELS = { student: '学生', user: '学生', teacher: '教师', admin: '管理员', super_admin: '超级管理员' };

/**
 * Super administrator dialog that switches an account between student,
 * teacher and administrator. The server enforces every rule shown here.
 */
export default function RoleSwitchDialog({ user, classes, groups, onClose, onSwitched }) {
    const titleId = useId();
    const currentRole = user.role === 'user' ? 'student' : user.role;
    const [role, setRole] = useState(ROLE_OPTIONS.some(option => option.value === currentRole) ? currentRole : 'teacher');
    const [classId, setClassId] = useState('');
    const ownGroup = currentRole === 'teacher'
        ? (user.custom_group_id ? `g${user.custom_group_id}` : user.group_owner_name ? String(user.group_owner_id) : 'direct')
        : 'direct';
    const [groupOwnerId, setGroupOwnerId] = useState(ownGroup);
    const [saving, setSaving] = useState(false);
    const dialogRef = useModalAccessibility(true, () => { if (!saving) onClose(); });

    const adminGroups = groups.filter(group => group.id !== 'direct' && (group.kind === 'custom' || Number(group.id) !== Number(user.id)));
    const studentCount = Number(user.studentCount) || 0;
    const blockedByStudents = currentRole === 'teacher' && role !== 'teacher' && studentCount > 0;
    const currentGroup = ownGroup;
    const unchanged = role === currentRole && (role !== 'teacher' || groupOwnerId === currentGroup);
    const ownedTeachers = currentRole === 'admin' ? groups.find(group => Number(group.id) === Number(user.id))?.teacherCount || 0 : 0;
    const joinableClasses = classes.filter(item => Number(item.teacherUserId) !== Number(user.id));
    const missingClass = role === 'student' && currentRole !== 'student' && !classId;
    const canSubmit = !unchanged && !blockedByStudents && !missingClass && !saving;

    const submit = async event => {
        event.preventDefault();
        if (!canSubmit) return;
        setSaving(true);
        try {
            await api.patch(`/users/${user.id}/role`, {
                role,
                ...(role === 'student' ? { classId: Number(classId) } : {}),
                ...(role === 'teacher' ? { groupOwnerId: groupOwnerId === 'direct' ? null : groupOwnerId.startsWith('g') ? groupOwnerId : Number(groupOwnerId) } : {})
            }, { fallback: '切换身份失败', retry: 0 });
            notify(role === currentRole ? `已把 ${user.username} 移到新的用户组` : `${user.username} 已切换为${ROLE_LABELS[role]}`, 'success');
            onSwitched();
            onClose();
        } catch (error) {
            notify(error.message || '切换身份失败', 'error');
            setSaving(false);
        }
    };

    return (
        <div className="mc-window-backdrop fixed inset-0 z-[300] flex items-center justify-center bg-slate-950/50 p-5 backdrop-blur-sm"
            onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
            <form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onSubmit={submit}
                className="role-switch-dialog relative flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-[1.75rem] border border-slate-200 bg-white shadow-2xl outline-none dark:border-slate-700 dark:bg-slate-900">
                <header className="flex items-start gap-3 border-b border-slate-100 px-6 pb-4 pt-6 dark:border-slate-800">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300"><UserCog className="h-5 w-5" /></span>
                    <div className="min-w-0 flex-1">
                        <h3 id={titleId} className="text-lg font-black text-slate-900 dark:text-white">切换身份</h3>
                        <p className="mt-0.5 text-xs text-slate-500 [overflow-wrap:anywhere]"><strong className="text-slate-700 dark:text-slate-200">{user.username}</strong> · 当前为{ROLE_LABELS[currentRole]}</p>
                    </div>
                    <button type="button" onClick={onClose} disabled={saving} aria-label="关闭" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
                </header>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
                    <fieldset>
                        <legend className="mb-2 text-xs font-bold text-slate-500">新身份</legend>
                        <div className="grid gap-2 sm:grid-cols-3">
                            {ROLE_OPTIONS.map(option => {
                                const Icon = option.icon;
                                const selected = role === option.value;
                                return (
                                    <label key={option.value} className="role-switch-option" data-selected={selected || undefined}>
                                        <input type="radio" name="role" value={option.value} checked={selected} onChange={() => setRole(option.value)} className="sr-only" />
                                        <span className="flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-1.5 text-sm font-black"><Icon className="h-4 w-4" aria-hidden="true" />{option.label}</span>
                                            {option.value === currentRole && <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-500 dark:bg-slate-800">当前</span>}
                                        </span>
                                        <span className="mt-1 block text-[11px] leading-4 text-slate-500">{option.description}</span>
                                    </label>
                                );
                            })}
                        </div>
                    </fieldset>

                    {role === 'teacher' && (
                        <label className="block">
                            <span className="mb-1.5 block text-xs font-bold text-slate-500">所属用户组</span>
                            <select value={groupOwnerId} onChange={event => setGroupOwnerId(event.target.value)} className="mc-input w-full">
                                <option value="direct">超级管理员直属</option>
                                {adminGroups.map(group => <option key={group.id} value={String(group.id)}>{group.kind === 'custom' ? group.name : `${group.username} 的组`}</option>)}
                            </select>
                            <span className="mt-1 block text-[11px] text-slate-500">加入管理员的组后，该管理员可以看到并管理这个教师及其学生；独立用户组由超级管理员管理。</span>
                        </label>
                    )}

                    {role === 'student' && currentRole !== 'student' && (
                        <label className="block">
                            <span className="mb-1.5 block text-xs font-bold text-slate-500">加入班级</span>
                            <select value={classId} onChange={event => setClassId(event.target.value)} className="mc-input w-full" required>
                                <option value="">请选择教师班级</option>
                                {joinableClasses.map(item => <option key={item.id} value={item.id}>{item.name}{item.teacherUsername && item.teacherUsername !== item.name ? `（${item.teacherUsername}）` : ''}</option>)}
                            </select>
                        </label>
                    )}

                    {blockedByStudents && (
                        <p role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-5 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                            该教师班级还有 {studentCount} 名学生。请先在学生的「管理」里把他们调到其他班级，再切换身份。
                        </p>
                    )}
                    {!blockedByStudents && currentRole === 'teacher' && role !== 'teacher' && (
                        <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />切换后将解散该教师的空班级。</p>
                    )}
                    {currentRole === 'admin' && role !== 'admin' && ownedTeachers > 0 && (
                        <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />该管理员组内的 {ownedTeachers} 名教师及其学生将转为超级管理员直属。</p>
                    )}
                    {role !== currentRole && (
                        <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />原有的模块权限会保留，切换后可在「权限配置」中调整；对方下一次操作即按新身份生效。</p>
                    )}
                </div>

                <footer className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-4 dark:border-slate-800 dark:bg-slate-900/60">
                    <button type="button" onClick={onClose} disabled={saving} className="mc-button mc-button--ghost">取消</button>
                    <button type="submit" disabled={!canSubmit} className="mc-button mc-button--accent disabled:opacity-50">
                        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                        {unchanged ? '请选择新身份' : role === currentRole ? '移动到该组' : `切换为${ROLE_LABELS[role]}`}
                    </button>
                </footer>
            </form>
        </div>
    );
}
