import React, { useId, useRef, useState } from 'react';
import { FolderPen, FolderPlus, Info, Loader2, X } from 'lucide-react';
import { api } from '../../../utils/api';
import { notify } from '../../../utils/uiFeedback';
import { useModalAccessibility } from '../../../hooks/useModalAccessibility';
import { adminGroupDefault, groupLabel } from './groupLabel';

/**
 * Super administrator dialog that creates a standalone user group, or renames
 * one when `group` is given. The group needs no administrator account;
 * teachers can be placed in it afterwards and stay in it when it is renamed.
 */
export default function CreateGroupDialog({ group, onClose, onCreated, onRenamed }) {
    const titleId = useId();
    const renaming = Boolean(group);
    // An administrator's group may go back to its default name, so its name can be left empty.
    const adminGroup = renaming && group.kind !== 'custom';
    const [name, setName] = useState(group?.name || '');
    const [saving, setSaving] = useState(false);
    const nameRef = useRef(null);
    const dialogRef = useModalAccessibility(true, () => { if (!saving) onClose(); }, { initialFocusRef: nameRef });
    const trimmed = name.trim();
    const unchanged = renaming && trimmed === (group.name || '');
    const missing = !trimmed && !adminGroup;
    const fallback = renaming ? '重命名用户组失败' : '创建用户组失败';

    const submit = async event => {
        event.preventDefault();
        if (missing || unchanged || saving) return;
        setSaving(true);
        try {
            if (renaming) {
                const data = await api.patch(`/users/groups/${group.id}`, { name: trimmed }, { fallback, retry: 0 });
                notify(`已将用户组「${groupLabel(group)}」改名为「${trimmed || adminGroupDefault(group.username)}」`, 'success');
                onRenamed?.(data.group);
            } else {
                const data = await api.post('/users/groups', { name: trimmed }, { fallback, retry: 0 });
                notify(`已创建用户组「${trimmed}」`, 'success');
                onCreated?.(data.group);
            }
            onClose();
        } catch (error) {
            notify(error.message || fallback, 'error');
            setSaving(false);
        }
    };

    const Icon = renaming ? FolderPen : FolderPlus;
    return (
        <div className="mc-window-backdrop fixed inset-0 z-[300] flex items-center justify-center bg-slate-950/50 p-5 backdrop-blur-sm"
            onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
            <form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onSubmit={submit}
                className="relative flex w-full max-w-md flex-col overflow-hidden rounded-[1.75rem] border border-slate-200 bg-white shadow-2xl outline-none dark:border-slate-700 dark:bg-slate-900">
                <header className="flex items-start gap-3 border-b border-slate-100 px-6 pb-4 pt-6 dark:border-slate-800">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300"><Icon className="h-5 w-5" /></span>
                    <div className="min-w-0 flex-1">
                        <h3 id={titleId} className="text-lg font-black text-slate-900 dark:text-white">{renaming ? '重命名用户组' : '新建用户组'}</h3>
                        <p className="mt-0.5 text-xs text-slate-500 [overflow-wrap:anywhere]">
                            {renaming ? <>当前名称：<strong className="text-slate-700 dark:text-slate-200">{groupLabel(group)}</strong></>
                                : '不需要管理员账号，创建后即可把教师加入这个组。'}
                        </p>
                    </div>
                    <button type="button" onClick={onClose} disabled={saving} aria-label="关闭"
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
                </header>
                <div className="space-y-3 px-6 py-5">
                    <label className="block">
                        <span className="mb-1.5 block text-xs font-bold text-slate-500">{renaming ? '新名称' : '用户组名称'}</span>
                        <input ref={nameRef} value={name} onChange={event => setName(event.target.value)} maxLength={30}
                            onFocus={renaming ? event => event.target.select() : undefined}
                            placeholder={adminGroup ? adminGroupDefault(group.username) : '例如：2026 春季培训班'} className="mc-input w-full" />
                    </label>
                    <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {adminGroup ? `这是管理员 ${group.username} 的组，改名不会修改管理员的用户名。留空保存则恢复为「${adminGroupDefault(group.username)}」。`
                            : renaming ? '改名后组内的教师和学生保持不变，各处显示的组名会同步更新。'
                            : '独立用户组由超级管理员直接管理；之后也可以在「新增账号」或「切换身份」里选择它。'}
                    </p>
                </div>
                <footer className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-4 dark:border-slate-800 dark:bg-slate-900/60">
                    <button type="button" onClick={onClose} disabled={saving} className="mc-button mc-button--ghost">取消</button>
                    <button type="submit" disabled={missing || unchanged || saving} className="mc-button mc-button--accent disabled:opacity-50">
                        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{renaming ? '保存' : '创建'}
                    </button>
                </footer>
            </form>
        </div>
    );
}
