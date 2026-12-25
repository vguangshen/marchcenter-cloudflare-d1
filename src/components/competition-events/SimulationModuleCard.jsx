import React from 'react';
import { Trophy } from 'lucide-react';
import { SYSTEM_ICONS } from '../../constants/icons';
import { resolveLook } from '../../constants/simulationLook';
import CardStyleDecor from '../cards/CardStyleDecor';
import { fullTime, numerals } from './simulationText';

/** The icon of a resolved look: an image, or one of MCGo's own icons. */
export function LookIcon({ icon, url }) {
    if (url) return <img src={url} alt=""/>;
    const Icon = SYSTEM_ICONS[icon.slice(4)]?.icon || Trophy;
    return <Icon aria-hidden="true"/>;
}

// One module card of the race homepage. The editor shows the same card as its
// preview: without `open` the button is only drawn.
export default function ModuleCard({ item, index, open }) {
    const look = resolveLook(item.look, index);
    const full = item.product || '产品不可用';
    const text = full.length > 30 ? full.slice(0, 30) + '...' : full;
    const number = '模块' + numerals[index];
    const [Card, Title] = open ? ['article', 'h3'] : ['div', 'div'];
    const card = { role: open ? undefined : 'group', style: look.colors, 'aria-label': number + ' ' + item.title };
    const icon = <LookIcon icon={look.icon} url={look.iconUrl}/>;
    const times = <div className="sim-race-card-times">
        <div>开始时间：{fullTime(item.startsAt)}</div>
        <div>结束时间：{fullTime(item.endsAt)}</div>
    </div>;
    const enter = open ? <button type="button" className="sim-race-enter" data-module={item.id} onClick={() => open(item.id)}>进入模块</button>
        : <span className="sim-race-enter" aria-hidden="true">进入模块</span>;

    if (look.suite === 'mcgo') return <Card {...card}
        className={'sim-race-card is-mcgo contest-card-glass contest-card-surface--tinted contest-card-style--' + look.style}>
        <CardStyleDecor styleKey={look.style}/>
        <div className="sim-mcgo-head">
            <span className={'contest-card-logo sim-mcgo-logo' + (look.uploaded ? ' is-image' : '')}>{icon}</span>
            <span className="contest-card-status sim-mcgo-status">{number}</span>
        </div>
        <Title className="sim-race-card-title contest-card-title" title={item.title}>{item.title}</Title>
        <div className="sim-race-card-desc contest-card-desc" title={full}>{text}</div>
        <div className="sim-mcgo-times contest-card-desc">{times}</div>
        <div className="sim-mcgo-foot contest-card-footer">{enter}</div>
    </Card>;

    const title = <Title className="sim-race-card-title" title={item.title}>{item.title}</Title>;
    const classic = look.style === 'classic';
    return <Card {...card} className={'sim-race-card is-' + look.style}>
        {classic && <div className="sim-race-card-top">
            <div className="sim-race-card-index">{number}</div>
            {title}
        </div>}
        <div className="sim-race-card-body">
            <div className="sim-race-card-img">{icon}</div>
            {!classic && title}
            <div className="sim-race-card-desc" title={full}>{text}</div>
            {times}
            <div className="sim-race-card-action">{enter}</div>
        </div>
    </Card>;
}
