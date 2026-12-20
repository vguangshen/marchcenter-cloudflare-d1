import PlayerPicker from './PlayerPicker';
import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Download, RefreshCw, Trophy } from 'lucide-react';
import { api } from '../../utils/api';
import { dateLabel, tableCsv } from './competitionEventDisplay';

const labels = {
    judging: '待评委提交', scheduled: '未开始', active: '未进入', absent: '未入场', pending: '待评分', live: '暂计',
    binding: '产品配置已变更', missing: '未找到账号', error: '同步失败', invalid: '分值或格式异常', scored: '已计分'
};

function exportScores(board) {
    const rows = [['排名', '选手', ...board.modules.flatMap(m => [m.title + ' 原始分', m.title + ' 折算分', m.title + ' 状态']), '总分'],
        ...board.rows.map(row => [row.rank, row.name, ...row.cells.flatMap(cell => [
            cell.status === 'scored' ? cell.raw : null, cell.status === 'scored' ? cell.points : null, labels[cell.status]
        ]), row.total])];
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([tableCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    link.download = board.title + '-成绩.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function SimulationBoard({ root, id, back }) {
    const [panel, setPanel] = useState(null);
    const [selected, setSelected] = useState([]);
    const [board, setBoard] = useState(null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [result, setResult] = useState('');
    const [ascending, setAscending] = useState(false);
    const [revision, setRevision] = useState(0);
    const url = root + '/' + id + '/scores';
    useEffect(() => {
        const ctl = new AbortController();
        const load = async () => {
            try {
                const data = await api.get(url, { signal: ctl.signal, retry: 0 });
                if (!ctl.signal.aborted) { setBoard(data); setError(''); }
            } catch (e) { if (!ctl.signal.aborted) setError(e.message); }
        };
        void load();
        const timer = setInterval(() => { if (!document.hidden) void load(); }, 30000);
        return () => { clearInterval(timer); ctl.abort(); };
    }, [url, revision]);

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
    if (panel) return <div className="sim-body">
        <button disabled={!!busy} onClick={() => { setPanel(null); setResult(''); }}>← 返回榜单</button>
        <h2>{panel.title}</h2>
        <p className="sim-note">邀请后，本模块改用人工评分，原产品成绩保留。模块结束后，每位评委按满分 {panel.fullScore} 分独立打分，全部提交后按平均分计入总榜。</p>
        <PlayerPicker root={root} selected={selected} change={setSelected} judging excluded={board.invitees || []}/>
        {result && <p role="alert">{result}</p>}
        <button className="primary" disabled={!!busy || (!selected.length && !panel.judges?.length)} onClick={savePanel}>
            {busy ? '正在保存…' : selected.length ? '采用评委评分并发送邀请' : '撤回邀请并恢复产品取分'}</button>
    </div>;
    const rows = [...(board?.rows ?? [])].sort((a, b) => {
        if (a.total == null || b.total == null) return Number(a.total == null) - Number(b.total == null);
        return ascending ? a.total - b.total : b.total - a.total;
    });
    const sortLabel = ascending ? '按总分降序排列' : '按总分升序排列';
    const Direction = ascending ? ArrowUp : ArrowDown;
    const ranked = board?.rows.filter(r => r.rank != null).length;
    const possible = board?.modules.reduce((n, m) => n + m.points, 0);
    const mine = board?.rows.find(r => r.self);
    return <div className="sim-body sim-board">
        <div className="sim-line">
            <button onClick={back}><ArrowLeft size={15}/>返回</button>
            <div className="sim-actions">
                <button onClick={() => setRevision(v => v + 1)}><RefreshCw size={15}/>刷新榜单</button>
                {board?.manager && <button disabled={!board.rows.length} onClick={() => exportScores({ ...board, rows })}><Download size={15}/>导出成绩</button>}
            </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {!board && !error && <p>正在读取成绩…</p>}
        {board && <>
            <section className="sim-rank-title">
                <div><h3><Trophy size={18}/>成绩与排名</h3><h2>{board.title}</h2>
                    <span>满分 {possible} 分　·　{ranked} / {board.rows.length} 人已入榜</span></div>
                {mine && <div><b>{mine.total == null ? '待汇总' : mine.total + ' 分'}</b>
                    <div>{mine.rank ? '我的排名　' + mine.rank : '成绩齐全后排名'}</div></div>}
            </section>
            <div className="sim-formulas">{board.modules.map((m, index) => <div className="sim-panel" key={m.id}>
                <h3><span className="sim-number">{index + 1}</span>{m.title}</h3>
                <small>{m.kind === 'judge' ? '评委评分' : m.kind === 'theory' ? '理论' : '实操'} · 满分 {m.fullScore} → 计入 {m.points} 分</small>
                {board.manager && <div className="sim-actions">
                    <button disabled={!!busy} onClick={() => { setPanel(m); setSelected(m.judges || []); setResult(''); }}>
                        {m.judges ? '管理评委 · 已提交 ' + m.judges.filter(j => j.submittedAt).length + '/' + m.judges.length : '邀请评委'}</button>
                </div>}
                {board.manager && !m.judges && <button disabled={!!busy || m.startsAt > board.now} onClick={() => sync(m)}>
                    {busy === m.id ? '同步中…' : '同步产品成绩'}</button>}
            </div>)}</div>
            {result && <p role="status">{result}</p>}
            <div className="sim-table"><table><thead><tr>
                <th>排名</th><th>选手</th>{board.modules.map((m, i) => <th key={m.id}>{i + 1} · {m.title}</th>)}<th aria-sort={ascending ? 'ascending' : 'descending'}>
                    <button className="sim-sort" type="button" title={sortLabel} aria-label={sortLabel}
                        onClick={() => setAscending(value => !value)}>总分<Direction size={16} aria-hidden="true"/></button>
                </th>
            </tr></thead>
            <tbody>{rows.map((r, i) => <tr key={i} className={r.self ? 'sim-self' : ''}>
                <td><b>{r.rank ?? '—'}</b></td><td>{r.name}{r.self ? '（我）' : ''}</td>
                {r.cells.map((c, j) => <td key={j} title={c.checkedAt ? '上次查询 ' + dateLabel(c.checkedAt) : ''}>
                    {c.points == null ? <span className={'mark-' + c.status}>{labels[c.status]}</span> : <>
                        <b>{c.points}</b>{c.status !== 'scored' && ' · ' + labels[c.status]}
                    </>}
                    {c.raw != null && <small>{c.points == null ? '上次原始分 ' : '原始分 '}{c.raw}</small>}
                </td>)}
                <td><strong>{r.total ?? '—'}</strong></td>
            </tr>)}</tbody></table>
            {!board.rows.length && <p>暂无已接受邀请的选手</p>}</div>
            <p className="sim-note">产品成绩在模块结束后每 10 分钟检查一次，人工评分模块取全体评委的平均分。按原始分 ÷ 产品满分 × 模块分值折算，保留两位小数后相加。各模块成绩齐全才入榜，同分并列。缺考、待评分和同步失败不计为零分。</p>
        </>}
    </div>;
}
