import React, { useState } from 'react';

const PAGE_SIZE = 50;
export const ROLE_LABELS = { student: '学生', user: '学生', teacher: '教师', admin: '管理员', super_admin: '超级管理员' };

export default function AccountReviewList({ targets, role, disabled }) {
    const [offset, setOffset] = useState(0);
    const start = offset >= targets.length ? 0 : offset;
    const end = Math.min(start + PAGE_SIZE, targets.length);
    const label = role ? '待切换账号' : '操作名单';
    return (
        <>
            <ul key={start} aria-label={label} tabIndex={0} className="max-h-44 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 text-xs dark:divide-slate-700 dark:border-slate-700">
                {targets.slice(start, end).map(account => (
                    <li key={account.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                        <strong className="text-slate-800 [overflow-wrap:anywhere] dark:text-slate-100">{account.username}</strong>
                        <span className="shrink-0 text-slate-500 dark:text-slate-400">
                            {ROLE_LABELS[account.role]}{role && ` → ${ROLE_LABELS[role]}`}
                        </span>
                    </li>
                ))}
            </ul>
            {targets.length > PAGE_SIZE && (
                <nav aria-label={`${label}分页`} className="flex flex-wrap items-center justify-end gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <span aria-live="polite">{start + 1}–{end} / {targets.length}</span>
                    <button type="button" disabled={disabled || start === 0} onClick={() => setOffset(start - PAGE_SIZE)}
                        className="mc-button mc-button--secondary mc-button--compact">上一页</button>
                    <button type="button" disabled={disabled || end === targets.length} onClick={() => setOffset(end)}
                        className="mc-button mc-button--secondary mc-button--compact">下一页</button>
                </nav>
            )}
        </>
    );
}
