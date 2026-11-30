import React, { useId, useState } from 'react';
import { FolderPlus, Info, Loader2, X } from 'lucide-react';
import { api } from '../../../utils/api';
import { notify } from '../../../utils/uiFeedback';
import { useModalAccessibility } from '../../../hooks/useModalAccessibility';

/**
 * Super administrator dialog that creates a standalone user group. The group
 * needs no administrator account; teachers can be placed in it afterwards.
 */
export default function CreateGroupDialog({ onClose, onCreated }) {
    const titleId = useId();
    const [name, setName] = useState('');
    const [saving, setSaving] = useState(false);
    const dialogRef = useModalAccessibility(true, () => { if (!saving) onClose(); });
    const trimmed = name.trim();

    const submit = async event => {
        event.preventDefault();
        if (!trimmed || saving) return;
        setSaving(true);
        try {
            const data = await api.post('/users/groups', { name: trimmed }, { fallback: '创建用户组失败', retry: 0 });
            notify(`已创建用户组「${trimmed}」`, 'success');
            onCreated?.(data.group);
            onClose();
        } catch (error) {
            notify(error.message || '创建用户组失败', 'error');
            setSaving(false);
        }
    };

    return (
        <div className="mc-window-backdrop fixed inset-0 z-[300] flex items-center justify-center bg-slate-950/50 p-5 backdrop-blur-sm"
            onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
            <form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onSubmit={submit}
                className="relative flex w-full max-w-md flex-col overflow-hidden rounded-[1.75rem] border border-slate-200 bg-white shadow-2xl outline-none dark:border-slate-700 dark:bg-slate-900">
                <header className="flex items-start gap-3 border-b border-slate-100 px-6 pb-4 pt-6 dark:border-slate-800">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300"><FolderPlus className="h-5 w-5" /></span>
                    <div className="min-w-0 flex-1">
                        <h3 id={titleId} className="text-lg font-black text-slate-900 dark:text-white">新建用户组</h3>
                        <p className="mt-0.5 text-xs text-slate-500">不需要管理员账号，创建后即可把教师加入这个组。</p>
                    </div>
                    <button type="button" onClick={onClose} disabled={saving} aria-label="关闭"
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
                </header>
                <div className="space-y-3 px-6 py-5">
                    <label className="block">
                        <span className="mb-1.5 block text-xs font-bold text-slate-500">用户组名称</span>
                        <input autoFocus value={name} onChange={event => setName(event.target.value)} maxLength={30}
                            placeholder="例如：2026 春季培训班" className="mc-input w-full" />
                    </label>
                    <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />独立用户组由超级管理员直接管理；之后也可以在「新增账号」或「切换身份」里选择它。</p>
                </div>
                <footer className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-6 py-4 dark:border-slate-800 dark:bg-slate-900/60">
                    <button type="button" onClick={onClose} disabled={saving} className="mc-button mc-button--ghost">取消</button>
                    <button type="submit" disabled={!trimmed || saving} className="mc-button mc-button--accent disabled:opacity-50">
                        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}创建
                    </button>
                </footer>
            </form>
        </div>
    );
}
