import React, { useState } from 'react';
import { FolderInput, Info, Loader2, X } from 'lucide-react';
import { useModalAccessibility } from '../../../hooks/useModalAccessibility';
import AccountReviewList from './AccountReviewList';
import { actionTargets } from './userBatch';

const groupLabel = group => group.id === 'direct' ? '超级管理员直属' : group.kind === 'custom' ? group.name : `${group.username} 的组`;

/**
 * Move the selected teachers, with their classes and students, to one group.
 * Accounts that aren't teachers, and teachers already in that group, are skipped.
 */
export default function GroupMoveDialog({ users, groups = [], onSubmit, onClose, busy, progress, error }) {
    const ref = useModalAccessibility(true, () => { if (!busy) onClose(); });
    const [destination, setDestination] = useState('');
    const options = [{ id: 'direct' }, ...groups.filter(group => group.id !== 'direct')];
    const chosen = options.find(group => String(group.id) === destination);
    const teachers = actionTargets(users, 'group');
    const targets = chosen ? actionTargets(users, 'group', destination, groups) : teachers;
    const notTeachers = users.length - teachers.length;
    const alreadyThere = chosen ? teachers.length - targets.length : 0;
    const studentCount = targets.reduce((total, user) => total + (Number(user.studentCount) || 0), 0);

    const submit = event => {
        event.preventDefault();
        if (!chosen || !targets.length || busy) return;
        const groupOwnerId = destination === 'direct' ? null : destination.startsWith('g') ? destination : Number(destination);
        onSubmit({ groupKey: destination, request: { role: 'teacher', groupOwnerId } });
    };

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--overlay">
            <form role="dialog" aria-modal="true" aria-labelledby="group-move-title" onSubmit={submit}
                className="mc-modal mc-modal--compact" ref={ref} tabIndex={-1}>
                <div className="mc-modal__header flex items-center justify-between gap-2">
                    <h3 id="group-move-title" className="flex items-center gap-2 font-bold"><FolderInput size={19} aria-hidden="true" />批量转移用户组</h3>
                    <button type="button" aria-label="关闭" className="mc-icon-button" onClick={onClose} disabled={busy}><X size={18} /></button>
                </div>
                <div className="mc-modal__body space-y-3 text-sm">
                    <label className="block">
                        <span className="mb-1.5 block text-xs font-bold text-slate-500 dark:text-slate-400">转移到</span>
                        <select value={destination} onChange={event => setDestination(event.target.value)} aria-label="目标用户组"
                            className="mc-input w-full" disabled={busy || !teachers.length} required>
                            <option value="">请选择用户组</option>
                            {options.map(group => <option key={group.id} value={String(group.id)}>{groupLabel(group)}</option>)}
                        </select>
                    </label>
                    <p className="font-bold" role="status">
                        {!teachers.length ? '所选账号中没有教师，只有教师可以转移用户组'
                            : `将转移 ${targets.length} 名教师${studentCount ? `及其 ${studentCount} 名学生` : ''}`}
                        {alreadyThere > 0 && `，跳过 ${alreadyThere} 名已在该组的教师`}
                        {notTeachers > 0 && `，跳过 ${notTeachers} 个非教师账号`}
                    </p>
                    {targets.length > 0 && <AccountReviewList targets={targets} disabled={busy} />}
                    <p className="role-switch-note"><Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                        学生跟随教师的班级一起转移。转入管理员的组后，该管理员即可管理这些教师和学生；模块权限保持不变。
                    </p>
                    {busy && <p role="status">{progress}</p>}
                    {error && <p role="alert" className="mc-alert mc-alert--error">{error}</p>}
                </div>
                <div className="mc-modal__footer">
                    <button type="button" className="mc-button mc-button--secondary" onClick={onClose} disabled={busy}>取消</button>
                    <button type="submit" className="mc-button mc-button--primary" disabled={busy || !chosen || !targets.length}>
                        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                        {busy ? '转移中…' : `确认转移${chosen && targets.length ? ` (${targets.length})` : ''}`}
                    </button>
                </div>
            </form>
        </div>
    );
}
