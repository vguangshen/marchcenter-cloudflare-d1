import React from 'react';
import { Crown, Layers, ShieldCheck, UsersRound } from 'lucide-react';

function GroupCounts({ group }) {
    return (
        <span className="user-group-card__counts">
            <span>{group.teacherCount} 教师</span><span aria-hidden="true">·</span><span>{group.studentCount} 学生</span>
        </span>
    );
}

/**
 * Group navigation for user management. A super administrator switches
 * between all accounts, its direct accounts and each administrator's group;
 * an administrator sees a summary of its own group.
 */
export default function UserGroupBar({ groups, selected, onSelect, isSuperAdmin, loading }) {
    if (!isSuperAdmin) {
        const own = groups[0];
        if (!own) return null;
        return (
            <div className="user-group-summary" role="status">
                <span className="user-group-card__icon"><ShieldCheck className="h-4 w-4" aria-hidden="true" /></span>
                <span className="min-w-0">
                    <span className="block text-xs font-black text-slate-800 dark:text-slate-100">我的用户组</span>
                    <span className="block text-[11px] text-slate-500">你只能看到和管理自己创建的教师及其学生</span>
                </span>
                <GroupCounts group={own} />
            </div>
        );
    }

    const direct = groups.find(group => group.id === 'direct');
    const admins = groups.filter(group => group.id !== 'direct');
    const card = (id, icon, title, body) => (
        <button key={id} type="button" className="user-group-card" aria-pressed={String(selected) === String(id)} onClick={() => onSelect(String(id))}>
            <span className="user-group-card__icon">{icon}</span>
            <span className="min-w-0 text-left">
                <span className="block truncate text-xs font-black">{title}</span>
                {body}
            </span>
        </button>
    );

    return (
        <nav aria-label="用户组" aria-busy={loading || undefined} className="user-group-bar">
            {card('all', <Layers className="h-4 w-4" aria-hidden="true" />, '全部账号',
                <span className="user-group-card__counts">所有组</span>)}
            {direct && card('direct', <Crown className="h-4 w-4" aria-hidden="true" />, '超级管理员直属', <GroupCounts group={direct} />)}
            {admins.map(group => card(group.id, <UsersRound className="h-4 w-4" aria-hidden="true" />,
                <>{group.username} 的组{group.isDisabled && <span className="ml-1 font-bold text-red-500">（已禁用）</span>}</>,
                <GroupCounts group={group} />))}
        </nav>
    );
}
