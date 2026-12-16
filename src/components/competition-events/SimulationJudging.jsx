import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardCheck, X } from 'lucide-react';
import { api } from '../../utils/api';
import { dateLabel } from './competitionEventDisplay';
import { confirmAction } from '../../utils/uiFeedback';

function Sheet({ task, root, Overlay, close, refresh, offset }) {
    const [sheet, setSheet] = useState(null);
    const [values, setValues] = useState({});
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState(false);
    const url = root + '/' + task.id + '/judging';
    useEffect(() => {
        const controller = new AbortController();
        const delay = task.opensAt - Date.now() - offset;
        if (delay > 2147483000) return;
        const timer = setTimeout(() => {
            api.get(url, { signal: controller.signal, retry: 0 })
                .then(data => { if (!controller.signal.aborted) setSheet(data); })
                .catch(e => { if (!controller.signal.aborted) setError(e.message); });
        }, Math.max(0, delay + 250));
        return () => { clearTimeout(timer); controller.abort(); };
    }, [url, task.opensAt, offset]);
    const valid = value => /^\d+(\.\d{1,3})?$/.test(value) && Number(value) <= sheet.fullScore;
    const count = sheet?.players.filter(p => valid(values[p.id])).length || 0;
    async function exit() {
        if (busy) return;
        if (done || !Object.keys(values).length || await confirmAction({ title: '退出评分', message: '尚未提交的分数会丢失。', confirmText: '放弃并退出' })) close();
    }
    async function submit() {
        setBusy(true);
        try {
            if (!await confirmAction({ title: '确认提交评分', message: '提交后无法修改。请确认已核对全部选手的分数。', confirmText: '确认提交' })) return;
            await api.post(url, { scores: sheet.players.map(p => ({ id: p.id, score: Number(values[p.id]) })) }, { retry: 0 });
            setDone(true);
            setError('');
            void refresh();
        } catch (e) { setError(e.message); }
        finally { setBusy(false); }
    }
    return <Overlay title="模拟比赛评分" close={exit}>
        <div className="sim-body sim-board">
            <section className="sim-rank-title">
                <div><h3><ClipboardCheck size={18}/>评委评分 · {task.race}</h3><h2>{task.title}</h2>
                    {task.displayName && <p className="sim-note">{task.displayName}</p>}
                    {sheet && <span>满分 {sheet.fullScore} 分 · 折算后计入 {sheet.points} 分</span>}</div>
                {sheet && <div><b>{count} / {sheet.players.length}</b><div>已评分选手</div></div>}
            </section>
            {error && <p role="alert">{error}</p>}
            {done ? <div className="sim-empty"><h2>评分已提交</h2><p>全部评委提交后，平均分将自动计入总榜。</p>
                <button className="primary" onClick={close}>返回产品列表</button></div> : sheet ? <>
                {sheet.instructions && <div className="sim-panel"><h3>模块任务</h3><p style={{ whiteSpace: 'pre-wrap' }}>{sheet.instructions}</p></div>}
                <p className="sim-note">仅列出已入场选手。请根据比赛表现填写原始分，可保留三位小数。提交后无法修改。</p>
                <div className="sim-panel">{sheet.players.map((p,i) => <label className="sim-grade" key={p.id}>
                    <span className="sim-number">{i+1}</span><strong>{p.username}</strong>
                    <input aria-label={p.username + ' 的评分'} inputMode="decimal" placeholder="请输入分数" disabled={busy}
                        aria-invalid={!!values[p.id] && !valid(values[p.id])} value={values[p.id] ?? ''}
                        onChange={e => setValues({ ...values, [p.id]: e.target.value })}/>
                    <span>/ {sheet.fullScore}</span>
                </label>)}
                {!sheet.players.length && <p>暂无已入场选手</p>}</div>
            </> : !error && <p>{task.opensAt > Date.now()+offset ? '模块结束后开放评分 · 北京时间 ' + dateLabel(task.opensAt) : '正在读取评分表…'}</p>}
        </div>
        {!done && <footer className="sim-line"><button disabled={busy} onClick={exit}>稍后评分</button>
            <button className="primary" disabled={busy || !count || count !== sheet?.players.length} onClick={submit}>提交评分</button></footer>}
    </Overlay>;
}

export default function SimulationJudging({ tasks, root, Overlay, refresh, hidden, offset }) {
    const [active, setActive] = useState(null);
    const [dismissed, setDismissed] = useState([]);
    const ready = t => t.opensAt <= Date.now() + offset;
    const key = t => t.id + (ready(t) ? '-ready' : '-waiting');
    const next = tasks.find(t => !dismissed.includes(key(t)));
    function open(task) {
        setDismissed(old => [...old, key(task)]);
        setActive(task);
    }
    if (hidden) return null;
    return <>
        {tasks.length > 0 && <details className="sim-history"><summary><ClipboardCheck size={17}/>我的评分任务 · {tasks.length} 项</summary>
            {tasks.map(t => <button key={t.id} onClick={() => open(t)}><b>{t.race} · {t.title}</b>
                <span>{ready(t) ? '去评分 →' : dateLabel(t.opensAt) + ' 开放'}</span></button>)}</details>}
        {active ? <Sheet root={root} Overlay={Overlay} task={tasks.find(t => t.id === active.id) || active} refresh={refresh}
            offset={offset} close={() => { setActive(null); void refresh(); }}/> : next && createPortal(
            <aside className="sim-invite" role="status">
                <button aria-label="稍后处理评分邀请" onClick={() => setDismissed(tasks.map(key))}><X size={17}/></button>
                <strong><ClipboardCheck size={19}/>模拟比赛评分邀请</strong>
                <h3>{next.race}</h3><p>{next.title} · {ready(next) ? next.entered + ' 人待评分' : dateLabel(next.opensAt) + ' 开放'}</p>
                <button onClick={() => open(next)}>{ready(next) ? '立即评分' : '查看评分安排'} →</button>
            </aside>, document.body)}
    </>;
}
