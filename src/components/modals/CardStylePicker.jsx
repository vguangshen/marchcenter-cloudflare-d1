import React from 'react';
import { CheckCircle2 } from 'lucide-react';
import { THEMES } from '../../constants/themes';
import { CARD_STYLES, normalizeCardStyle } from '../../constants/cardStyles';

/**
 * The 卡片样式 chooser at the bottom of the competition editor. Every option
 * is a small live card drawn with the same classes as the real one, in the
 * card's current colour, title and description, over a bit of wallpaper so
 * the glass and neon looks read the way they do on the dashboard.
 */
export default function CardStylePicker({ value, onChange, color, title, description }) {
    const selected = normalizeCardStyle(value);
    const theme = THEMES[color] || THEMES.blue;
    const surface = color === 'transparent' ? 'transparent' : color === 'white' ? 'white' : 'tinted';
    const selectedStyle = CARD_STYLES.find(style => style.key === selected);

    return (
        <section aria-labelledby="card-style-picker-title" className="card-style-picker">
            <div className="mb-3 flex items-baseline justify-between gap-3">
                <h4 id="card-style-picker-title" className="text-xs font-bold uppercase tracking-wider text-slate-400">卡片样式</h4>
                <span className="truncate text-[11px] font-semibold text-slate-400">{selectedStyle.label} · {selectedStyle.description}</span>
            </div>
            <div role="radiogroup" aria-labelledby="card-style-picker-title" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {CARD_STYLES.map(style => {
                    const active = style.key === selected;
                    return (
                        <button key={style.key} type="button" role="radio" aria-checked={active}
                            onClick={() => onChange(style.key)}
                            className="card-style-option" data-active={active || undefined}>
                            <span className="card-style-option__stage" aria-hidden="true">
                                <span className={`card-style-preview contest-card-glass contest-card-surface--${surface} contest-card-style--${style.key}`}
                                    style={{ '--contest-theme-rgb': theme.rgb }}>
                                    <span className="card-style-preview__top">
                                        <span className={`card-style-preview__logo bg-gradient-to-br ${theme.gradient}`} />
                                        <span className={`contest-card-status card-style-preview__status border ${theme.soft}`}>长期开放</span>
                                    </span>
                                    <span className="contest-card-title card-style-preview__title text-slate-800 dark:text-slate-100">{title?.trim() || '竞赛名称'}</span>
                                    <span className="contest-card-desc card-style-preview__desc text-slate-500 dark:text-slate-400">{description?.trim() || '卡片简介'}</span>
                                    <span className="contest-card-footer card-style-preview__footer border-t border-slate-100 dark:border-slate-700/50">
                                        <span className="card-style-preview__pill card-style-preview__pill--guide" />
                                        <span className="card-style-preview__pill card-style-preview__pill--role" />
                                    </span>
                                </span>
                            </span>
                            <span className="card-style-option__label">
                                {style.label}
                                {active && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                            </span>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}
