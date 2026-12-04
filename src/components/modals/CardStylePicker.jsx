import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
    BookOpen, CheckCircle2, ChevronLeft, ChevronRight, GraduationCap, Sparkles, Target, Trophy, UserRound, Zap
} from 'lucide-react';
import { THEMES } from '../../constants/themes';
import { SYSTEM_ICONS } from '../../constants/icons';
import { CARD_STYLES, normalizeCardStyle } from '../../constants/cardStyles';
import { useSnapCarousel } from '../../hooks/useSnapCarousel';
import CardStyleDecor from '../cards/CardStyleDecor';

// Platforms whose cards show the 教师端 / 学生端 buttons (as in ContestCard).
const ROLE_LOGIN_METHODS = new Set([
    'java', 'net', 'marketing', 'commerce',
    'managementAccounting', 'crossBorderCommerce', 'enterpriseManagement', 'paasV2'
]);

function CardIcon({ card, theme }) {
    const onWhite = card.logoBackground === 'white';
    const className = `w-7 h-7 drop-shadow-md ${onWhite ? 'text-slate-700' : 'text-white'}`;
    const style = onWhite ? { color: `rgb(${theme.rgb})` } : undefined;
    const icon = card.customIcon || '';
    if (icon.startsWith('sys:')) {
        const Icon = SYSTEM_ICONS[icon.split(':')[1]]?.icon || Sparkles;
        return <Icon className={className} style={style} />;
    }
    if (icon.startsWith('http') || icon.startsWith('data:')) {
        return <img src={icon} alt="" draggable={false} className="block h-full w-full object-contain p-1" />;
    }
    const Icon = { A类竞赛: Trophy, B类竞赛: Target, 实训平台: Zap }[card.category] || BookOpen;
    return <Icon className={className} style={style} />;
}

const CARD_WIDTH = 280;

/**
 * Scale and fade each card by its distance from the middle, so cards grow
 * and shrink continuously as they move (like an app switcher).
 */
function updateSlideFocus(viewport) {
    if (!viewport) return;
    const bounds = viewport.getBoundingClientRect();
    const middle = bounds.left + bounds.width / 2;
    for (const slide of viewport.querySelectorAll('.card-style-slide')) {
        const rect = slide.getBoundingClientRect();
        const distance = Math.abs(rect.left + rect.width / 2 - middle) / (slide.offsetWidth || 1);
        slide.style.setProperty('--focus', Math.max(0, 1 - distance).toFixed(4));
    }
}

/**
 * The width competition cards have on the dashboard right now: 280px, or
 * narrower when the grid's columns are. Cards are always 230px tall.
 */
function readDashboardCardWidth() {
    const shell = document.querySelector('.competition-flow-card .contest-card-shell');
    const width = shell?.getBoundingClientRect().width;
    return width > 0 ? Math.min(CARD_WIDTH, Math.round(width)) : CARD_WIDTH;
}

function useDashboardCardWidth() {
    const [width, setWidth] = useState(readDashboardCardWidth);
    useEffect(() => {
        const update = () => setWidth(readDashboardCardWidth());
        window.addEventListener('resize', update);
        return () => window.removeEventListener('resize', update);
    }, []);
    return width;
}

/**
 * The card as the dashboard draws it, at its real size and with
 * the same classes as ContestCard, so the chosen style looks exactly as it
 * will on the dashboard. It shows the form's icon, colours, text, status
 * and the platform's entry buttons.
 */
function CardPreview({ card, styleKey, width }) {
    const theme = THEMES[card.color] || THEMES.blue;
    const logoTheme = THEMES[card.logoBackground] || null;
    const surface = card.color === 'transparent' ? 'transparent' : card.color === 'white' ? 'white' : 'tinted';
    const description = card.description?.trim();
    return (
        <span className="card-style-preview relative block h-[230px] shrink-0" style={{ width }}>
            <span style={{ '--contest-theme-rgb': theme.rgb }}
                className={`relative flex h-full flex-col rounded-3xl contest-card-glass contest-card-surface--${surface} contest-card-style--${styleKey} overflow-visible`}>
                <CardStyleDecor styleKey={styleKey} />
                <span className="flex flex-grow flex-col p-5">
                    <span className="relative z-10 mb-4 flex items-start justify-between">
                        <span className={`contest-card-logo relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl
                            ${card.logoBackground === 'white' ? 'border border-slate-200/80 bg-white shadow-md shadow-slate-300/30' : logoTheme ? `bg-gradient-to-br shadow-md ${logoTheme.gradient}` : 'bg-transparent shadow-none'}`}>
                            <CardIcon card={card} theme={theme} />
                        </span>
                        <span className={`contest-card-status rounded-lg border px-2.5 py-1 text-[10px] font-bold ${theme.soft}`}>
                            <CheckCircle2 className="mr-1 h-3 w-3" /> {card.statusText || '长期开放'}
                        </span>
                    </span>
                    <span className="relative z-10 block h-[60px] flex-none overflow-hidden">
                        <span className="contest-card-title mb-1 line-clamp-2 text-base font-black leading-5 text-slate-800 dark:text-slate-100">
                            {card.title?.trim() || '竞赛名称'}
                        </span>
                        {description && (
                            <span className="contest-card-desc line-clamp-2 text-xs font-medium leading-4 text-slate-500 dark:text-slate-400">{description}</span>
                        )}
                    </span>
                    <span className="contest-card-footer relative z-10 mt-auto flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-700/50">
                        <span className="contest-card-action contest-card-action--guide-default flex h-7 w-[58px] shrink-0 items-center justify-center whitespace-nowrap rounded border border-indigo-100 bg-indigo-50 px-2 text-[10px] font-bold text-indigo-600">
                            <Sparkles className="mr-1 h-3 w-3 shrink-0" />攻略
                        </span>
                        {ROLE_LOGIN_METHODS.has(card.ssoMethod) && (
                            <span className="ml-auto flex items-center justify-end gap-1.5">
                                <span className="flex h-7 w-[72px] items-center justify-center gap-1 rounded-xl border border-blue-200 bg-blue-50/95 text-[10px] font-bold text-blue-700 shadow-sm shadow-blue-100/60">
                                    <GraduationCap className="h-3 w-3" />教师端
                                </span>
                                <span className="flex h-7 w-[72px] items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50/90 text-[10px] font-bold text-emerald-700 shadow-sm">
                                    <UserRound className="h-3 w-3" />学生端
                                </span>
                            </span>
                        )}
                    </span>
                </span>
            </span>
        </span>
    );
}

/**
 * The 卡片样式 chooser at the bottom of the competition editor, laid out like
 * the 主题色 carousel: swipe or drag a card into the middle, or use the arrows
 * and the style dots. Each slide shows this card, at full size, in a style.
 */
export default function CardStylePicker({ value, onChange, card }) {
    const selected = normalizeCardStyle(value);
    const theme = THEMES[card.color] || THEMES.blue;
    const headingId = useId();
    const wanted = useRef(selected);
    const selectedStyle = CARD_STYLES.find(style => style.key === selected);
    const cardWidth = useDashboardCardWidth();

    const choose = key => {
        wanted.current = key;
        centerOn(key, true);
        if (key !== selected) onChange(key);
    };

    const { viewportRef, centerOn, viewportProps } = useSnapCarousel({ wantedRef: wanted, onChoose: choose, onFrame: updateSlideFocus });

    // Follow the value when the editor opens on another card.
    useLayoutEffect(() => {
        wanted.current = selected;
        centerOn(selected);
    }, [centerOn, selected]);

    // Glides and drags update the cards as they move (onFrame above); this
    // follows swipes, wheel scrolling, snapping and resizing.
    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        const update = () => updateSlideFocus(viewport);
        update();
        viewport.addEventListener('scroll', update, { passive: true });
        window.addEventListener('resize', update);
        return () => {
            viewport.removeEventListener('scroll', update);
            window.removeEventListener('resize', update);
        };
    }, [viewportRef]);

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
                                <CardPreview card={card} styleKey={style.key} width={cardWidth} />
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
