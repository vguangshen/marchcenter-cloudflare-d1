import { api } from '../../../utils/api';
import { getTabToken } from '../../../utils/tabSession';

const ROLE_RANK = { super_admin: 3, admin: 2, teacher: 1, student: 0, user: 0 };

export function canManageUser(actor, user) {
    return Number(actor?.id) !== Number(user.id) && (ROLE_RANK[actor?.role] ?? -1) > (ROLE_RANK[user.role] ?? 0);
}

export const roleOf = user => user.role === 'user' ? 'student' : user.role;

export function actionTargets(users, action, role) {
    if (action === 'role') return users.filter(user => roleOf(user) !== role);
    if (action === 'disable') return users.filter(user => !user.is_disabled);
    if (action === 'enable') return users.filter(user => user.is_disabled);
    return users;
}

// Account lifecycle changes are handled by the existing per-account role route.
// All other operations use set-based writes, with one confirmation for the list.
export async function performUserBatch({ targets, action, payload, onBatchDelete, progress, isActive }) {
    const token = getTabToken();
    const completed = new Set();
    const failed = [];
    const options = { retry: 0, timeoutMs: 90_000, fallback: '批量操作失败' };
    const size = action === 'role' ? 4 : 200;
    let error = '';
    for (let index = 0; index < targets.length; index += size) {
        if (!isActive() || getTabToken() !== token) {
            error = '当前登录已变化，已停止后续操作。';
            break;
        }
        const part = targets.slice(index, index + size);
        const ids = part.map(user => user.id);
        progress(`已完成 ${completed.size} / ${targets.length} 个账号`);
        if (action === 'role') {
            const results = await Promise.allSettled(part.map(user => api.patch(`/users/${user.id}/role`, payload, options)));
            results.forEach((result, i) => {
                if (result.status === 'fulfilled') completed.add(ids[i]);
                else {
                    const reason = result.reason;
                    failed.push(`${part[i].username}（${reason?.message || '身份切换失败'}）`);
                    if (![400, 404, 409].includes(reason?.status)) error = '已暂停后续操作。';
                }
            });
            if (error) break;
            continue;
        }
        try {
            if (action === 'delete') await onBatchDelete(ids);
            else if (action === 'permissions') await api.patch('/users/batch/permissions', { ...payload, userIds: ids }, options);
            else if (action === 'reset') await api.patch('/users/batch/reset-password', { userIds: ids }, options);
            else if (action === 'enable' || action === 'disable') {
                await api.patch('/users/batch/status', { userIds: ids, is_disabled: action === 'disable' }, options);
            } else throw new Error('未知账号操作');
            ids.forEach(id => completed.add(id));
        } catch (cause) {
            error = cause.message || '提交失败，请核对账号状态后重试。';
            break;
        }
    }
    if (failed.length) error += failed.slice(0, 3).join('、') + (failed.length > 3 ? `等 ${failed.length} 个账号` : '');
    return { completed, error };
}
