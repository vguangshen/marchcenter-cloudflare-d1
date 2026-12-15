import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../../utils/api';
import { canManageUser } from './userBatch';

const BATCH_SIZE = 200;

function readPage(filters, page, signal) {
    const query = new URLSearchParams({ view: 'selection', page, pageSize: BATCH_SIZE });
    for (const [key, value] of Object.entries(filters)) {
        if (value && !(key === 'group' && value === 'all')) query.set(key, value);
    }
    return api.get(`/users?${query}`, { signal, retry: 0, fallback: '读取账号失败' });
}

// The directory owns paging and expansion. Only an explicit "all results" or
// class selection needs to read accounts beyond the rows already on screen.
export function useBulkSelection({ users, currentUser, deletedAccountIds, filters, group, appliedSearch, selectableTotal }) {
    const [enabled, setEnabled] = useState(false);
    const [action, setAction] = useState('');
    const [selection, setSelection] = useState(() => new Map());
    const [expanded, setExpanded] = useState(() => new Map());
    const [reading, setReading] = useState(null);
    const [readError, setReadError] = useState('');
    const controller = useRef(null);

    useEffect(() => () => controller.current?.abort(), []);
    useEffect(() => { setReadError(''); }, [filters, group, appliedSearch, users]);

    const registerStudents = useCallback((teacherId, members) => {
        setExpanded(previous => new Map(previous).set(teacherId, members));
        return () => setExpanded(previous => {
            const next = new Map(previous);
            next.delete(teacherId);
            return next;
        });
    }, []);

    const rows = useMemo(() => {
        if (!enabled) return [];
        const page = [];
        for (const user of users) {
            if (deletedAccountIds.has(user.id)) continue;
            if (user.selfMatched !== 0 && canManageUser(currentUser, user)) page.push(user);
            if (expanded.has(user.id) && (!appliedSearch || user.matchingStudentCount > 0)) {
                for (const member of expanded.get(user.id)) {
                    if (!deletedAccountIds.has(member.id) && canManageUser(currentUser, member)) page.push(member);
                }
            }
        }
        return page;
    }, [enabled, users, expanded, appliedSearch, currentUser, deletedAccountIds]);

    // A single-account action can change a checked row while the tray is open.
    useEffect(() => {
        if (!enabled) return;
        setSelection(previous => {
            if (!previous.size) return previous;
            let next = previous;
            for (const id of deletedAccountIds) {
                if (!previous.has(id)) continue;
                if (next === previous) next = new Map(previous);
                next.delete(id);
            }
            for (const row of rows) {
                const old = previous.get(row.id);
                if (old && (old.role !== row.role || old.class_id !== row.class_id || Boolean(old.is_disabled) !== Boolean(row.is_disabled))) {
                    if (next === previous) next = new Map(previous);
                    next.set(row.id, row);
                }
            }
            return next;
        });
    }, [enabled, rows, deletedAccountIds]);

    const selected = useMemo(() => [...selection.values()], [selection]);
    const selectedClasses = useMemo(() => {
        const classes = new Map();
        for (const user of selected) {
            const teacherId = user.class_teacher_id ?? user.teacherId;
            if (!teacherId || !['student', 'user'].includes(user.role)) continue;
            if (!classes.has(teacherId)) classes.set(teacherId, []);
            classes.get(teacherId).push(user);
        }
        return classes;
    }, [selected]);
    const selectRows = (accounts, checked) => {
        setSelection(previous => {
            const next = new Map(previous);
            for (const user of accounts) {
                if (checked) next.set(user.id, user);
                else next.delete(user.id);
            }
            return next;
        });
        setReadError('');
    };

    // Publish a snapshot only after every page has been read successfully.
    const selectAll = async (teacher) => {
        const search = teacher && !teacher.matchingStudentCount ? '' : appliedSearch;
        const total = teacher ? Number(search ? teacher.matchingStudentCount : teacher.studentCount) : selectableTotal;
        if (!total || controller.current) return;
        if (teacher && !search && selectedClasses.get(teacher.id)?.length === total) {
            selectRows(selectedClasses.get(teacher.id), false);
            return;
        }
        setEnabled(true);
        const scope = teacher ? { group, search, teacherId: teacher.id } : { ...filters, group, search };
        const request = new AbortController();
        controller.current = request;
        setReadError('');
        setReading({ count: 0, total });
        const matches = new Map();
        try {
            for (let i = 1; i <= Math.ceil(total / BATCH_SIZE); i++) {
                const data = await readPage(scope, i, request.signal);
                if (request.signal.aborted) return;
                if (data.total !== total) throw new Error('账号数量有变动，请刷新后重新全选。');
                for (const user of data.users) matches.set(user.id, user);
                setReading({ count: matches.size, total });
            }
            if (matches.size !== total) throw new Error('账号列表有变动，请刷新后重新全选。');
            selectRows([...matches.values()], true);
        } catch (error) {
            if (!request.signal.aborted) setReadError(error.message || '全选失败，请重新选择。');
        } finally {
            controller.current = null;
            setReading(null);
        }
    };

    const replaceSelection = accounts => {
        setSelection(new Map(accounts.map(user => [user.id, user])));
        setReadError('');
    };
    const toggle = () => {
        if (enabled) {
            controller.current?.abort();
            replaceSelection([]);
        }
        setEnabled(!enabled);
    };
    return {
        enabled, toggle, action, setAction, selection, selected, rows, selectRows, selectAll, replaceSelection,
        registerStudents, selectedClasses, total: selectableTotal, readError, reading, cancelRead: () => controller.current?.abort()
    };
}
