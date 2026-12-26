import React, { useId } from 'react';
import { beijingInstant, localTime } from './competitionEventDisplay';

export default function ModuleTime({ label, value, clockOffset, onChange }) {
    const id = useId();
    function shortcut(addHour) {
        const current = Date.now() + clockOffset;
        const selected = beijingInstant(value);
        const base = Number.isFinite(selected) ? selected : current;
        onChange(localTime(addHour ? base + 3600000 : current));
    }
    return <div className="sim-time-field">
        <div className="sim-time-heading">
            <label htmlFor={id}>{label}</label>
            <button type="button" aria-label={label + '设为现在'} onClick={() => shortcut(false)}>现在</button>
            <button type="button" aria-label={label + '增加1小时'} onClick={() => shortcut(true)}>+1小时</button>
        </div>
        <input id={id} type="datetime-local" value={value} onChange={e => onChange(e.target.value)}/>
    </div>;
}
