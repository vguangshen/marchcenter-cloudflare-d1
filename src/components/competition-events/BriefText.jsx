import React from 'react';

/** 竞赛要求 or 注意事项 as paragraphs. **Text** between double asterisks is bold, as in the originals. */
export default function BriefText({ text, ...list }) {
    return <div {...list}>{text.split('\n').map((line, i) => <p key={i} role={list.role && 'listitem'}>
        {line.split(/\*\*(.+?)\*\*/).map((part, j) => j % 2 ? <strong key={j}>{part}</strong> : part)}
    </p>)}</div>;
}
