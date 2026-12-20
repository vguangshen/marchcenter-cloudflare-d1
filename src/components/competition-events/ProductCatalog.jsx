import React, { useMemo, useState } from 'react';
import { Bot, Check, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { Spinner } from './CompetitionWait';

const text = value => String(value || '').toLowerCase();

// Agents fold into their display group, as in the permission list: only the
// group rows show until one is expanded. A search opens every matching group.
export function catalogSections(cards, query) {
    const keyword = text(query).trim();
    const matches = (...values) => !keyword || values.some(value => text(value).includes(keyword));
    const products = [];
    const groups = new Map();
    for (const card of cards || []) {
        if (card.kind !== 'agent') {
            if (matches(card.title, card.category)) products.push(card);
            continue;
        }
        const title = card.agentGroupTitle || '智能体';
        if (!groups.has(title)) groups.set(title, { title, sort: Infinity, cards: [], all: 0 });
        const group = groups.get(title);
        group.all += 1;
        group.sort = Math.min(group.sort, Number.isFinite(card.agentGroupSort) ? card.agentGroupSort : 10000);
        if (matches(card.title, title, '智能体')) group.cards.push(card);
    }
    const agentGroups = [...groups.values()].filter(group => group.cards.length)
        .sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title, 'zh-CN'));
    return { products, agentGroups };
}

export default function ProductCatalog({ cards, query, modules, add }) {
    const [open, setOpen] = useState(() => new Set());
    const { products, agentGroups } = useMemo(() => catalogSections(cards, query), [cards, query]);
    const searching = !!query.trim();
    const full = modules.length >= 12;
    const chosen = new Set(modules.map(m => m.card.id));
    const item = (c, nested) => {
        const added = chosen.has(c.id);
        return <button key={c.id} className={nested ? 'sim-product-child' : undefined} disabled={added || full} onClick={() => add(c)}
            aria-label={(added ? '已添加 ' : '添加 ') + c.title}>
            <span>{c.title}{!nested && <small>{c.category}</small>}</span>{added ? <Check size={15}/> : <Plus size={15}/>}</button>;
    };
    const toggle = title => setOpen(current => {
        const next = new Set(current);
        if (next.has(title)) next.delete(title); else next.add(title);
        return next;
    });
    if (!cards) return <div className="sim-products"><p role="status" className="competition-event-empty"><Spinner/>正在加载产品…</p></div>;
    return <div className="sim-products">
        {products.map(c => item(c, false))}
        {agentGroups.length > 0 && <div className="sim-agent-section">
            <div className="sim-catalog-label">智能体<span>{agentGroups.reduce((sum, g) => sum + g.cards.length, 0)}</span></div>
            {agentGroups.map(group => {
                const expanded = searching || open.has(group.title);
                const picked = group.cards.filter(c => chosen.has(c.id)).length;
                return <div key={group.title} className="sim-agent-group">
                    <button className="sim-agent-group-head" aria-expanded={expanded} onClick={() => !searching && toggle(group.title)}>
                        <span className="sim-agent-icon" aria-hidden="true"><Bot size={13}/></span>
                        <span className="sim-agent-group-name" title={group.title}>{group.title}</span>
                        {picked > 0 && <span className="sim-agent-count is-picked">已选 {picked}</span>}
                        <span className="sim-agent-count">{searching ? group.cards.length + '/' + group.all : group.all}</span>
                        {expanded ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}
                    </button>
                    {expanded && <div className="sim-agent-children">{group.cards.map(c => item(c, true))}</div>}
                </div>;
            })}
        </div>}
        {!products.length && !agentGroups.length && <p className="competition-event-empty">没有找到匹配的产品</p>}
    </div>;
}
