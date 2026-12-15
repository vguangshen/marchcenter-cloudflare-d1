import React from 'react';
import ClassPicker from './ClassPicker';

export default function UserDirectoryFilters({ currentUser, groups, group, classes, filters, onChange }) {
    const filter = patch => onChange({ ...filters, ...patch });
    const superAdmin = currentUser.role === 'super_admin';
    const owners = new Set(groups.filter(group => group.kind !== 'custom').map(group => Number(group.id)));
    const classOptions = classes.filter(item => {
        if (group === 'all') return true;
        if (group === 'direct') return !item.groupId && !owners.has(Number(item.groupOwnerId));
        if (String(group).startsWith('g')) return group === `g${item.groupId}`;
        return Number(item.groupOwnerId) === Number(group);
    }).filter(item => item.teacherUserId).map(item => ({ ...item, id: item.teacherUserId }));
    return (
        <div className="bulk-filters" role="group" aria-label="账号筛选">
            {currentUser.role !== 'teacher' && <>
                <select aria-label="筛选身份" value={filters.role || ''} onChange={event => filter({ role: event.target.value, teacherId: '' })}>
                    <option value="">全部身份</option>
                    {superAdmin && <option value="admin">管理员</option>}
                    <option value="teacher">教师</option>
                    <option value="student">学生</option>
                </select>
                <ClassPicker filter classes={[{ id: '', name: '全部班级' }, ...classOptions]} value={filters.teacherId || ''}
                    label="按班级筛选学生" className="user-toolbar-btn" onChange={id => filter({ teacherId: id, role: id ? 'student' : '' })} />
            </>}
            <select aria-label="筛选状态" value={filters.status || ''} onChange={event => filter({ status: event.target.value })}>
                <option value="">全部状态</option><option value="enabled">已启用</option><option value="disabled">已禁用</option>
            </select>
            <button type="button" className="user-toolbar-btn" disabled={!Object.values(filters).some(Boolean)} onClick={() => onChange({})}>重置筛选</button>
        </div>
    );
}
