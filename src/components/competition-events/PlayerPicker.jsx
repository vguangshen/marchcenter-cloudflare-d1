import { Spinner } from './CompetitionWait';
import React, { useEffect, useRef, useState } from 'react';
import { Check, ClipboardList, Search, Users, X } from 'lucide-react';
import { api } from '../../utils/api';

const roles = { admin: '管理员', teacher: '教师', student: '学生', super_admin: '超级管理员' };

function splitUsernames(text) {
    return [...new Set(text.split(/[\s,，;；、]+/u).map(s => s.trim()).filter(Boolean))];
}

export default function PlayerPicker({ root, selected, change, judging = false, excluded = [] }) {
    const limit = judging ? 10 : 100;
    const [query, setQuery] = useState('');
    const [players, setPlayers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [paste, setPaste] = useState('');
    const [pasting, setPasting] = useState(false);
    const [report, setReport] = useState(null);
    const latest = useRef(selected);
    latest.current = selected;
    useEffect(() => {
        setLoading(true);
        const controller = new AbortController();
        const timer = setTimeout(() => {
            api.get(root + '/players?q=' + encodeURIComponent(query), { signal: controller.signal, retry: 0 })
                .then(result => { if (!controller.signal.aborted) { setPlayers(result.players); setError(''); } })
                .catch(e => { if (!controller.signal.aborted) { setError(e.message); setPlayers([]); } })
                .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        }, 180);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [root, query]);
    const chosen = new Set(selected.map(p => p.id));
    const candidates = players.filter(p => !excluded.includes(p.username));
    const addable = candidates.filter(p => !chosen.has(p.id));
    const full = selected.length >= limit;
    function addMany(list) {
        // Merge into the latest selection: a bulk lookup resolves later, and clicks made meanwhile must survive.
        const current = latest.current;
        const ids = new Set(current.map(p => p.id));
        const fresh = list.filter(p => !ids.has(p.id) && !excluded.includes(p.username));
        const room = Math.max(0, limit - current.length);
        const taken = fresh.slice(0, room);
        if (taken.length) {
            latest.current = [...current, ...taken];
            change(latest.current);
        }
        return { added: taken.length, over: fresh.slice(room).map(p => p.username) };
    }
    async function lookup() {
        const usernames = splitUsernames(paste);
        if (!usernames.length) return;
        if (usernames.length > 100) { setReport({ error: '一次最多粘贴 100 个用户名，当前 ' + usernames.length + ' 个' }); return; }
        setPasting(true);
        setReport(null);
        try {
            const { players: found, missing } = await api.post(root + '/players/lookup', { usernames }, { retry: 0 });
            const blocked = found.filter(p => excluded.includes(p.username)).map(p => p.username);
            const { added, over } = addMany(found);
            setReport({ added, over, missing, blocked });
            setPaste([...over, ...missing].join('\n'));
        } catch (e) { setReport({ error: e.message }); }
        finally { setPasting(false); }
    }
    const summary = report && !report.error && ['已添加 ' + report.added + ' 人',
        report.over.length > 0 && report.over.length + ' 人超出 ' + limit + ' 人上限未添加：' + report.over.join('、'),
        report.blocked.length > 0 && '本场选手不可担任评委：' + report.blocked.join('、'),
        report.missing.length > 0 && '未找到或不能邀请 ' + report.missing.length + ' 个：' + report.missing.join('、')].filter(Boolean).join('；');
    return <div className="sim-picker">
        <section className="sim-panel sim-pick-search">
            <div className="sim-pick-head"><h3><Users size={16} aria-hidden="true"/>{judging ? '邀请评委' : '邀请参赛账号'}</h3>
                <button type="button" className="sim-mini" disabled={loading || !addable.length || full} onClick={() => addMany(candidates)}>
                    全选当前搜索结果{!loading && addable.length > 0 && ' · ' + addable.length}</button>
            </div>
            <label className="sim-search"><Search size={16} aria-hidden="true"/><input aria-label="搜索 MCGo 用户名" placeholder="搜索 MCGo 用户名" value={query} maxLength={100} onChange={e => setQuery(e.target.value)} /></label>
            {loading ? <p className="competition-event-empty" role="status"><Spinner/>正在读取账号…</p> : error && <p role="alert">{error}</p>}
            <div className="sim-players" aria-busy={loading}>{!loading && candidates.map(p => {
                const checked = chosen.has(p.id);
                return <button key={p.id} type="button" aria-pressed={checked} disabled={selected.some(x => x.id === p.id && x.submittedAt) || (!checked && full)}
                    onClick={() => change(checked ? selected.filter(x => x.id !== p.id) : [...selected, p])}>
                    <span className="sim-check" aria-hidden="true">{checked && <Check size={13}/>}</span>
                    <span className="sim-player-name">{p.username}</span><small>{roles[p.role] || '学生'}</small></button>;
            })}
            {!loading && !error && !candidates.length && <p className="sim-hint">没有匹配的账号</p>}</div>
            <small>最多显示 50 个匹配账号。{judging ? '本场选手不可担任评委。已有评分后，只可等额替换未提交者。' : '受邀人以选手身份进入比赛专用班级，原有产品开放时段仍生效。'}</small>
        </section>
        <section className="sim-panel sim-pick-chosen" aria-label={judging ? '已选评委' : '已选参赛账号'}>
            <div className="sim-pick-head"><h3>已选 <b>{selected.length}</b> / {limit}</h3>
                <button type="button" className="sim-mini" disabled={!selected.some(p => !p.submittedAt)}
                    onClick={() => change(selected.filter(p => p.submittedAt))}>清空</button></div>
            {selected.length ? <div className="sim-tags">{selected.map(p => <button key={p.id} type="button" disabled={!!p.submittedAt}
                aria-label={(p.submittedAt ? '' : '移除 ') + (p.displayName || p.username) + (p.submittedAt ? ' · 已提交' : '')}
                onClick={() => change(selected.filter(x => x.id !== p.id))}>
                <span>{p.displayName || p.username}</span>{p.submittedAt ? <small>已提交</small> : <X size={12} aria-hidden="true"/>}</button>)}
            </div> : <p className="sim-hint">{judging ? '尚未选择评委。' : '在左侧搜索并点选账号，或批量粘贴用户名。'}</p>}
            <details className="sim-bulk">
                <summary><ClipboardList size={14} aria-hidden="true"/>批量粘贴用户名</summary>
                <textarea aria-label="批量粘贴用户名" rows={4} value={paste} onChange={e => setPaste(e.target.value)}
                    placeholder="每行一个用户名，也可用逗号或空格分隔，单次最多 100 个"/>
                <div className="sim-bulk-actions"><small>{splitUsernames(paste).length} 个用户名</small>
                    <button type="button" disabled={pasting || !paste.trim() || full} aria-busy={pasting} onClick={lookup}>
                        {pasting && <Spinner/>}按用户名添加</button></div>
                {report && <p role={report.error ? 'alert' : 'status'}>{report.error || summary}</p>}
            </details>
        </section>
    </div>;
}
