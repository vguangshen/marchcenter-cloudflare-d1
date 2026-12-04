import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { THEMES } from '../../../constants/themes';
import { useSnapCarousel } from '../../../hooks/useSnapCarousel';
import AccentRaceScene from '../../branding/AccentRaceScene';

const THEME_OPTIONS = Object.entries(THEMES);

export default function ThemeCarousel({ value, dark, onChange }) {
    const confirmed = Object.hasOwn(THEMES, value) ? value : 'blue';
    const [selected, setSelected] = useState(confirmed);
    const [saving, setSaving] = useState(false);
    const headingId = useId();
    const active = useRef(false);
    const lastSaved = useRef(confirmed);
    const wanted = useRef(confirmed);
    const saveInFlight = useRef(false);
    const save = useRef(onChange);

    const saveSelection = async () => {
        if (saveInFlight.current || wanted.current === lastSaved.current) return;
        saveInFlight.current = true;
        setSaving(true);

        // Keep the most recent choice while a request is pending.
        while (active.current && wanted.current !== lastSaved.current) {
            const key = wanted.current;
            let saved = false;
            try { saved = await save.current(key); }
            catch { /* Restore the last confirmed theme if the save throws. */ }
            if (!active.current) break;
            if (saved) {
                lastSaved.current = key;
            } else if (wanted.current === key) {
                wanted.current = lastSaved.current;
                setSelected(lastSaved.current);
                centerOn(lastSaved.current, true);
            }
        }

        saveInFlight.current = false;
        if (active.current) setSaving(false);
    };

    const chooseTheme = key => {
        wanted.current = key;
        setSelected(key);
        centerOn(key, true);
        void saveSelection();
    };

    const { viewportRef, centerOn, viewportProps } = useSnapCarousel({
        wantedRef: wanted,
        onChoose: chooseTheme,
        keyAttribute: 'data-theme-key'
    });

    useLayoutEffect(() => {
        active.current = true;
        return () => { active.current = false; };
    }, []);

    useLayoutEffect(() => {
        save.current = onChange;
    }, [onChange]);

    useLayoutEffect(() => {
        lastSaved.current = confirmed;
        if (saveInFlight.current) return;
        wanted.current = confirmed;
        setSelected(confirmed);
        centerOn(confirmed);
    }, [centerOn, confirmed]);

    const moveSelection = (direction, focusSlide = false) => {
        const index = THEME_OPTIONS.findIndex(([key]) => key === wanted.current);
        const next = THEME_OPTIONS[index + direction]?.[0];
        if (!next) return;
        chooseTheme(next);
        if (focusSlide) viewportRef.current?.querySelector(`[data-theme-key="${next}"]`)?.focus({ preventScroll: true });
    };

    const handleKeyDown = event => {
        if (event.altKey || event.metaKey || event.ctrlKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
        event.preventDefault();
        moveSelection(event.key === 'ArrowLeft' ? -1 : 1, event.target.classList.contains('theme-carousel-slide'));
    };

    return (
        <section className="theme-carousel" aria-labelledby={headingId} onKeyDown={handleKeyDown}>
            <div className="theme-carousel-heading">
                <div>
                    <h3 id={headingId}>主题色</h3>
                    <p>横向滑动，停稳后应用</p>
                </div>
                <span className="theme-carousel-status" role="status">{saving ? '正在保存…' : ''}</span>
            </div>
            <div className="theme-carousel-viewport" {...viewportProps}>
                <div className="theme-carousel-rail">
                    {THEME_OPTIONS.map(([key, theme]) => (
                        <button
                            key={key}
                            type="button"
                            className={`theme-carousel-slide${selected === key ? ' is-active' : ''}`}
                            data-theme-key={key}
                            aria-pressed={selected === key}
                            tabIndex={selected === key ? 0 : -1}
                            style={{ '--system-accent-rgb': theme.rgb }}
                            onClick={() => chooseTheme(key)}
                        >
                            <AccentRaceScene className="theme-carousel-art" dark={dark} />
                            <span className="theme-carousel-card-label">{theme.label}</span>
                        </button>
                    ))}
                </div>
            </div>
            <div className="theme-carousel-controls">
                <button type="button" className="theme-carousel-arrow" aria-label="上一种主题色" disabled={selected === THEME_OPTIONS[0][0]} onClick={() => moveSelection(-1)}>
                    <ChevronLeft aria-hidden="true" />
                </button>
                <div className="theme-carousel-swatches" role="group" aria-label="主题色选项">
                    {THEME_OPTIONS.map(([key, theme]) => (
                        <button
                            key={key}
                            type="button"
                            className={`theme-carousel-swatch${selected === key ? ' is-active' : ''}`}
                            data-theme-key={key}
                            aria-label={`选择${theme.label}`}
                            aria-pressed={selected === key}
                            title={theme.label}
                            style={{ '--system-accent-rgb': theme.rgb }}
                            onClick={() => chooseTheme(key)}
                        />
                    ))}
                </div>
                <button type="button" className="theme-carousel-arrow" aria-label="下一种主题色" disabled={selected === THEME_OPTIONS.at(-1)[0]} onClick={() => moveSelection(1)}>
                    <ChevronRight aria-hidden="true" />
                </button>
            </div>
        </section>
    );
}
