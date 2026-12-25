import React, { useRef, useState } from 'react';
import { ChevronLeft, RotateCcw, Upload } from 'lucide-react';
import { SYSTEM_ICONS } from '../../constants/icons';
import { LOOK_ICON_BYTES, LOOK_SUITES, resolveLook, withStyle } from '../../constants/simulationLook';
import { LOGO_FILE_ACCEPT, prepareLogoDataUrl } from '../../utils/logoUpload';
import { beijingInstant } from './competitionEventDisplay';
import ModuleCard, { LookIcon } from './SimulationModuleCard';

const MCGO_ICONS = Object.entries(SYSTEM_ICONS).map(([key, { label }]) => ['sys:' + key, label]);

const cardItem = item => ({ title: item.title.trim() || '模块名称', product: item.card.title, look: item.look,
    startsAt: beijingInstant(item.start), endsAt: beijingInstant(item.end) });

/** 首页卡片: the icon, colour and style this module has on the race homepage, beside a live preview. */
export default function ModuleLook({ item, index, length, change, styleAll }) {
    const file = useRef(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const shown = resolveLook(item.look, index);
    const { uploaded } = shown;
    const suite = LOOK_SUITES.find(({ id }) => id === shown.suite);
    const icons = suite.icons ? suite.icons.map(icon => [icon, '图标 ' + Number(icon)]) : MCGO_ICONS;
    const preset = shown.tones.some(([tone]) => tone === shown.tone);
    const set = patch => { setError(''); change(look => ({ ...look, ...patch })); };
    const restyle = style => { setError(''); change(look => withStyle(look, style)); };
    async function upload(event) {
        const [chosen] = event.target.files;
        event.target.value = '';
        if (!chosen) return;
        setError('');
        setLoading(true);
        try {
            const icon = await prepareLogoDataUrl(chosen, { maxBytes: LOOK_ICON_BYTES, maxEdge: 192 });
            change(look => ({ ...look, icon }));
        } catch (e) { setError(e.message || '图片读取失败，请重新选择'); }
        finally { setLoading(false); }
    }
    return <details className="sim-look">
        <summary><span className="sim-look-swatch" style={{ background: shown.tone }}><LookIcon icon={shown.icon} url={uploaded || !shown.iconUrl ? shown.iconUrl : '/simulation/icons/icon-' + shown.icon + '.png'}/></span>
            首页卡片图标和样式<small>{suite.name} · {suite.styles.find(({ id }) => id === shown.style).name}{item.look ? '' : '（默认）'}</small></summary>
        <div className="sim-look-body">
            <div className="sim-look-options">
                <div className="sim-look-suites" role="group" aria-label="卡片风格">
                    {LOOK_SUITES.map(({ id, name, styles }) => <button type="button" key={id} aria-pressed={suite.id === id}
                        onClick={() => { if (suite.id !== id) restyle(styles[0].id); }}>{name}</button>)}
                </div>
                <div className="sim-look-row" role="group" aria-label="卡片样式"><b>样式</b>
                    <div className="sim-look-styles">
                        {suite.styles.map(({ id, name }) => <button type="button" key={id} aria-pressed={shown.style === id}
                            onClick={() => restyle(id)}>{name}</button>)}
                    </div>
                </div>
                <div className="sim-look-row" role="group" aria-label="卡片图标"><b>图标</b>
                    <div className="sim-look-icons">
                        {icons.map(([icon, name]) => <button type="button" key={icon} aria-label={name} title={name}
                            aria-pressed={shown.icon === icon} onClick={() => set({ icon })}>
                            <LookIcon icon={icon} url={suite.icons ? '/simulation/icons/icon-' + icon + '.png' : null}/></button>)}
                        <button type="button" className="sim-look-upload" aria-label="上传图标" title="上传自己的图标"
                            aria-pressed={uploaded} aria-busy={loading} disabled={loading} onClick={() => file.current.click()}>
                            {uploaded ? <img src={shown.iconUrl} alt=""/> : <Upload size={16}/>}</button>
                        <input ref={file} type="file" hidden accept={LOGO_FILE_ACCEPT} aria-label="选择图标文件" onChange={upload}/>
                    </div>
                </div>
                <div className="sim-look-row" role="group" aria-label="卡片颜色"><b>颜色</b>
                    <div className="sim-look-tones">
                        {shown.tones.map(([tone, name]) => <button type="button" key={tone} aria-label={name} title={name}
                            aria-pressed={shown.tone === tone} style={{ background: tone }} onClick={() => set({ tone })}/>)}
                        <label className={'sim-look-custom' + (preset ? '' : ' is-on')} title="自定义颜色">
                            <input type="color" aria-label="自定义颜色" value={shown.tone} onChange={e => set({ tone: e.target.value })}/></label>
                    </div>
                </div>
                {error && <p role="alert" className="sim-look-error">{error}</p>}
                <div className="sim-look-tools">
                    {length > 1 && <button type="button" onClick={() => styleAll(shown.style)}>样式用于全部模块</button>}
                    <button type="button" disabled={!item.look} onClick={() => { setError(''); change(() => undefined); }}>
                        <RotateCcw size={13} aria-hidden="true"/>恢复默认</button>
                    <small>上传支持 SVG、PNG、JPG、WebP，自动压缩</small>
                </div>
            </div>
            <div className="sim-look-preview"><ModuleCard item={cardItem(item)} index={index}/></div>
        </div>
    </details>;
}

/** The whole race homepage as players will see it, before anything is published. */
export function RaceHomePreview({ title, modules, back }) {
    return <div className="sim-body sim-home-preview">
        <div className="sim-titlebar"><small>选手进入比赛后看到的首页，按钮仅作展示</small>
            <button type="button" onClick={back}><ChevronLeft size={15} aria-hidden="true"/>返回编排</button></div>
        <div className="sim-race-stage">
            <div className="sim-race-logo"><div className="sim-race-heading">{title.trim() || '比赛名称'}</div></div>
            <div className="sim-race-modules">{modules.map((m, i) => <ModuleCard key={m.card.id} item={cardItem(m)} index={i}/>)}</div>
        </div>
    </div>;
}
