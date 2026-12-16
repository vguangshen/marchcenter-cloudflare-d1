import { Spinner } from './CompetitionWait';
import React, { useEffect, useState } from 'react';
import { Check, Search, Users } from 'lucide-react';
import { api } from '../../utils/api';

export default function PlayerPicker({ root, selected, change, judging = false, excluded = [] }) {
    const limit = judging ? 10 : 100;
    const [query, setQuery] = useState('');
    const [players, setPlayers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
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
    const roles = { admin: '管理员', teacher: '教师', student: '学生', super_admin: '超级管理员' };
    return <div className="sim-panel">
        <div className="sim-line"><h3><Users size={18}/> {judging ? '邀请评委' : '邀请参赛账号'}</h3><b>已选 {selected.length} / {limit}</b></div>
        <div className="sim-tags">{selected.map(p => <button key={p.id} disabled={!!p.submittedAt} onClick={() => change(selected.filter(x => x.id !== p.id))}>{p.displayName || p.username}{p.submittedAt ? ' · 已提交' : ' ×'}</button>)}</div>
        <label className="sim-search"><Search size={17}/><input placeholder="搜索 MCGo 用户名" value={query} maxLength={100} onChange={e => setQuery(e.target.value)} /></label>
        {loading ? <p className="competition-event-empty" role="status"><Spinner/>正在读取账号…</p> : error && <p role="alert">{error}</p>}
        <div className="sim-players" aria-busy={loading}>{!loading && players.filter(p => !excluded.includes(p.username)).map(p => {
            const checked = selected.some(x => x.id === p.id);
            return <button key={p.id} aria-pressed={checked} disabled={selected.some(x => x.id === p.id && x.submittedAt) || (!checked && selected.length >= limit)}
                onClick={() => change(checked ? selected.filter(x => x.id !== p.id) : [...selected, p])}>
                {checked && <Check size={16}/>} {p.username}<small>{roles[p.role] || '学生'}</small></button>;
        })}</div>
        <small>最多显示 50 个匹配账号。{judging ? '本场选手不可担任评委。已有评分后，只可等额替换未提交者。' : '受邀人以选手身份进入比赛专用班级，原有产品开放时段仍生效。'}</small>
    </div>;
}
