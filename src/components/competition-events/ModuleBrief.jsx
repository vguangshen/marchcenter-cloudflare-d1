import React from 'react';
import groups from './simulationBriefs.json';
import { DEFAULT_NOTES } from './simulationText';
import { beijingInstant } from './competitionEventDisplay';
import { confirmAction } from '../../utils/uiFeedback';

// The 竞赛要求 and 注意事项 that ship with QT100103 to QT100110, one pair for each module.
const originals = groups.flatMap(({ race, modules }) => modules.map(({ title, requirements, notes }) => ({
    race, title, instructions: requirements.join('\n'), notes: notes.join('\n')
})));
const blank = { instructions: '', notes: DEFAULT_NOTES };

/** 竞赛要求 and 注意事项 of a module: pick an original pair, then change it freely. */
export default function ModuleBrief({ item, change }) {
    const same = brief => brief.instructions === item.instructions && brief.notes === item.notes;
    const used = originals.findIndex(same);
    const value = used >= 0 ? String(used) : same(blank) ? 'blank' : 'own';
    const stated = Number(/竞赛时间：\s*(\d+)\s*分钟/.exec(item.instructions)?.[1]);
    const minutes = (beijingInstant(item.end) - beijingInstant(item.start)) / 60000;
    async function pick(event) {
        const chosen = event.target.value;
        const { instructions, notes } = chosen === 'blank' ? blank : originals[chosen];
        if (value === 'own' && !await confirmAction({ title: '替换已填写的内容',
            message: '所选内容将替换本模块现有的竞赛要求和注意事项。', confirmText: '替换' })) return;
        change({ instructions, notes });
    }
    return <>
        <label className="sim-span-6">竞赛要求与注意事项模板<select value={value} onChange={pick}>
            {value === 'own' && <option value="own" disabled>已自行修改</option>}
            <option value="blank">不使用原版（通用注意事项）</option>
            {groups.map(({ race }) => <optgroup key={race} label={race}>
                {originals.map((brief, i) => brief.race === race && <option key={i} value={i}>{brief.title}</option>)}
            </optgroup>)}
        </select></label>
        <label className="sim-span-3">竞赛要求<textarea aria-label="竞赛要求" rows={6} placeholder="开赛后选手可见，可填写竞赛内容、任务要求和提交方式" maxLength={3000}
            value={item.instructions} onChange={e => change({ instructions: e.target.value })}/></label>
        <label className="sim-span-3">注意事项<textarea aria-label="注意事项" rows={6} placeholder="选手进入赛场后即可查看，留空时显示通用注意事项" maxLength={3000}
            value={item.notes} onChange={e => change({ notes: e.target.value })}/></label>
        <small className="sim-span-6 sim-brief-hint">用 ** 包住的文字会加粗显示。
            {stated > 0 && minutes > 0 && stated !== minutes && <b> 竞赛要求中写的是 {stated} 分钟，本模块设定为 {Math.round(minutes)} 分钟，请核对。</b>}</small>
    </>;
}
