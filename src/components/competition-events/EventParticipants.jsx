import React, { useEffect, useState } from 'react';
import { api } from '../../utils/api';
import LoadErrorNotice from '../feedback/LoadErrorNotice';
import { dateLabel, participantCsv, PROGRESS_LABELS } from './competitionEventDisplay';

export default function EventParticipants({ event }) {
    const [open, setOpen] = useState(false);
    const [filter, setFilter] = useState('');
    const [result, setResult] = useState(null);
    const [revision, setRevision] = useState(0);
    useEffect(() => {
        if (!open) return undefined;
        const controller = new AbortController();
        const load = async () => {
            try {
                const data = await api.get(`/competition-events/${event.id}/participants`, {
                    signal: controller.signal, retry: 0, fallback: '参赛进度读取失败'
                });
                if (!controller.signal.aborted) setResult({ rows: data.participants });
            } catch (error) {
                if (!controller.signal.aborted) setResult({ error: error.message });
            }
        };
        void load();
        return () => controller.abort();
    }, [open, event.id, revision]);
    const rows = result?.rows?.filter(row => !filter || row.status === filter) || [];
    function download() {
        const url = URL.createObjectURL(new Blob([participantCsv(rows)], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `参赛进度-${event.id}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    function refresh() {
        setResult(null);
        setRevision(value => value + 1);
    }
    return (
        <details className="mt-2 text-xs" onToggle={e => { setOpen(e.currentTarget.open); if (!e.currentTarget.open) setResult(null); }}>
            <summary className="w-fit cursor-pointer font-bold">通知与入场进度</summary>
            {open && <div className="mt-2 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                    <select aria-label="筛选参赛进度" className="mc-input mc-input--compact !w-auto" value={filter} onChange={e => setFilter(e.target.value)}>
                        <option value="">全部进度</option>
                        {Object.entries(PROGRESS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                    <button type="button" className="mc-button mc-button--ghost mc-button--compact" onClick={refresh}>刷新进度</button>
                    <button type="button" className="mc-button mc-button--secondary mc-button--compact" onClick={download} disabled={!rows.length}>导出 CSV</button>
                </div>
                {!result && <p role="status">正在读取参赛进度…</p>}
                {result?.error && <LoadErrorNotice compact message={result.error} onRetry={refresh} />}
                {result?.rows && <><p className="text-[var(--mc-color-muted)]">{rows.length} 人 · 时间为北京时间。签发入口表示 mcgo 已生成平台跳转。</p>
                    <ul className="max-h-52 space-y-1 overflow-y-auto">
                        {rows.map(row => <li key={row.username} className="flex flex-wrap items-baseline gap-x-2 border-t border-[var(--mc-color-border)] py-1">
                            <strong className="mr-auto wrap-anywhere">{row.username}</strong>
                            <span>{PROGRESS_LABELS[row.status]}</span>
                            {row.seenAt && <time dateTime={row.seenAt}>已读 {dateLabel(row.seenAt)}</time>}
                            {row.enteredAt && <time dateTime={row.enteredAt}>签发 {dateLabel(row.enteredAt)}</time>}
                        </li>)}
                    </ul>
                </>}
            </div>}
        </details>
    );
}
