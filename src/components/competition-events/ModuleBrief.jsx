import React, { useState } from 'react';
import groups from './simulationBriefs.json';
import { DEFAULT_NOTES } from './simulationText';
import { beijingInstant } from './competitionEventDisplay';
import { confirmAction } from '../../utils/uiFeedback';

const TASK = /^\*\*(?:任务\s*\d|\d+\.)/;
const plain = line => line.replaceAll('**', '');
// A module may state two parts: 90分钟 for the writing and 10分钟 for the talk.
const durations = line => [...line.matchAll(/(\d+)\s*分钟/g)].map(match => Number(match[1]));

// The original 竞赛要求 and 注意事项 of each module. The first part is the whole
// module, the others are its single tasks: a race module may stand for only one.
const races = groups.map(({ race, modules }) => ({ race, modules: modules.map(({ title, requirements, notes }) => {
    const parts = [{ name: '整个模块（全部任务）', lines: requirements }];
    let task;
    for (const line of requirements) {
        if (TASK.test(line)) parts.push(task = { name: plain(line), lines: [] });
        // The closing remark on downloads speaks of all tasks together.
        if (!line.startsWith('竞赛平台提供了')) task?.lines.push(line);
    }
    return { label: `${title} · ${durations(requirements[0]).join('+')} 分钟`,
        parts: parts.map(({ name, lines }) => ({ name, instructions: lines.join('\n'), notes: notes.join('\n') })) };
}) }));
const blank = { instructions: '', notes: DEFAULT_NOTES };

/** 竞赛要求 and 注意事项 of a module: pick the race, module and task of an original, then change it freely. */
export default function ModuleBrief({ item, change }) {
    const same = brief => brief.instructions === item.instructions && brief.notes === item.notes;
    let used;
    races.forEach(({ modules }, race) => modules.forEach(({ parts }, module) => {
        const part = parts.findIndex(same);
        if (part >= 0) used = { race, module, part };
    }));
    // A race chosen before its module; the texts change once the module is chosen.
    const [open, setOpen] = useState(null);
    const race = open ?? used?.race;
    const module = race === used?.race ? used?.module : undefined;
    const own = !used && !same(blank);
    const value = race ?? (own ? 'own' : 'blank');
    const stated = durations(/竞赛时间：.*/.exec(item.instructions)?.[0] || '').reduce((sum, part) => sum + part, 0);
    const minutes = (beijingInstant(item.end) - beijingInstant(item.start)) / 60000;
    async function apply({ instructions, notes }) {
        if (own && !await confirmAction({ title: '替换已填写的内容',
            message: '所选内容将替换本模块现有的竞赛要求和注意事项。', confirmText: '替换' })) return;
        change({ instructions, notes });
        setOpen(null);
    }
    function pickRace(event) {
        if (event.target.value === 'blank') apply(blank);
        else setOpen(Number(event.target.value));
    }
    return <>
        <label className="sim-span-2">原版赛项<select value={value} onChange={pickRace}>
            {value === 'own' && <option value="own" disabled>已自行修改</option>}
            <option value="blank">不使用原版（通用注意事项）</option>
            {races.map((entry, i) => <option key={i} value={i}>{entry.race}</option>)}
        </select></label>
        <label className="sim-span-2">原版模块<select value={module ?? ''} disabled={race === undefined}
            onChange={e => apply(races[race].modules[e.target.value].parts[0])}>
            <option value="" disabled>{race === undefined ? '先选择赛项' : '请选择模块'}</option>
            {races[race]?.modules.map((entry, i) => <option key={i} value={i}>{entry.label}</option>)}
        </select></label>
        <label className="sim-span-2">要求范围<select value={module === undefined ? '' : used.part} disabled={module === undefined}
            onChange={e => apply(races[race].modules[module].parts[e.target.value])}>
            {module === undefined ? <option value="">先选择模块</option>
                : races[race].modules[module].parts.map((entry, i) => <option key={i} value={i}>{entry.name}</option>)}
        </select></label>
        <label className="sim-span-3">竞赛要求<textarea aria-label="竞赛要求" rows={6} placeholder="开赛后选手可见，可填写竞赛内容、任务要求和提交方式" maxLength={3000}
            value={item.instructions} onChange={e => change({ instructions: e.target.value })}/></label>
        <label className="sim-span-3">注意事项<textarea aria-label="注意事项" rows={6} placeholder="选手进入赛场后即可查看，留空时显示通用注意事项" maxLength={3000}
            value={item.notes} onChange={e => change({ notes: e.target.value })}/></label>
        <small className="sim-span-6 sim-brief-hint">用 ** 包住的文字会加粗显示。
            {stated > 0 && minutes > 0 && stated !== minutes && <b> 竞赛要求中写的是 {stated} 分钟，本模块设定为 {Math.round(minutes)} 分钟，请核对。</b>}</small>
    </>;
}
