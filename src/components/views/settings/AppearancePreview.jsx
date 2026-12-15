import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Eye, Image, LayoutDashboard,
    Loader2, LogIn, Maximize2, Minimize2, Moon, Sun, SunMoon, X
} from 'lucide-react';
import { IMMERSIVE_WALLPAPERS } from '../../../constants/immersiveWallpapers';
import { THEMES } from '../../../constants/themes';
import { wallpaperContentUrl } from '../../../constants/config';
import { api } from '../../../utils/api';
import { patchUiThemeSettings } from '../../../utils/uiThemeSettings';
import { EFFECT_MODES, IMMERSIVE_OPTIONS, selectMode, wallpaperSelection } from './appearanceOptions';

const views = [
    ['dashboard', '工作台', LayoutDashboard],
    ['login', '登录页', LogIn],
    ['scene', '纯背景', Image]
];
const schemes = [['auto', '自动', SunMoon], ['light', '浅色', Sun], ['dark', '深色', Moon]];

// The preview gallery is read-only. Upload, sync and delete belong exclusively
// to WallpaperManager because they change the site's library immediately.
function WallpaperStrip({ draft, onSelect }) {
    const [items, setItems] = useState(null);
    const [error, setError] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        api.get('/wallpapers', { signal: controller.signal }).then(data => {
            if (!controller.signal.aborted) setItems(data.wallpapers || []);
        }, () => {
            if (!controller.signal.aborted) setError(true);
        });
        return () => controller.abort();
    }, []);
    if (error) return <p role="alert">图库读取失败，请稍后再试。</p>;
    if (!items) return <p role="status">正在读取图库…</p>;
    if (!items.length) return <p>图库暂无图片，请先在壁纸设置中同步或上传。</p>;
    const latest = items.find(item => item.source_type === 'bing');
    return (
        <div className="preview-strip preview-wallpapers">
            {[...(latest ? [{ ...latest, daily: true }] : []), ...items].map(item => {
                const mode = item.daily ? 'bing' : 'wallpaper';
                return (
                    <button key={mode + item.id} type="button" onClick={() => onSelect(wallpaperSelection(item, mode))}
                        aria-pressed={draft.backgroundMode === mode && draft.wallpaperId === Number(item.id)}>
                        <img src={wallpaperContentUrl(item.id, item.content_hash)} alt="" loading="lazy" />
                        <span>{item.daily ? 'Bing 每日' : item.title || '自定义壁纸'}</span>
                    </button>
                );
            })}
        </div>
    );
}

export default function AppearancePreview({ settings, onPreview, onSave, onExit }) {
    const dialog = useRef(null);
    const [view, setView] = useState('dashboard');
    const [expanded, setExpanded] = useState(true);
    const [minimized, setMinimized] = useState(false);
    const [mode, setMode] = useState(settings.effectMode);
    const [scene, setScene] = useState(() => selectMode('immersive', settings).immersive);
    const [color, setColor] = useState(settings.manualColor);
    const [wallpaper, setWallpaper] = useState(null);
    const [scheme, setScheme] = useState(settings.lightDark);
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(false);

    // Send only the chosen mode's fields and explicitly changed switches.
    // A local day/night override must not become the site default by accident.
    const changes = useMemo(() => {
        const patch = mode === settings.effectMode ? {} : selectMode(mode, settings);
        if (mode === 'color' && color !== settings.manualColor) patch.manualColor = color;
        if (mode === 'immersive' && scene !== settings.immersive) patch.immersive = scene;
        if (mode === 'wallpaper' && wallpaper) Object.assign(patch, wallpaper);
        if (scheme !== settings.lightDark) patch.lightDark = scheme;
        return patch;
    }, [settings, mode, color, scene, wallpaper, scheme]);
    const draft = useMemo(() => patchUiThemeSettings(settings, changes), [settings, changes]);
    const needsImage = mode === 'wallpaper' && !draft.wallpaperId;
    const current = {
        default: '赛场天际线',
        immersive: IMMERSIVE_OPTIONS.find(item => item.id === scene).label,
        color: THEMES[color].label,
        wallpaper: needsImage ? '选择壁纸' : draft.backgroundMode === 'bing' ? 'Bing 每日' : '自定义壁纸'
    }[mode];

    useLayoutEffect(() => {
        const element = dialog.current;
        const scroll = window.scrollY;
        const trigger = document.activeElement;
        if (element.showModal) element.showModal();
        else element.setAttribute('open', '');
        return () => {
            element.close?.();
            onPreview(null);
            requestAnimationFrame(() => {
                if (!trigger?.isConnected) return;
                trigger.focus({ preventScroll: true });
                window.scrollTo({ top: scroll, behavior: 'instant' });
            });
        };
    }, [onPreview]);
    useLayoutEffect(() => {
        onPreview({ settings: draft, view });
    }, [draft, view, onPreview]);
    useLayoutEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, [view]);
    useLayoutEffect(() => {
        if (minimized || !expanded) return;
        const active = dialog.current.querySelector('.preview-strip [aria-pressed="true"]');
        if (!active) return;
        if (document.activeElement?.closest('.preview-strip')) active.focus({ preventScroll: true });
        active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }, [expanded, minimized, scene, mode, wallpaper]);

    const step = delta => {
        const index = IMMERSIVE_OPTIONS.findIndex(item => item.id === scene);
        setScene(IMMERSIVE_OPTIONS[(index + delta + IMMERSIVE_OPTIONS.length) % IMMERSIVE_OPTIONS.length].id);
    };
    const handleKey = event => {
        if (saving || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            onExit();
        } else if (mode === 'immersive' && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
            event.preventDefault();
            step(event.key === 'ArrowRight' ? 1 : -1);
        }
    };
    const apply = async () => {
        if (saving || needsImage || !Object.keys(changes).length) return;
        setSaving(true);
        setFailed(false);
        try {
            if (await onSave(changes)) {
                onExit();
                return;
            }
        } catch { /* Keep the selection available for a retry. */ }
        setFailed(true);
        setSaving(false);
    };

    return createPortal(
        <dialog className="appearance-preview" data-minimized={minimized} ref={dialog} aria-label="外观预览" onKeyDown={handleKey}
            onCancel={event => { event.preventDefault(); if (!saving) onExit(); }}>
            <fieldset disabled={saving}>
                {expanded && (
                    <div className="preview-picker">
                        <div className="preview-mode-row">
                            <div className="preview-options" role="group" aria-label="预览背景">
                                {EFFECT_MODES.map(({ id, short, icon: Icon }) => (
                                    <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>
                                        <Icon size={15} aria-hidden="true" />{short}
                                    </button>
                                ))}
                            </div>
                            <small>仅自己可见 · 按 Esc 退出</small>
                        </div>
                        {mode === 'immersive' && (
                            <div className="preview-strip" role="group" aria-label="选择节日场景">
                                {IMMERSIVE_OPTIONS.map(item => (
                                    <button type="button" key={item.id} aria-pressed={scene === item.id} onClick={() => setScene(item.id)}>
                                        <img src={IMMERSIVE_WALLPAPERS[item.id]} alt="" />
                                        <span>{item.label}</span>
                                    </button>
                                ))}
                            </div>
                        )}
                        {mode === 'color' && (
                            <div className="preview-colors" role="group" aria-label="选择主色调">
                                {Object.entries(THEMES).map(([key, theme]) => (
                                    <button type="button" key={key} aria-label={theme.label} title={theme.label}
                                        aria-pressed={key === color} onClick={() => setColor(key)} style={{ backgroundColor: `rgb(${theme.rgb})` }}>
                                        {key === color && <Check size={15} />}
                                    </button>
                                ))}
                            </div>
                        )}
                        {mode === 'wallpaper' && <WallpaperStrip draft={draft} onSelect={setWallpaper} />}
                    </div>
                )}
                <div className="preview-toolbar">
                    <button type="button" className="preview-current" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                        <Eye size={17} />
                        <span>预览模式<strong aria-live="polite">{current}</strong></span>
                        {expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
                    </button>
                    <div className="preview-options preview-views" role="group" aria-label="预览页面">
                        {views.map(([key, label, Icon]) => (
                            <button key={key} type="button" aria-pressed={view === key} onClick={() => { setView(key); setExpanded(false); }}>
                                <Icon size={15} aria-hidden="true" />{label}
                            </button>
                        ))}
                    </div>
                    <div className="preview-options preview-scheme" role="group" aria-label="预览明暗模式">
                        {schemes.map(([key, label, Icon]) => (
                            <button key={key} type="button" title={label} aria-label={label} aria-pressed={scheme === key} onClick={() => setScheme(key)}>
                                <Icon size={16} />
                            </button>
                        ))}
                    </div>
                    <div className="preview-actions">
                        {!expanded && mode === 'immersive' && <>
                            <button type="button" className="preview-step" aria-label="上一个节日" onClick={() => step(-1)}><ChevronLeft size={16} /></button>
                            <button type="button" className="preview-step" aria-label="下一个节日" onClick={() => step(1)}><ChevronRight size={16} /></button>
                        </>}
                        <button type="button" className="preview-size" title={minimized ? '展开预览栏' : '收起预览栏'}
                            aria-label={minimized ? '展开预览栏' : '收起预览栏'} onClick={() => setMinimized(!minimized)}>
                            {minimized ? <Maximize2 size={17} /> : <Minimize2 size={17} />}
                        </button>
                        <button type="button" className="preview-close" title="退出预览 (Esc)" aria-label="退出预览" onClick={onExit}><X size={17} /></button>
                        <button type="button" className="preview-apply" disabled={needsImage || !Object.keys(changes).length} onClick={apply}>
                            {saving ? <Loader2 className="animate-spin" size={15} /> : <Check size={15} />}
                            {saving ? '保存中' : '应用到全站'}
                        </button>
                    </div>
                </div>
            </fieldset>
            {failed && <p role="alert">保存失败，已保留本次选择，请重试。</p>}
        </dialog>, document.body
    );
}
