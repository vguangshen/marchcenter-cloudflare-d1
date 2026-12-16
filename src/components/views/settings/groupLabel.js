/** Default name of an administrator's group when it has no name of its own. */
export const adminGroupDefault = username => `${username || '管理员'} 的组`;

/** Display name of a group as `/users/groups` returns it. */
export function groupLabel(group) {
    if (group.id === 'all') return '全部账号';
    if (group.id === 'direct') return '超级管理员直属';
    if (group.kind === 'custom') return group.name;
    return group.name || adminGroupDefault(group.username);
}

/** Only standalone groups and administrators' groups have a name to change. */
export const canRenameGroup = group => group.id !== 'all' && group.id !== 'direct';

/** Name of a teacher's group as account rows carry it. */
export const accountGroupLabel = user => user.custom_group_name || user.admin_group_name || adminGroupDefault(user.group_owner_name);
