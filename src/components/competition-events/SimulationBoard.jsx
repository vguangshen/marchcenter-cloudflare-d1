import PlayerPicker from './PlayerPicker';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Download, Info, RefreshCw, Search } from 'lucide-react';
import { api } from '../../utils/api';
import { dateLabel, tableCsv } from './competitionEventDisplay';

const PAGE = 50;
const labels = {
    judging: '待评委提交', scheduled: '未开始', active: '未进入', absent: '未入场', pending: '待评分', scoring: '评分中', live: '暂计',
    binding: '产品配置已变更', missing: '未找到账号', error: '同步失败', invalid: '分值或格式异常', scored: '已计分'
};
const tones = {
    scored: 'ok', live: 'live', pending: 'wait', scoring: 'wait', judging: 'wait', scheduled: 'idle', active: 'idle', absent: 'idle',
    binding: 'bad', missing: 'bad', error: 'bad', invalid: 'bad'
};
const filters = [['all', '全部'], ['ranked', '已入榜'], ['pending', '待汇总']];

function exportScores(board) {
    const rows = [['排名', '选手', ...board.modules.flatMap(m => [m.title + ' 原始分', m.title + ' 折算分', m.title + ' 状态']), '总分', '总分状态'],
        ...board.rows.map(row => [row.rank, row.name, ...row.cells.flatMap(cell => [
            cell.raw, cell.points, labels[cell.status]
        ]), row.total, row.total == null ? '' : row.provisional ? '暂计' : '最终'])];
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([tableCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    link.download = board.title + '-成绩.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function raceState(board) {
    const now = board.now ?? Date.now();
    if (board.closedAt) return ['已结束', 'idle'];
    if (!board.modules.length || board.modules.some(m => m.endsAt == null)) return null;
    if (board.modules.every(m => m.endsAt <= now)) return ['已结束', 'idle'];
    if (board.modules.some(m => m.startsAt <= now)) return ['进行中', 'live'];
    return ['未开始', 'wait'];
}

const kindLabel = m => m.kind === 'judge' || m.judges ? '评委评分' : m.kind === 'theory' ? '理论' : '实操';
const round = n => Math.round(n * 100) / 100;

function pageList(count, current) {
    if (count <= 7) return Array.from({ length: count }, (_, i) => i);
    const set = new Set([0, count - 1, current - 1, current, current + 1].filter(i => i >= 0 && i < count));
    const list = [...set].sort((a, b) => a - b);
    return list.flatMap((n, i) => i && n - list[i - 1] > 1 ? ['gap' + n, n] : [n]);
}

function Cell({ cell }) {
    const chip = <span className={'sim-chip is-' + (tones[cell.status] || 'idle') + ' mark-' + cell.status}>{labels[cell.status]}</span>;
    return <td title={cell.checkedAt ? '上次查询 ' + dateLabel(cell.checkedAt) : undefined}><span className="sim-cell">
        {cell.points == null ? chip : <><b>{cell.points}</b>{cell.status !== 'scored' && chip}</>}
        {cell.raw != null && <small>原始分 {cell.raw}</small>}
    </span></td>;
}

// The next click on a column: the highest first, then the other way round.
function SortHead({ name, active, ascending, onSort, children }) {
    const title = '按' + name + (active && !ascending ? '升序' : '降序') + '排列';
    const Direction = !active ? ArrowUpDown : ascending ? ArrowUp : ArrowDown;
    return <button className={'sim-sort' + (active ? '' : ' is-idle')} type="button" title={title} aria-label={title} onClick={onSort}>
        {children}<Direction size={15} aria-hidden="true"/></button>;
}

function Row({ row, pinned, mixed }) {
    const medal = row.rank != null && row.rank <= 3 ? ' is-top' + row.rank : '';
    return <tr className={(row.self ? 'sim-self' : '') + (pinned ? ' sim-pin' : '')}>
        <td className="sim-col-rank"><span className={'sim-medal' + medal}>{row.rank ?? '—'}</span></td>
        <th scope="row" className="sim-col-name"><span title={row.name}>{row.name}</span>{row.self && <em className="sim-me">我</em>}</th>
        {row.cells.map((c, j) => <Cell key={j} cell={c}/>)}
        <td className="sim-col-total"><strong>{row.total ?? '—'}</strong>{mixed && row.provisional && row.total != null && <small>暂计</small>}</td>
    </tr>;
}

export default function SimulationBoard({ root, id, back }) {
    const [panel, setPanel] = useState(null);
    const [selected, setSelected] = useState([]);
    const [board, setBoard] = useState(null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [result, setResult] = useState('');
    const [sort, setSort] = useState({ key: 'total', ascending: false });
    const [revision, setRevision] = useState(0);
    const [loading, setLoading] = useState(false);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const [page, setPage] = useState(0);
    const scroller = useRef(null);
    const url = root + '/' + id + '/scores';
    useEffect(() => {
        const ctl = new AbortController();
        const load = async () => {
            setLoading(true);
            try {
                const data = await api.get(url, { signal: ctl.signal, retry: 0 });
                if (!ctl.signal.aborted) { setBoard(data); setError(''); }
            } catch (e) {
                if (ctl.signal.aborted) return;
                // Hidden by the organiser meanwhile: take the open results away too.
                if (e.status === 403) setBoard(null);
                setError(e.message);
            }
            finally { if (!ctl.signal.aborted) setLoading(false); }
        };
        void load();
        const timer = setInterval(() => { if (!document.hidden) void load(); }, 30000);
        return () => { clearInterval(timer); ctl.abort(); };
    }, [url, revision]);

    // A new page, filter, search or sort starts at the top of the table; the 30s refresh keeps the scroll position.
    const view = [page, filter, query.trim().toLowerCase(), sort.key, sort.ascending].join('|');
    useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [view]);

    async function sync(module) {
        setBusy(module.id);
        setResult('');
        try {
            const data = await api.post(root + '/' + module.id + '/scores', {}, { timeoutMs: 50000, retry: 0 });
            setResult(module.title + (data.checked ? ' · 已查询 ' + data.checked + ' 人，取得 ' + data.scored + ' 份有效成绩'
                + (data.batchLimit < 100 && data.checked === data.batchLimit ? '。每批最多 ' + data.batchLimit + ' 人，可再次同步下一批。' : '')
                : ' · 无需刷新，请检查入场记录或稍后再试'));
            setRevision(x => x + 1);
        } catch (e) { setResult(e.message); }
        finally { setBusy(''); }
    }

    async function savePanel() {
        setBusy(panel.id);
        setResult('');
        try {
            await api.post(root + '/' + panel.id + '/judges', { judges: selected.map(j => j.id).filter(id => id != null) }, { retry: 0 });
            setResult(selected.length ? '评委名单已保存，新评委将在 MCGo 首页收到邀请。' : '已恢复产品取分。');
            setPanel(null);
            setRevision(x => x + 1);
        } catch (e) { setResult(e.message); }
        finally { setBusy(''); }
    }
    if (panel) return <div className="sim-body sim-board sim-board-panel">
        <div className="sim-bar">
            <button className="sim-back" disabled={!!busy} onClick={() => { setPanel(null); setResult(''); }}><ArrowLeft size={15}/>返回榜单</button>
            <div className="sim-bar-title"><h2 title={panel.title}>{panel.title}</h2>
                <div className="sim-chips"><span>评委评分</span><span>满分 {panel.fullScore}</span><span>计入 {panel.points} 分</span></div></div>
        </div>
        <p className="sim-hint">邀请后，本模块改用人工评分，原产品成绩保留。模块结束后，每位评委按满分 {panel.fullScore} 分独立打分，全部提交后按平均分计入总榜。</p>
        <PlayerPicker root={root} selected={selected} change={setSelected} judging excluded={board.invitees || []}/>
        {result && <p role="alert">{result}</p>}
        <div className="sim-panel-foot"><button className="primary" disabled={!!busy || (!selected.length && !panel.judges?.length)} onClick={savePanel}>
            {busy ? '正在保存…' : selected.length ? '采用评委评分并发送邀请' : '撤回邀请并恢复产品取分'}</button></div>
    </div>;

    const column = board?.modules.findIndex(m => m.id === sort.key) ?? -1;
    const mark = row => column < 0 ? row.total : row.cells[column].points;
    // Rows without a mark stay last in both directions, and by total so do those without a rank.
    const place = row => mark(row) == null ? 2 : column < 0 && row.rank == null ? 1 : 0;
    const rows = [...(board?.rows ?? [])].sort((a, b) => place(a) - place(b)
        || (mark(a) == null ? 0 : sort.ascending ? mark(a) - mark(b) : mark(b) - mark(a)));
    const sortProps = (key, active) => ({ active, ascending: sort.ascending, onSort: () => {
        setSort({ key, ascending: active && !sort.ascending });
        setPage(0);
    } });
    const ariaSort = active => active ? (sort.ascending ? 'ascending' : 'descending') : undefined;
    const ranked = rows.filter(r => r.rank != null);
    const counts = { all: rows.length, ranked: ranked.length, pending: rows.length - ranked.length };
    const possible = board?.modules.reduce((n, m) => n + m.points, 0);
    const mine = rows.find(r => r.self);
    const needle = query.trim().toLowerCase();
    const shown = rows.filter(r => (filter === 'all' || (filter === 'ranked') === (r.rank != null))
        && (!needle || r.name.toLowerCase().includes(needle)));
    const pages = Math.max(1, Math.ceil(shown.length / PAGE));
    const current = Math.min(page, pages - 1);
    const visible = shown.slice(current * PAGE, current * PAGE + PAGE);
    const pinned = mine && !visible.includes(mine) ? mine : null;
    const state = board && raceState(board);
    const totals = ranked.map(r => r.total);
    const refine = fn => value => { fn(value); setPage(0); };
    return <div className="sim-body sim-board">
        <div className="sim-bar">
            <button className="sim-back" onClick={back}><ArrowLeft size={15}/>返回</button>
            <div className="sim-bar-title">
                <h2 title={board?.title}>{board?.title ?? '成绩与排名'}</h2>
                {board && <div className="sim-chips">
                    {state && <span className={'sim-chip is-' + state[1]}>{state[0]}</span>}
                    <span>{board.modules.length} 个模块</span><span>满分 {possible}</span>
                    {board.provisional && ranked.length > 0 && <span className="sim-chip is-live">暂计排名</span>}
                    <span>已入榜 {ranked.length} / {rows.length}</span>
                    {board.manager && totals.length > 0 && <>
                        <span>平均 {round(totals.reduce((a, b) => a + b, 0) / totals.length)}</span>
                        <span>最高 {Math.max(...totals)}</span></>}
                </div>}
            </div>
            {mine && <div className="sim-mine"><small>{mine.provisional && mine.total != null ? '我的成绩 · 暂计' : '我的成绩'}</small><b>{mine.total == null ? '待汇总' : mine.total + ' 分'}</b>
                <span>{mine.rank ? '第 ' + mine.rank + ' 名' : board.provisional ? '取得成绩后排名' : '成绩齐全后排名'}</span></div>}
            <div className="sim-actions">
                <button title="刷新榜单" aria-label="刷新榜单" aria-busy={loading} onClick={() => setRevision(v => v + 1)}>
                    <RefreshCw size={15} className={loading ? 'sim-spin' : ''}/><span className="sim-wide">刷新</span></button>
                {board?.manager && <button disabled={!board.rows.length} onClick={() => exportScores({ ...board, rows })}>
                    <Download size={15}/><span className="sim-wide">导出成绩</span></button>}
            </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {!board && !error && <p className="sim-hint" role="status">正在读取成绩…</p>}
        {board && <>
            <ul className="sim-mods" aria-label="比赛模块">{board.modules.map((m, index) => <li key={m.id} className="sim-mod">
                <span className="sim-number">{index + 1}</span>
                <div className="sim-mod-main"><b title={m.title}>{m.title}</b>
                    <small title={kindLabel(m) + ' · 满分 ' + m.fullScore + ' 分，折算计入 ' + m.points + ' 分'}>{kindLabel(m)} · {m.fullScore} → {m.points} 分</small></div>
                {board.manager && <div className="sim-mod-actions">
                    {!m.judges && <button className="sim-mini" disabled={!!busy || m.startsAt > board.now} onClick={() => sync(m)}>
                        {busy === m.id ? '同步中…' : '同步产品成绩'}</button>}
                    <button className="sim-mini" disabled={!!busy} onClick={() => { setPanel(m); setSelected(m.judges || []); setResult(''); }}>
                        {m.judges ? '管理评委 · 已提交 ' + m.judges.filter(j => j.submittedAt).length + '/' + m.judges.length : '邀请评委'}</button>
                </div>}
            </li>)}</ul>
            <div aria-live="polite">{result && <p role="status">{result}</p>}</div>
            <div className="sim-filter">
                <label className="sim-search sim-search-sm"><Search size={15} aria-hidden="true"/>
                    <input type="search" aria-label="搜索选手" placeholder="搜索选手" value={query} maxLength={100}
                        onChange={e => refine(setQuery)(e.target.value)}/></label>
                <div className="sim-seg" role="group" aria-label="按状态筛选">{filters.map(([key, label]) =>
                    <button key={key} type="button" aria-pressed={filter === key} onClick={() => refine(setFilter)(key)}>
                        {label}<em>{counts[key]}</em></button>)}</div>
                <details className="sim-rules"><summary><Info size={14} aria-hidden="true"/>计分规则</summary><div>
                    <p>产品成绩在模块结束后每 10 分钟检查一次，人工评分模块取全体评委的平均分。按原始分 ÷ 产品满分 × 模块分值折算，保留两位小数后相加。同分并列。</p>
                    <p>比赛结束前，总分按已取得的成绩累加并实时排名，标为暂计；产品成绩每 10 分钟分批更新，人数多时会慢一些，发起人也可手动同步。结束后各模块成绩齐全才正式入榜，其余选手只显示暂计总分；还没有人成绩齐全时，继续显示暂计排名。缺考、待评分和同步失败不计为零分。</p></div>
                </details>
            </div>
            <div ref={scroller} className="sim-table sim-scores" tabIndex={0} role="region" aria-label="成绩排名表">
                <table><thead><tr>
                    <th scope="col" className="sim-col-rank">排名</th><th scope="col" className="sim-col-name">选手</th>
                    {board.modules.map((m, i) => <th scope="col" key={m.id} title={m.title} aria-sort={ariaSort(column === i)}>
                        <SortHead name={m.title} {...sortProps(m.id, column === i)}><span className="sim-th-mod">{i + 1} · {m.title}</span></SortHead>
                        <small>{m.points} 分</small></th>)}
                    <th scope="col" className="sim-col-total" aria-sort={ariaSort(column < 0)}>
                        <SortHead name="总分" {...sortProps('total', column < 0)}>总分</SortHead>
                        {board.provisional && <small>暂计</small>}
                    </th>
                </tr>
                {pinned && <Row row={pinned} pinned mixed={!board.provisional}/>}
                </thead>
                <tbody>{visible.map((r, i) => <Row key={current * PAGE + i} row={r} mixed={!board.provisional}/>)}</tbody></table>
                {!board.rows.length ? <p className="sim-table-empty">暂无选手进入赛场</p>
                    : !shown.length && <p className="sim-table-empty">没有符合条件的选手</p>}
            </div>
            {shown.length > 0 && <nav className="sim-pager" aria-label="成绩分页">
                <small>{shown.length > PAGE ? '第 ' + (current * PAGE + 1) + '–' + (current * PAGE + visible.length) + ' 位，' : ''}共 {shown.length} 人</small>
                {pages > 1 && <div className="sim-pages">
                    <button type="button" aria-label="上一页" disabled={!current} onClick={() => setPage(current - 1)}><ChevronLeft size={15}/></button>
                    {pageList(pages, current).map(n => typeof n === 'string' ? <span key={n}>…</span>
                        : <button key={n} type="button" aria-label={'第 ' + (n + 1) + ' 页'} aria-current={n === current ? 'page' : undefined}
                            onClick={() => setPage(n)}>{n + 1}</button>)}
                    <button type="button" aria-label="下一页" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}><ChevronRight size={15}/></button>
                </div>}
            </nav>}
        </>}
    </div>;
}
