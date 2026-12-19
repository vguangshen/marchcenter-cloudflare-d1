import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Copy, ListChecks, Eye, EyeOff, FolderPlus, KeyRound, Search, SlidersHorizontal, Trash2, UserPlus, Users, X } from 'lucide-react';
import SettingsPageHeader from './SettingsPageHeader';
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
import PasswordPolicySwitch from './PasswordPolicySwitch';
import BulkUserManager, { BulkSelectControls } from './BulkUserManager';
import UserDirectoryFilters from './UserDirectoryFilters';
import { useBulkSelection } from './useBulkSelection';
import { useLayoutMotion } from '../../../hooks/useLayoutMotion';

const EMPTY_IDS = new Set();
const EMPTY_FILTERS = {};
// Blocks that slide to their new place when batch mode, filters, a class or a row's actions open or close.
const MOTION_TARGETS = [
    '.user-directory-toolbar > *', '.bulk-tray', '.bulk-tray > *', '.user-directory-list', '.user-account-head',
    '.user-directory-list li', '.user-account-identity > *', '.user-student-list__head', '.user-directory-list > nav'
].join(', ');
const CARET_SPACER =<span aria-hidden="true" className="user-class-caret user-class-caret--empty" />;

const SECONDARY_BUTTON = 'inline-flex min-h-9 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-40';

function TeacherGroup({ cache, teacher, appliedSearch, revision, rowProps, deletedAccountIds, onSelectClass, registerStudents, selectedStudents, pending }) {
    const groupId = useId();
    const [manualExpansion, setManualExpansion] = useState(null);
    const count = Number(teacher.studentCount) || 0;
    const matched = appliedSearch ? Number(teacher.matchingStudentCount) || 0 : 0;
    const classSelected = !matched && count > 0 && selectedStudents === count;
    const expanded = count > 0 && (manualExpansion ?? (matched > 0));
    const queryString = new URLSearchParams({ teacherId: String(teacher.id), search: matched ? appliedSearch : '' }).toString();
    const { users: members, loading, error, hasMore, loadMore, retry } = usePagedUsers(cache, queryString, { enabled: expanded, revision });
    const students = members.filter(account => !deletedAccountIds.has(account.id));
    const listRevision = revision ?? 0;
    useEffect(() => {
        if (expanded && registerStudents) return registerStudents(teacher.id, members);
    }, [expanded, registerStudents, teacher.id, members]);

    // Warm each teacher's student list in the background shortly after the
    // directory renders, so expanding shows the rows at once.
    useEffect(() => {
        if (!count) return undefined;
        const timer = window.setTimeout(() => prefetchUsers(cache, queryString, { revision: listRevision }), 400);
        return () => window.clearTimeout(timer);
    }, [cache, count, queryString, listRevision]);
    const prefetchNow = () => { if (count) prefetchUsers(cache, queryString, { urgent: true, revision: listRevision }); };
    const toggle = () => setManualExpansion(!expanded);
    const online = Number(teacher.onlineStudentCount) || 0;
    const disabled = Number(teacher.disabledStudentCount) || 0;
    const countLabel = matched ? `匹配 ${matched} / ${count} 名学生` : `${count} 名学生`;

    const caret = count ? (
        <button type="button" aria-expanded={expanded} aria-controls={groupId} onClick={toggle}
            onPointerEnter={prefetchNow} onFocus={prefetchNow}
            aria-label={`${expanded ? '收起' : '展开'} ${teacher.username} 的学生，${countLabel}`}
            className="user-class-caret">
            <ChevronRight aria-hidden="true" size={16} strokeWidth={2.5} />
        </button>
    ) : CARET_SPACER;

    return (
        <>
            <UserAccountRow user={teacher} {...rowProps} leading={caret}
                onRowClick={count ? () => { prefetchNow(); toggle(); } : undefined}
                selectMode={rowProps.selectMode && (teacher.selfMatched !== 0 || rowProps.selectedIds.has(teacher.id))}>
                <p className="user-class-summary">
                    {count ? <>
                        <span className="user-class-summary__count"><Users size={13} aria-hidden="true" />{countLabel}</span>
                        {!matched && online > 0 && <span><i aria-hidden="true" className="user-class-dot bg-emerald-600 dark:bg-emerald-400" />{online} 在线</span>}
                        {!matched && disabled > 0 && <span><i aria-hidden="true" className="user-class-dot bg-red-600 dark:bg-red-400" />{disabled} 已禁用</span>}
                        {selectedStudents > 0 && <span className="user-class-summary__selected">已选 {selectedStudents}</span>}
                    </> : <span>暂无学生</span>}
                </p>
            </UserAccountRow>
            <div id={groupId} hidden={!expanded} className="user-student-list border-t border-slate-100 dark:border-slate-800">
                {expanded && <>
                    <div className="user-student-list__head">
                        <span>{countLabel}{!matched && online > 0 && ` · ${online} 在线`}</span>
                        <button type="button" className="user-class-bulk" aria-label={`${classSelected ? '取消选择' : '批量管理'} ${teacher.username} 的学生`}
                            disabled={pending} onClick={() => onSelectClass(teacher)}>
                            <ListChecks size={14} aria-hidden="true" />{matched ? '选匹配学生' : classSelected ? '取消全班' : '选全班'}
                        </button>
                    </div>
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
    users = [], currentUser, classes = [], onAdd, onDeleteAccount, deletingAccountId, deletedAccountIds = EMPTY_IDS, onRefresh, onToggleStatus, onClassChange, onPermission,
    loading = false, loadError = '', onRetry, page = 1, total = 0, totalPages = 1, appliedSearch = '', listRevision,
    selectableTotal = 0, filters = EMPTY_FILTERS, onFiltersChange,
    searchTerm = '', onSearchChange, onPageChange, group = 'all', onGroupChange, onRoleSwitched, onBatchDelete, allLinks, agentPlatforms, isDarkMode
}) => {
    const cache = useUserDirectoryCache(currentUser);
    const directoryRef = useRef(null);
    useLayoutMotion(directoryRef, MOTION_TARGETS);
    const [locationUser, setLocationUser] = useState(null);
    const [roleSwitchUser, setRoleSwitchUser] = useState(null);
    const [groups, setGroups] = useState([]);
    // Bumped after a rename so a group list requested before it can't overwrite the new name.
    const [groupsVersion, setGroupsVersion] = useState(0);
    const [creatingGroup, setCreatingGroup] = useState(false);
    const [renamingGroup, setRenamingGroup] = useState(null);
    const trayId = useId();
    const [filtersOpen, setFiltersOpen] = useState(false);
    const filterCount = Object.values(filters).filter(Boolean).length;
    const pending = loading || Boolean(loadError) || searchTerm.trim() !== appliedSearch;
    const batch = useBulkSelection({ users, currentUser, deletedAccountIds, filters, group, appliedSearch, selectableTotal });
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
    }, [showsGroups, listRevision, groupsVersion]);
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
    const [resetCredential, setResetCredential] = useState(null);
    const [showResetPassword, setShowResetPassword] = useState(false);
    const [passwordPolicy, setPasswordPolicy] = useState(null);
    const resetChangeNotice = passwordPolicy?.lockEnabled
        ? `用户需在 ${passwordPolicy.graceDays} 天内修改密码，逾期后必须先修改才能继续使用。`
        : '用户登录后会收到修改密码的提醒。';
    const resetCredentialDialogRef = useModalAccessibility(
        Boolean(resetCredential),
        () => setResetCredential(null)
    );

    const handleResetPassword = async (user) => {
        if (!await confirmAction({
            title: '重置登录密码',
            message: `将用户「${user.username}」的密码重置为 123456，并按会话策略撤销旧登录。${resetChangeNotice}`,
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

    // Single-account edits can move a checked user outside the current filter.
    // Remove that account only on success, keeping the rest of the batch intact.
    const afterSingleChange = user => batch.selectRows([user], false);
    const rowProps = {
        selectMode: batch.enabled, selectedIds: batch.selection,
        onToggleSelect: user => batch.selectRows([user], !batch.selection.has(user.id)),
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
        onPermission, onDeleteAccount, deletingAccountId,
        onToggleStatus: async user => {
            if (await onToggleStatus(user)) afterSingleChange(user);
        },
        onClassChange: async (user, classId) => {
            if (await onClassChange(user, classId)) afterSingleChange(user);
        },
        onSwitchRole: isSuperAdmin ? setRoleSwitchUser : undefined,
        // In the all-groups view, label each teacher with its administrator group.
        showGroup: isSuperAdmin && group === 'all'
    };
    const visibleUsers = users.filter(account => !deletedAccountIds.has(account.id));
    // When any teacher row shows an expand caret, every top-level row keeps that column so avatars line up.
    const caretColumn = visibleUsers.some(user => user.role === 'teacher' && user.studentCount != null);

    return (
        <div ref={directoryRef} className="user-directory animate-in fade-in duration-500" inert={Boolean(batch.action)}>
            <SettingsPageHeader icon={Users} title="用户管理"
                description={<span role="status">{loading ? '正在读取账号…' : `${appliedSearch || filterCount ? '匹配' : '共'} ${total} 个账号`}</span>}
                actions={<div className="flex flex-wrap items-center gap-2" inert={Boolean(batch.reading)}>
                    <PasswordPolicySwitch editable={isSuperAdmin} onLoaded={setPasswordPolicy} />
                    {isSuperAdmin && (
                        <button type="button" onClick={() => setCreatingGroup(true)} className="user-toolbar-btn border border-slate-200 bg-white text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-600">
                            <FolderPlus className="h-4 w-4" aria-hidden="true" />新建用户组
                        </button>
                    )}
                    {selectedCustomGroup && (
                        <button type="button" onClick={deleteCustomGroup} className="user-toolbar-btn border border-slate-200 bg-white text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-600" title="只能删除没有教师的用户组">
                            <Trash2 className="h-4 w-4" aria-hidden="true" />删除此组
                        </button>
                    )}
                    <button type="button" onClick={onAdd}
                        className={`user-toolbar-btn disabled:opacity-50 ${PRIMARY_BTN}`}><UserPlus className="h-4 w-4" />新增账号</button>
                </div>} />

            <div className="user-directory-toolbar mb-3 flex flex-wrap items-center gap-2" inert={Boolean(batch.reading)}>
                <label className="user-directory-search relative">
                    <span className="sr-only">搜索用户名、邮箱或 IP</span>
                    <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input type="search" placeholder="搜索用户名、邮箱或 IP" className={`h-10 w-full rounded-xl pl-9 pr-3 text-sm ${GLASS_INPUT}`} value={searchTerm} onChange={e => onSearchChange(e.target.value)} />
                </label>
                {showsGroups && <UserGroupPicker groups={groups} selected={group} onSelect={onGroupChange} isSuperAdmin={isSuperAdmin}
                    onRename={isSuperAdmin ? setRenamingGroup : undefined} />}
                {onFiltersChange && <button type="button" className="user-toolbar-btn user-filter-trigger" aria-expanded={filtersOpen}
                    data-active={filterCount > 0 || undefined} onClick={() => setFiltersOpen(value => !value)}>
                    <SlidersHorizontal size={16} aria-hidden="true" />筛选{filterCount > 0 && <span>{filterCount}</span>}
                </button>}
                <button type="button" onClick={batch.toggle} aria-expanded={batch.enabled} aria-controls={batch.enabled ? trayId : undefined}
                    className="user-toolbar-btn user-bulk-trigger">
                    {batch.enabled ? <><X size={16} aria-hidden="true" />退出批量</> : <><ListChecks size={16} aria-hidden="true" />批量操作</>}
                </button>
                {filtersOpen && <UserDirectoryFilters currentUser={currentUser} groups={groups} group={group}
                    classes={classes} filters={filters} onChange={onFiltersChange} />}
            </div>
            {batch.enabled && <BulkUserManager id={trayId} list={batch} isDarkMode={isDarkMode} currentUser={currentUser}
                classes={classes} groups={groups} allLinks={allLinks} agentPlatforms={agentPlatforms}
                onBatchDelete={onBatchDelete} onChanged={onRoleSwitched} />}
            {loadError && <div className="mb-3"><LoadErrorNotice message={loadError} onRetry={onRetry} /></div>}

            <div inert={Boolean(batch.reading)} className="user-directory-list rounded-2xl border border-slate-200 bg-white dark:border-slate-700">
                <div className="user-account-grid user-account-head rounded-t-2xl border-b border-slate-200 bg-slate-50 px-4 py-3 text-xs font-bold text-slate-500">
                    {batch.enabled ? <BulkSelectControls list={batch} pending={pending} /> : <span>账号与班级</span>}
                    <span>登录状态与位置</span><span>登录设备</span><span>登录与注册时间</span><span className="text-right">账号操作</span>
                </div>
                <ul aria-label="用户账号" aria-busy={loading} className="divide-y divide-slate-200/70 dark:divide-slate-800">
                    {visibleUsers.map(user => <li key={user.id}>
                        {user.role === 'teacher' && user.studentCount != null
                            ? <TeacherGroup key={appliedSearch} cache={cache} teacher={user} appliedSearch={appliedSearch} revision={listRevision}
                                rowProps={rowProps} deletedAccountIds={deletedAccountIds} onSelectClass={batch.selectAll} pending={pending}
                                selectedStudents={batch.selectedClasses.get(user.id)?.length}
                                registerStudents={batch.enabled ? batch.registerStudents : null} />
                            : <UserAccountRow user={user} {...rowProps} leading={caretColumn ? CARET_SPACER : null} />}
                    </li>)}
                </ul>
                {!visibleUsers.length && !loadError && !loading && <div className="flex flex-col items-center gap-3 px-4 py-10 text-sm font-semibold text-slate-500">
                    {appliedSearch || filterCount ? '没有找到匹配的账号' : '暂无账号'}
                    {appliedSearch && <button type="button" onClick={() => onSearchChange('')} className={SECONDARY_BUTTON}>清除搜索</button>}
                    {filterCount > 0 && <button type="button" onClick={() => onFiltersChange({})} className={SECONDARY_BUTTON}>清除筛选</button>}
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
            <WindowTransition>{renamingGroup && (
                <CreateGroupDialog group={renamingGroup} onClose={() => setRenamingGroup(null)}
                    onRenamed={renamed => {
                        setGroups(items => items.map(item => item.id === renamed.id ? { ...item, name: renamed.name } : item));
                        setGroupsVersion(version => version + 1);
                        // Teacher rows show the group name too; reload them.
                        onRoleSwitched?.();
                    }} />
            )}</WindowTransition>
            <WindowTransition>{locationUser && (
                <LoginLocationModal user={locationUser} onClose={() => setLocationUser(null)} />
            )}</WindowTransition>
            <WindowTransition>{roleSwitchUser && (
                <RoleSwitchDialog user={roleSwitchUser} classes={classes} groups={groups}
                    onClose={() => setRoleSwitchUser(null)} onSwitched={() => {
                        afterSingleChange(roleSwitchUser);
                        onRoleSwitched?.();
                    }} />
            )}</WindowTransition>
            <WindowTransition>{resetCredential && (
                <div className="mc-window-backdrop fixed inset-0 z-[300] flex items-center justify-center bg-slate-950/50 p-5 backdrop-blur-sm" onMouseDown={event => { if (event.target === event.currentTarget) setResetCredential(null); }}>
                    <section ref={resetCredentialDialogRef} role="dialog" aria-modal="true" aria-labelledby="reset-credential-title" tabIndex={-1} className="relative w-full max-w-md rounded-[1.75rem] border border-amber-100 bg-white p-6 shadow-2xl outline-none dark:border-slate-700 dark:bg-slate-900">
                        <button type="button" onClick={() => setResetCredential(null)} aria-label="关闭" className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
                        <div className="grid h-12 w-12 place-items-center rounded-2xl bg-amber-100 text-amber-700"><KeyRound className="h-6 w-6" /></div>
                        <h3 id="reset-credential-title" className="mt-4 text-lg font-black text-slate-900 dark:text-white">密码已重置</h3>
                        <p className="mt-1 text-xs leading-5 text-slate-500"><strong>{resetCredential.username}</strong> 的登录密码已重置；{resetChangeNotice}</p>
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
