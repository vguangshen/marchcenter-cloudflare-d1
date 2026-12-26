import React, { useState } from 'react';
import { api } from '../../utils/api';
import { beijingInstant, dateLabel, localTime } from './competitionEventDisplay';
import ModuleTime from './ModuleTime';

const STEP = 5 * 60000;
// The platform is asked once per player, so a large roster goes in parts.
const PART = 20;

/** Gives a published module a later end, in MCGo and on its platform. */
export default function ModuleExtend({ root, module, players, clockOffset, busy, run, reload, done, close }) {
    const [end, setEnd] = useState(() => localTime(
        Math.ceil((Math.max(Date.now() + clockOffset, module.endsAt) + 30 * 60000) / STEP) * STEP));
    const [chosen, setChosen] = useState(() => new Set(players.map(p => p.id)));
    const [failed, setFailed] = useState([]);
    const endsAt = beijingInstant(end);
    const issue = !Number.isFinite(endsAt) ? '请填写新的结束时间'
        : endsAt <= Date.now() + clockOffset ? '新的结束时间须晚于现在'
            : endsAt < module.endsAt ? '新的结束时间不能早于原来的 ' + dateLabel(module.endsAt)
                : endsAt - module.startsAt > 7 * 86400000 ? '模块总时长不能超过 7 天'
                    : !module.agent && !chosen.size ? '请至少选择一名选手' : '';
    const toggle = id => setChosen(old => {
        const next = new Set(old);
        if (!next.delete(id)) next.add(id);
        return next;
    });
    async function save() {
        const ids = module.agent ? [] : players.filter(p => chosen.has(p.id)).map(p => p.id);
        const problems = [];
        let unstarted = false;
        for (let i = 0; i === 0 || i < ids.length; i += PART) {
            const part = ids.slice(i, i + PART);
            try {
                const result = await api.post(root + '/' + module.id + '/extend', { endsAt, players: part }, { retry: 0, timeoutMs: 100000 });
                problems.push(...result.failed);
                unstarted ||= !!result.unstarted;
            } catch (e) {
                // Nothing went through before the first part did; later parts are listed for the retry.
                if (!i && !failed.length) throw e;
                problems.push(...part.map(id => ({ id, message: e.message })));
            }
        }
        // What is left is selected, so pressing the button again only repeats those players.
        setFailed(problems);
        if (problems.length) setChosen(new Set(problems.map(p => p.id)));
        else done('「' + module.title + '」已延长到 ' + dateLabel(endsAt) + '。'
            + (unstarted ? '产品从第一位选手进入时才开始计时，如果到时时间不够，请在有人进入后再延长一次。' : ''));
        await reload();
    }
    // After a failure the time stays: a later one would reach only the players still selected.
    const retrying = failed.length > 0;
    const name = id => players.find(p => p.id === id)?.username || '选手 ' + id;
    return <form className="sim-extend" aria-label={'延长 ' + module.title} onSubmit={e => { e.preventDefault(); if (!issue) run(save, '正在延长时间…'); }}>
        {retrying ? <b>新的结束时间：{dateLabel(endsAt)}</b>
            : <ModuleTime label="新的结束时间" value={end} clockOffset={clockOffset} onChange={setEnd}/>}
        <small>{module.agent ? '智能体平台不单独计时，延长后选手可继续从赛场进入，成绩按新的结束时间确定。'
            : '赛场入口和所选选手在产品里的剩余时间会一起延长。已经到时或交卷的选手会重新开放作答，不需要重做的请取消勾选。'}</small>
        {!module.agent && !retrying && <details><summary>延长的选手 {chosen.size} / {players.length}</summary>
            <div className="sim-actions">
                <button type="button" onClick={() => setChosen(new Set(players.map(p => p.id)))}>全选</button>
                <button type="button" onClick={() => setChosen(new Set())}>全不选</button>
            </div>
            <div className="sim-extend-players">{players.map(p => <label key={p.id}>
                <input type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p.id)}/>{p.username}</label>)}</div>
        </details>}
        {retrying && <p role="alert">赛场已延长，但以下选手在产品里没有延长成功，可再次点击重试：
            {failed.map(p => name(p.id) + '（' + p.message + '）').join('、')}</p>}
        <div className="sim-actions">
            <button className="primary" disabled={busy || !!issue}>{retrying ? '重试未成功的选手' : '确认延长'}</button>
            <button type="button" disabled={busy} onClick={close}>取消</button>
            {issue && <small role="status">{issue}</small>}
        </div>
    </form>;
}
