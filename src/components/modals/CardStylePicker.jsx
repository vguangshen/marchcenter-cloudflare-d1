import React, { useId, useLayoutEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { THEMES } from '../../constants/themes';
import { CARD_STYLES, normalizeCardStyle } from '../../constants/cardStyles';
import { useSnapCarousel } from '../../hooks/useSnapCarousel';

function CardPreview({ styleKey, theme, surface, title, description }) {
    return (
        <span className={`card-style-preview contest-card-glass contest-card-surface--${surface} contest-card-style--${styleKey}`}
            style={{ '--contest-theme-rgb': theme.rgb }}>
            <span className="card-style-preview__top">
                <span className={`card-style-preview__logo bg-gradient-to-br ${theme.gradient}`} />
                <span className={`contest-card-status card-style-preview__status border ${theme.soft}`}>长期开放</span>
            </span>
            <span className="contest-card-title card-style-preview__title text-slate-800 dark:text-slate-100">{title?.trim() || '竞赛名称'}</span>
            <span className="contest-card-desc card-style-preview__desc text-slate-500 dark:text-slate-400">{description?.trim() || '卡片简介'}</span>
            <span className="contest-card-footer card-style-preview__footer border-t border-slate-100 dark:border-slate-700/50">
                <span className="card-style-preview__chip card-style-preview__chip--guide">攻略</span>
                <span className="card-style-preview__roles">
                    <span className="card-style-preview__chip card-style-preview__chip--teacher">教师端</span>
                    <span className="card-style-preview__chip card-style-preview__chip--student">学生端</span>
                </span>
            </span>
        </span>
    );
}

/**
 * The 卡片样式 chooser at the bottom of the competition editor, laid out like
 * the 主题色 carousel: swipe or drag a card into the middle, or use the arrows
 * and the style dots. Each slide is a live card in this card's colour, title
 * and description over a patch of wallpaper.
 */
export default function CardStylePicker({ value, onChange, color, title, description }) {
    const selected = normalizeCardStyle(value);
    const theme = THEMES[color] || THEMES.blue;
    const surface = color === 'transparent' ? 'transparent' : color === 'white' ? 'white' : 'tinted';
    const headingId = useId();
    const wanted = useRef(selected);
    const selectedStyle = CARD_STYLES.find(style => style.key === selected);

    const choose = key => {
        wanted.current = key;
        centerOn(key, true);
        if (key !== selected) onChange(key);
    };

    const { viewportRef, centerOn, viewportProps } = useSnapCarousel({ wantedRef: wanted, onChoose: choose });

    // Follow the value when the editor opens on another card.
    useLayoutEffect(() => {
        wanted.current = selected;
        centerOn(selected);
    }, [centerOn, selected]);

    const index = CARD_STYLES.findIndex(style => style.key === selected);
    const move = (direction, focusSlide = false) => {
        const next = CARD_STYLES[index + direction]?.key;
        if (!next) return;
        choose(next);
        if (focusSlide) viewportRef.current?.querySelector(`[data-carousel-key="${next}"]`)?.focus({ preventScroll: true });
    };

    const handleKeyDown = event => {
        if (event.altKey || event.metaKey || event.ctrlKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
        event.preventDefault();
        move(event.key === 'ArrowLeft' ? -1 : 1, event.target.classList.contains('theme-carousel-slide'));
    };

    return (
        <section className="theme-carousel card-style-carousel" aria-labelledby={headingId} onKeyDown={handleKeyDown}
            style={{ '--system-accent-rgb': theme.rgb }}>
            <div className="theme-carousel-heading">
                <div>
                    <h3 id={headingId}>卡片样式</h3>
                    <p>横向滑动挑选，保存后生效</p>
                </div>
                <span className="theme-carousel-status" aria-live="polite">{selectedStyle.description}</span>
            </div>
            <div className="theme-carousel-viewport" {...viewportProps}>
                <div className="theme-carousel-rail">
                    {CARD_STYLES.map(style => (
                        <button
                            key={style.key}
                            type="button"
                            className={`theme-carousel-slide card-style-slide${selected === style.key ? ' is-active' : ''}`}
                            data-carousel-key={style.key}
                            aria-pressed={selected === style.key}
                            aria-label={`${style.label}：${style.description}`}
                            tabIndex={selected === style.key ? 0 : -1}
                            onClick={() => choose(style.key)}
                        >
                            <span className="card-style-slide__stage" aria-hidden="true">
                                <CardPreview styleKey={style.key} theme={theme} surface={surface} title={title} description={description} />
                            </span>
                            <span className="theme-carousel-card-label">{style.label}</span>
                        </button>
                    ))}
                </div>
            </div>
            <div className="theme-carousel-controls">
                <button type="button" className="theme-carousel-arrow" aria-label="上一种卡片样式" disabled={index <= 0} onClick={() => move(-1)}>
                    <ChevronLeft aria-hidden="true" />
                </button>
                <div className="theme-carousel-swatches" role="group" aria-label="卡片样式选项">
                    {CARD_STYLES.map(style => (
                        <button
                            key={style.key}
                            type="button"
                            className={`theme-carousel-swatch card-style-swatch card-style-swatch--${style.key}${selected === style.key ? ' is-active' : ''}`}
                            aria-label={`选择${style.label}样式`}
                            aria-pressed={selected === style.key}
                            title={style.label}
                            onClick={() => choose(style.key)}
                        />
                    ))}
                </div>
                <button type="button" className="theme-carousel-arrow" aria-label="下一种卡片样式" disabled={index >= CARD_STYLES.length - 1} onClick={() => move(1)}>
                    <ChevronRight aria-hidden="true" />
                </button>
            </div>
        </section>
    );
}
