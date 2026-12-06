import React, { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import WindowTransition from '../feedback/WindowTransition';
import { GLASS_INPUT } from '../../constants/config';
import { filterSuggestions, hasExactSuggestion, normalizeSuggestionText, uniqueSuggestions } from '../../utils/suggestions';

const PANEL_GAP = 6;
const PANEL_MAX_HEIGHT = 260;

/**
 * Free-text input with a dropdown of existing values (an accessible combobox).
 * Focus or the chevron shows every value; typing filters them loosely (case,
 * full/half width). Arrow keys + Enter or a click pick one; any other text is
 * kept as a new value. The panel reuses the class-picker popover styles and is
 * portalled to <body> so the modal's scrolling body never clips it.
 */
export default function SuggestionInput({ value, onChange, suggestions = [], placeholder, label, newHint = '新建', className = '' }) {
    const [open, setOpen] = useState(false);
    // null → show everything (just opened); string → filter by what the user typed.
    const [query, setQuery] = useState(null);
    const [active, setActive] = useState(-1);
    const [position, setPosition] = useState(null);
    const inputRef = useRef(null);
    const listRef = useRef(null);
    const listId = useId();

    const items = useMemo(() => (query === null ? uniqueSuggestions(suggestions) : filterSuggestions(suggestions, query)), [suggestions, query]);
    const typed = String(value ?? '').trim();
    const showNewHint = query !== null && typed && !hasExactSuggestion(suggestions, typed);
    const visible = open && (items.length > 0 || showNewHint);

    const place = useCallback(() => {
        const rect = inputRef.current?.getBoundingClientRect();
        if (!rect) return;
        const width = Math.min(Math.max(rect.width, 180), window.innerWidth - 16);
        const below = window.innerHeight - rect.bottom - PANEL_GAP - 8;
        const above = rect.top - PANEL_GAP - 8;
        const upward = below < Math.min(PANEL_MAX_HEIGHT, 160) && above > below;
        setPosition({
            dark: Boolean(inputRef.current.closest('.dark')),
            left: Math.min(Math.max(8, rect.left), window.innerWidth - width - 8),
            width,
            upward,
            maxHeight: Math.max(120, Math.min(PANEL_MAX_HEIGHT, upward ? above : below)),
            top: upward ? undefined : rect.bottom + PANEL_GAP,
            bottom: upward ? window.innerHeight - rect.top + PANEL_GAP : undefined
        });
    }, []);

    useLayoutEffect(() => {
        if (!visible) return undefined;
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [visible, place]);

    useLayoutEffect(() => {
        if (visible && active >= 0) listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [active, visible, items]);

    const openAll = () => {
        const current = normalizeSuggestionText(value);
        setQuery(null);
        setActive(current ? uniqueSuggestions(suggestions).findIndex(item => normalizeSuggestionText(item) === current) : -1);
        setOpen(true);
    };
    const close = () => { setOpen(false); setActive(-1); };
    const choose = item => {
        onChange(item);
        close();
    };

    const onKeyDown = event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) { openAll(); return; }
            if (!items.length) return;
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setActive(index => (index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length));
        } else if (event.key === 'Enter' && visible && items[active] !== undefined) {
            event.preventDefault();
            choose(items[active]);
        } else if (event.key === 'Escape' && visible) {
            // Close only the dropdown, not the surrounding modal.
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === 'Tab') {
            close();
        }
    };

    const activeId = visible && active >= 0 ? `${listId}-${active}` : undefined;

    return (
        <div className={`relative ${className}`}>
            <input
                ref={inputRef}
                role="combobox"
                aria-label={label}
                aria-autocomplete="list"
                aria-expanded={visible}
                aria-controls={visible ? listId : undefined}
                aria-activedescendant={activeId}
                autoComplete="off"
                value={value}
                onChange={event => { onChange(event.target.value); setQuery(event.target.value); setActive(-1); setOpen(true); }}
                onFocus={openAll}
                onClick={() => { if (!open) openAll(); }}
                onBlur={close}
                onKeyDown={onKeyDown}
                placeholder={placeholder}
                className={`w-full py-2 pl-3 pr-8 rounded-xl text-sm ${GLASS_INPUT}`}
            />
            <button
                type="button"
                tabIndex={-1}
                aria-label={`显示全部${label || ''}`}
                onMouseDown={event => event.preventDefault()}
                onClick={() => { if (visible) close(); else { inputRef.current?.focus(); openAll(); } }}
                className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
                <ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform duration-200 ${visible ? 'rotate-180' : ''}`} />
            </button>
            {createPortal(
                <WindowTransition className={position?.dark ? 'dark' : ''}>{visible && position && (
                    <div
                        className={`mc-window-surface class-picker-panel ${position.upward ? 'class-picker-panel--up' : ''}`}
                        style={{ left: position.left, top: position.top, bottom: position.bottom, width: position.width }}
                        // Keep focus in the input while clicking or scrolling the list.
                        onMouseDown={event => event.preventDefault()}
                    >
                        <ul ref={listRef} id={listId} role="listbox" aria-label={label} className="class-picker-list" style={{ maxHeight: position.maxHeight }}>
                            {items.map((item, index) => {
                                const selected = normalizeSuggestionText(item) === normalizeSuggestionText(value);
                                return (
                                    <li
                                        key={item}
                                        id={`${listId}-${index}`}
                                        data-index={index}
                                        role="option"
                                        aria-selected={index === active}
                                        onPointerEnter={() => setActive(index)}
                                        onClick={() => choose(item)}
                                        className={`class-picker-option ${index === active ? 'is-active' : ''} ${selected ? 'is-selected' : ''}`}
                                    >
                                        <span className="class-picker-option-name min-w-0 flex-1">{item}</span>
                                        {selected && <Check aria-hidden="true" className="h-4 w-4 shrink-0" />}
                                    </li>
                                );
                            })}
                            {showNewHint && <li className="class-picker-empty" aria-hidden="true">{newHint}「{typed}」</li>}
                        </ul>
                    </div>
                )}</WindowTransition>,
                document.body
            )}
        </div>
    );
}
