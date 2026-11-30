import React, { useEffect, useId, useState } from 'react';
import { ChevronRight, Copy, Eye, EyeOff, FolderPlus, KeyRound, Loader2, Search, Trash2, UserPlus, Users, X } from 'lucide-react';
import { PRIMARY_BTN, GLASS_INPUT } from '../../../constants/config';
import { api } from '../../../utils/api';
import { confirmAction, notify } from '../../../utils/uiFeedback';
import { useModalAccessibility } from '../../../hooks/useModalAccessibility';
import { prefetchUsers, usePagedUsers, useUserDirectoryCache } from '../../../hooks/usePagedUsers';
import LoadErrorNotice from '../../feedback/LoadErrorNotice';
import LoginLocationModal from './LoginLocationModal';
import WindowTransition from '../../feedback/WindowTransition';
import UserAccountRow from './UserAccountRow';
import RoleSwitchDialog from './RoleSwitchDialog';
import UserGroupPicker from './UserGroupPicker';
import CreateGroupDialog from './CreateGroupDialog';

const SECONDARY_BUTTON = 'inline-flex min-h-9 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-40';

function TeacherGroup({ cache, teacher, appliedSearch, revision, rowProps, deletedAccountIds }) {
    const groupId = useId();
    const [manualExpansion, setManualExpansion] = useState(null);
    const count = Number(teacher.studentCount) || 0;
    const matched = appliedSearch ? Number(teacher.matchingStudentCount) || 0 : 0;
    const expanded = count > 0 && (manualExpansion ?? (matched > 0));
    const queryString = new URLSearchParams({ teacherId: String(teacher.id), search: matched ? appliedSearch : '' }).toString();
    const { users: members, loading, error, hasMore, loadMore, retry } = usePagedUsers(cache, queryString, { enabled: expanded, revision });
    const students = members.filter(account => !deletedAccountIds.has(account.id));
    const listRevision = revision ?? 0;

    // Warm each teacher's student list in the background shortly after the
    // directory renders, so expanding shows the rows at once.
    useEffect(() => {
        if (!count) return undefined;
        const timer = window.setTimeout(() => prefetchUsers(cache, queryString, { revision: listRevision }), 400);
        return () => window.clearTimeout(timer);
    }, [cache, count, queryString, listRevision]);
    const prefetchNow = () => { if (count) prefetchUsers(cache, queryString, { urgent: true, revision: listRevision }); };

    return (
        <>
            <UserAccountRow user={teacher} {...rowProps}>
                <div className="mt-1 text-xs">
                    {count ? (
                        <button type="button" aria-expanded={expanded} aria-controls={groupId} onClick={() => setManualExpansion(!expanded)}
                            onPointerEnter={prefetchNow} onFocus={prefetchNow}
                            aria-label={`${expanded ? '收起' : '展开'} ${teacher.username} 的学生，${count} 名学生`}
                            className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-lg bg-indigo-50 px-2 font-bold text-indigo-700 transition-colors hover:bg-indigo-100 dark:text-indigo-300">
                            <ChevronRight aria-hidden="true" className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                            {matched ? `匹配 ${matched} / ${count} 名学生` : `${count} 名学生`}
                        </button>
                    ) : <span className="text-slate-500">0 名学生</span>}
                </div>
            </UserAccountRow>
            <div id={groupId} hidden={!expanded} className="user-student-list border-t border-slate-100 dark:border-slate-800">
                {expanded && <>
                    {students.length > 0 && <ul aria-label={`${teacher.username} 的学生`} className="divide-y divide-slate-200/60 dark:divide-slate-700/60">
                        {students.map(student => <li key={student.id}><UserAccountRow user={student} nested {...rowProps} /></li>)}
                    </ul>}
                    {loading && !students.length && <p role="status" className="px-5 py-3 text-xs text-slate-500">正在读取学生账号…</p>}
                    {error && <div className="p-3"><LoadErrorNotice compact message={error} onRetry={retry} /></div>}
                    {!students.length && !loading && !error && <p className="px-5 py-3 text-xs text-slate-500">没有学生账号</p>}
                    {hasMore && !loading && !error && <div className="px-4 py-3"><button type="button" onClick={loadMore} className={SECONDARY_BUTTON}>加载更多学生</button></div>}
                </>}
            </div>
        </>
    );
}

const UserManager = ({
    users = [], currentUser, classes = [], onAdd, onDeleteAccount, deletingAccountId, deletedAccountIds = new Set(), onRefresh, onToggleStatus, onClassChange, onPermission,
    loading = false, loadError = '', onRetry, page = 1, total = 0, totalPages = 1, appliedSearch = '', listRevision,
    searchTerm = '', onSearchChange, onPageChange, group = 'all', onGroupChange, onRoleSwitched, onBatchDelete
}) => {
    const cache = useUserDirectoryCache(currentUser);
    const [locationUser, setLocationUser] = useState(null);
    const [roleSwitchUser, setRoleSwitchUser] = useState(null);
    const [groups, setGroups] = useState([]);
    const [creatingGroup, setCreatingGroup] = useState(false);
    // Batch delete: pick accounts with the checkboxes on each row, then confirm.
    const [selecting, setSelecting] = useState(false);
    const [selectedIds, setSelectedIds] = useState(() => new Set());
    const [bulkDeleting, setBulkDeleting] = useState(false);
    const isSuperAdmin = currentUser?.role === 'super_admin';
    const showsGroups = isSuperAdmin || currentUser?.role === 'admin';

    // Group counts follow the list: reload whenever the directory refreshes.
    // A failed refresh keeps the last counts.
    useEffect(() => {
        if (!showsGroups) return undefined;
        const controller = new AbortController();
        api.get('/users/groups', { signal: controller.signal, retry: 0, fallback: '读取用户组失败' })
            .then(data => setGroups(data.groups || []))
            .catch(() => {});
        return () => controller.abort();
    }, [showsGroups, listRevision]);
    const selectedCustomGroup = isSuperAdmin ? groups.find(item => item.kind === 'custom' && String(item.id) === String(group)) : null;
    const deleteCustomGroup = async () => {
        if (!selectedCustomGroup) return;
        if (!await confirmAction({
            title: '删除用户组',
            message: `确定删除用户组「${selectedCustomGroup.name}」吗？只有空的用户组可以删除。`,
            confirmText: '删除'
        })) return;
        try {
            await api.delete(`/users/groups/${selectedCustomGroup.id}`, { fallback: '删除用户组失败', retry: 0 });
            notify('用户组已删除', 'success');
            setGroups(items => items.filter(item => item.id !== selectedCustomGroup.id));
            onGroupChange?.('all');
        } catch (error) { notify(error.message || '删除用户组失败', 'error'); }
    };
    const stopSelecting = () => { setSelecting(false); setSelectedIds(new Set()); };
    const toggleSelected = id => setSelectedIds(current => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
    });
    const confirmBulkDelete = async () => {
        const ids = [...selectedIds];
        if (!ids.length || bulkDeleting) return;
        if (ids.length > 200) { notify('每批最多删除 200 个账号', 'warning'); return; }
        if (!await confirmAction({
            title: '批量删除账号',
            message: `即将永久删除已勾选的 ${ids.length} 个账号及其关联数据，此操作无法恢复。`,
            confirmText: '确认删除'
        })) return;
        setBulkDeleting(true);
        try {
            await onBatchDelete(ids);
            stopSelecting();
        } catch (error) {
            notify(error.message || '批量删除失败', 'error');
        } finally {
            setBulkDeleting(false);
        }
    };
    const [resetCredential, setResetCredential] = useState(null);
    const [showResetPassword, setShowResetPassword] = useState(false);
    const resetCredentialDialogRef = useModalAccessibility(
        Boolean(resetCredential),
        () => setResetCredential(null)
    );

    const handleResetPassword = async (user) => {
        if (!await confirmAction({
            title: '重置登录密码',
            message: `将用户「${user.username}」的密码重置为 123456，并按会话策略撤销旧登录。用户登录后必须先修改密码才能继续使用。`,
            confirmText: '重置'
        })) return;
        try {
            const data = await api.patch(`/users/${user.id}/reset-password`, {}, { fallback: '密码重置失败' });
            if (!data.resetPassword) throw new Error('服务器未返回重置密码');
            setResetCredential({ username: user.username, password: data.resetPassword });
            setShowResetPassword(false);
            await onRefresh?.();
        } catch (e) { notify(e.message || '网络错误', 'error'); }
    };

    const rowProps = {
        currentUser, classes, onLocation: setLocationUser, onReset: handleResetPassword,
        onCorrectEmail: ['super_admin', 'admin'].includes(currentUser?.role) ? async user => {
            if (!await confirmAction({ title: '解绑错误邮箱',
                message: `请先核实「${user.username}」的身份。确认后将解绑 ${user.email}，撤销该账号的旧登录和验证码。用户可重新登录后验证新邮箱。`,
                confirmText: '确认解绑' })) return;
            try {
                await api.post(`/users/${user.id}/email-correction`, { expectedEmail: user.email }, { retry: 0 });
                notify('邮箱已解绑，纠错记录已保存', 'success');
                await onRefresh?.();
            } catch (error) { notify(error.message || '邮箱解绑失败', 'error'); }
        } : undefined,
        onPermission, onToggleStatus, onClassChange, onDeleteAccount, deletingAccountId,
        onSwitchRole: isSuperAdmin ? setRoleSwitchUser : undefined,
        selectMode: selecting, selectedIds, onToggleSelect: toggleSelected,
        // In the all-groups view, label each teacher with its administrator group.
        showGroup: isSuperAdmin && group === 'all'
    };
    const visibleUsers = users.filter(account => !deletedAccountIds.has(account.id));

    return (
        <div className="user-directory animate-in fade-in duration-500">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <div className="flex items-center gap-2.5">
                    <Users aria-hidden="true" className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />
                    <h2 className="text-2xl font-black text-slate-900">用户管理</h2>
                </div>
            </div>

            <div className="user-directory-toolbar mb-3 flex flex-wrap items-center gap-2">
                <label className="relative w-full sm:w-72">
                    <span className="sr-only">搜索用户名、邮箱或 IP</span>
                    <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input type="search" placeholder="搜索用户名、邮箱或 IP" className={`h-10 w-full rounded-xl pl-9 pr-3 text-sm ${GLASS_INPUT}`} value={searchTerm} onChange={e => onSearchChange(e.target.value)} />
                </label>
                {showsGroups && <UserGroupPicker groups={groups} selected={group} onSelect={onGroupChange} isSuperAdmin={isSuperAdmin} />}
                {isSuperAdmin && (
                    <button type="button" onClick={() => setCreatingGroup(true)} className={SECONDARY_BUTTON}>
                        <FolderPlus className="h-4 w-4" aria-hidden="true" />新建用户组
                    </button>
                )}
                {selectedCustomGroup && (
                    <button type="button" onClick={deleteCustomGroup} className={SECONDARY_BUTTON} title="只能删除没有教师的用户组">
                        <Trash2 className="h-4 w-4" aria-hidden="true" />删除此组
                    </button>
                )}
                <p role="status" className="ml-auto text-xs font-semibold text-slate-500">{loading ? '正在读取账号…' : `${appliedSearch ? '匹配' : '共'} ${total} 个账号`}</p>
                <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={onAdd} disabled={bulkDeleting}
                        className={`inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-3.5 text-sm font-bold disabled:opacity-50 ${PRIMARY_BTN}`}><UserPlus className="h-4 w-4" />新增账号</button>
                    {!selecting ? (
                        <button type="button" onClick={() => setSelecting(true)}
                            className="bulk-delete-button inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-red-600 transition-colors hover:border-red-200 hover:bg-red-50 dark:text-red-300">
                            <Trash2 className="h-4 w-4" />批量删除
                        </button>
                    ) : selectedIds.size > 0 ? (
                        <>
                            <button type="button" onClick={confirmBulkDelete} disabled={bulkDeleting}
                                className="bulk-delete-button inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-red-600 px-3.5 text-sm font-bold text-white shadow-lg shadow-red-500/30 transition-colors hover:bg-red-700 disabled:opacity-60">
                                {bulkDeleting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                                {bulkDeleting ? '正在删除…' : `确认删除 (${selectedIds.size})`}
                            </button>
                            <button type="button" onClick={stopSelecting} disabled={bulkDeleting}
                                className="inline-flex min-h-10 items-center justify-center whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-50">取消</button>
                        </>
                    ) : (
                        <button type="button" onClick={stopSelecting}
                            className="bulk-delete-button inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-red-200 bg-red-50 px-3.5 text-sm font-bold text-red-600 transition-colors hover:bg-red-100 dark:text-red-300">
                            <X className="h-4 w-4" aria-hidden="true" />取消批量删除
                        </button>
                    )}
                </div>
            </div>
            {selecting && (
                <p role="status" className="bulk-delete-hint mb-3 flex items-center gap-2 rounded-xl border border-red-100 bg-red-50/70 px-3 py-2 text-xs font-semibold text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
                    <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {selectedIds.size ? `已勾选 ${selectedIds.size} 个账号，点击右上角「确认删除」永久删除。` : '批量删除模式：勾选账号右上角的方框，再点击「确认删除」。你自己的账号不可选。'}
                </p>
            )}
            {loadError && <div className="mb-3"><LoadErrorNotice message={loadError} onRetry={onRetry} /></div>}

            <div className="user-directory-list rounded-2xl border border-slate-200 bg-white dark:border-slate-700">
                <div aria-hidden="true" className="user-account-grid user-account-head rounded-t-2xl border-b border-slate-200 bg-slate-50 px-4 py-3 text-xs font-bold text-slate-500">
                    <span>账号与班级</span><span>登录状态与位置</span><span>登录设备</span><span>登录与注册时间</span><span className="text-right">账号操作</span>
                </div>
                <ul aria-label="用户账号" aria-busy={loading} className="divide-y divide-slate-200/70 dark:divide-slate-800">
                    {visibleUsers.map(user => <li key={user.id}>
                        {user.role === 'teacher'
                            ? <TeacherGroup key={appliedSearch} cache={cache} teacher={user} appliedSearch={appliedSearch} revision={listRevision} rowProps={rowProps} deletedAccountIds={deletedAccountIds} />
                            : <UserAccountRow user={user} {...rowProps} />}
                    </li>)}
                </ul>
                {!visibleUsers.length && !loadError && !loading && <div className="flex flex-col items-center gap-3 px-4 py-10 text-sm font-semibold text-slate-500">
                    {appliedSearch ? '没有找到匹配的账号' : '暂无账号'}
                    {appliedSearch && <button type="button" onClick={() => onSearchChange('')} className={SECONDARY_BUTTON}>清除搜索</button>}
                </div>}
                {totalPages > 1 && (
                    <nav aria-label="账号分页" className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 px-3 py-3 text-xs font-semibold text-slate-600 sm:px-4">
                        <button type="button" disabled={page <= 1} onClick={() => onPageChange(page - 1)} className={SECONDARY_BUTTON}>上一页</button>
                        <span>第 {page} / {totalPages} 页</span>
                        <button type="button" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)} className={SECONDARY_BUTTON}>下一页</button>
                    </nav>
                )}
            </div>

            <WindowTransition>{creatingGroup && (
                <CreateGroupDialog onClose={() => setCreatingGroup(false)}
                    onCreated={created => {
                        setGroups(items => [...items, created]);
                        onGroupChange?.(String(created.id));
                    }} />
            )}</WindowTransition>
            <WindowTransition>{locationUser && (
                <LoginLocationModal user={locationUser} onClose={() => setLocationUser(null)} />
            )}</WindowTransition>
            <WindowTransition>{roleSwitchUser && (
                <RoleSwitchDialog user={roleSwitchUser} classes={classes} groups={groups}
                    onClose={() => setRoleSwitchUser(null)} onSwitched={() => onRoleSwitched?.()} />
            )}</WindowTransition>
            <WindowTransition>{resetCredential && (
                <div className="mc-window-backdrop fixed inset-0 z-[300] flex items-center justify-center bg-slate-950/50 p-5 backdrop-blur-sm" onMouseDown={event => { if (event.target === event.currentTarget) setResetCredential(null); }}>
                    <section ref={resetCredentialDialogRef} role="dialog" aria-modal="true" aria-labelledby="reset-credential-title" tabIndex={-1} className="relative w-full max-w-md rounded-[1.75rem] border border-amber-100 bg-white p-6 shadow-2xl outline-none dark:border-slate-700 dark:bg-slate-900">
                        <button type="button" onClick={() => setResetCredential(null)} aria-label="关闭" className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
                        <div className="grid h-12 w-12 place-items-center rounded-2xl bg-amber-100 text-amber-700"><KeyRound className="h-6 w-6" /></div>
                        <h3 id="reset-credential-title" className="mt-4 text-lg font-black text-slate-900 dark:text-white">密码已重置</h3>
                        <p className="mt-1 text-xs leading-5 text-slate-500"><strong>{resetCredential.username}</strong> 的登录密码已重置；用户登录后必须先修改密码。</p>
                        <div className="mt-5 flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-2">
                            <code data-window-private className="min-w-0 flex-1 truncate px-2 text-sm font-black tracking-wide text-amber-900">{showResetPassword ? resetCredential.password : '••••••'}</code>
                            <button type="button" onClick={() => setShowResetPassword(value => !value)} aria-label={showResetPassword ? '隐藏重置密码' : '显示重置密码'} className="grid h-9 w-9 place-items-center rounded-xl text-amber-700 transition hover:bg-white">{showResetPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
                            <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(resetCredential.password); notify('重置密码已复制', 'success'); } catch { notify('复制失败，请手动记录', 'error'); } }} aria-label="复制重置密码" className="grid h-9 w-9 place-items-center rounded-xl bg-amber-500 text-white shadow transition hover:bg-amber-600"><Copy className="h-4 w-4" /></button>
                        </div>
                        <button type="button" onClick={() => setResetCredential(null)} className="mt-5 h-11 w-full rounded-xl bg-slate-900 text-sm font-black text-white transition hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500">完成</button>
                    </section>
                </div>
            )}</WindowTransition>
        </div>
    );
};

export default UserManager;
