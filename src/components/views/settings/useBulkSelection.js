import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../../utils/api';

const PAGE_SIZE = 50;
const BATCH_SIZE = 200;

function readPage(filters, page, pageSize, signal) {
    const query = new URLSearchParams({ view: 'selection', page, pageSize });
    for (const [key, value] of Object.entries(filters)) {
        if (value && !(key === 'group' && value === 'all')) query.set(key, value);
    }
    return api.get(`/users?${query}`, { signal, retry: 0, fallback: '读取账号失败' });
}

export function useBulkSelection(initialGroup, initialSearch, teacher) {
    const [filters, setFilters] = useState({
        group: initialGroup, search: initialSearch.trim(), role: teacher ? 'student' : '',
        status: '', teacherId: teacher?.id || ''
    });
    const [keyword, setKeyword] = useState(initialSearch);
    const [page, setPage] = useState(1);
    const [revision, setRevision] = useState(0);
    const [result, setResult] = useState(null);
    const [selection, setSelection] = useState(() => new Map());
    const [reviewPage, setReviewPage] = useState(0);
    const [reading, setReading] = useState(null);
    const [readError, setReadError] = useState('');
    const controller = useRef(null);

    const filter = patch => {
        setFilters(current => ({ ...current, ...patch }));
        setPage(1);
        setReadError('');
    };
    useEffect(() => {
        if (keyword.trim() === filters.search) return undefined;
        const timer = setTimeout(() => filter({ search: keyword.trim() }), 250);
        return () => clearTimeout(timer);
    }, [keyword, filters.search]);

    useEffect(() => {
        const request = new AbortController();
        readPage(filters, page, PAGE_SIZE, request.signal).then(data => {
            if (request.signal.aborted) return;
            if (page > data.totalPages && page > 1) {
                setPage(Math.max(1, data.totalPages));
                return;
            }
            setResult({ ...data, page, filters, revision });
        }, error => {
            if (!request.signal.aborted) setResult({ filters, revision, page, error: error.message || '读取账号失败' });
        });
        return () => request.abort();
    }, [filters, page, revision]);

    useEffect(() => () => controller.current?.abort(), []);
    useEffect(() => {
        if (selection.size === 0) setReviewPage(0);
    }, [selection.size]);
    const refresh = () => { setRevision(n => n + 1); setReadError(''); };
    const current = result?.filters === filters && result.page === page && result.revision === revision && filters.search === keyword.trim()
        ? result : null;
    const selected = useMemo(() => [...selection.values()], [selection]);
    const review = reviewPage > 0 && selected.length > 0;
    const pages = review ? Math.ceil(selected.length / PAGE_SIZE) : current?.totalPages || 1;
    const activePage = review ? Math.min(reviewPage, pages) : page;
    const rows = review ? selected.slice((activePage - 1) * PAGE_SIZE, activePage * PAGE_SIZE) : current?.users || [];

    const selectRows = (users, checked) => {
        setSelection(previous => {
            const next = new Map(previous);
            for (const user of users) {
                if (checked) next.set(user.id, user);
                else next.delete(user.id);
            }
            return next;
        });
        setReadError('');
    };

    // Build a snapshot first. Cancellation or a page changing during the read
    // must not turn "all matches" into a partial selection.
    const selectAll = async () => {
        if (!current?.total || controller.current) return;
        if (current.total === rows.length) return selectRows(rows, true);
        const request = new AbortController();
        controller.current = request;
        setReadError('');
        setReading(0);
        const matches = new Map();
        try {
            for (let i = 1; i <= Math.ceil(current.total / BATCH_SIZE); i++) {
                const data = await readPage(filters, i, BATCH_SIZE, request.signal);
                if (request.signal.aborted) return;
                if (data.total !== current.total) throw new Error('账号数量有变动，请刷新后重新全选。');
                for (const user of data.users) matches.set(user.id, user);
                setReading(matches.size);
            }
            if (matches.size !== current.total) throw new Error('账号列表有变动，请刷新后重新全选。');
            selectRows([...matches.values()], true);
        } catch (error) {
            if (!request.signal.aborted) setReadError(error.message || '全选失败，请重新选择。');
        } finally {
            controller.current = null;
            setReading(null);
        }
    };

    const replaceSelection = users => {
        setSelection(new Map(users.map(user => [user.id, user])));
        if (!users.length) setReviewPage(0);
    };
    return {
        filters, filter, keyword, setKeyword, selection, selected, review, toggleReview: () => setReviewPage(review ? 0 : 1),
        page: activePage, pages, goTo: review ? setReviewPage : setPage, rows, total: review ? selected.length : current?.total || 0,
        loading: !review && !current, error: !review && (current?.error || readError), refresh,
        selectRows, selectAll, reading, cancelRead: () => controller.current?.abort(), replaceSelection
    };
}
