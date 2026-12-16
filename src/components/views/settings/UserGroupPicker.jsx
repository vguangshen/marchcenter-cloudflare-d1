import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Crown, Folder, Layers, PencilLine, Search, ShieldCheck, UsersRound } from 'lucide-react';
import WindowTransition from '../../feedback/WindowTransition';
import { canRenameGroup, groupLabel } from './groupLabel';

const PANEL_GAP = 6;
const PANEL_MAX_HEIGHT = 360;
const SEARCH_THRESHOLD = 6;

function GroupIcon({ id }) {
    const Icon = id === 'all' ? Layers : id === 'direct' ? Crown : String(id).startsWith('g') ? Folder : UsersRound;
    return <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />;
}

function counts(group) {
    return group.id === 'all' ? '所有组' : `${group.teacherCount} 教师 · ${group.studentCount} 学生`;
}

/**
 * User group filter for the super administrator: a compact trigger beside
 * the search box whose popover lists every group with its counts. The list
 * scrolls inside the popover (searchable once there are several groups), so
 * many groups never stretch the page. An administrator sees a summary of its
 * own group instead.
 */
export default function UserGroupPicker({ groups, selected, onSelect, isSuperAdmin, onRename }) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(0);
    const [position, setPosition] = useState(null);
    const triggerRef = useRef(null);
    const panelRef = useRef(null);
    const listRef = useRef(null);
    const searchRef = useRef(null);
    const listId = useId();

    const options = useMemo(() => [{ id: 'all' }, ...groups], [groups]);
    const current = options.find(group => String(group.id) === String(selected)) || options[0];
    const searchable = options.length > SEARCH_THRESHOLD;
    const filtered = useMemo(() => {
        const text = query.trim().toLowerCase();
        if (!text) return options;
        return options.filter(group => `${groupLabel(group)} ${group.username || ''} ${group.email || ''}`.toLowerCase().includes(text));
    }, [options, query]);

    const close = useCallback((restoreFocus = true) => {
        setOpen(false);
        setQuery('');
        if (restoreFocus) triggerRef.current?.focus();
    }, []);

    const place = useCallback(() => {
        const rect = triggerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const width = Math.max(rect.width, 280);
        const below = window.innerHeight - rect.bottom - PANEL_GAP - 8;
        const above = rect.top - PANEL_GAP - 8;
        const upward = below < Math.min(PANEL_MAX_HEIGHT, 240) && above > below;
        setPosition({
            dark: Boolean(triggerRef.current.closest('.dark')),
            left: Math.min(Math.max(8, rect.left), window.innerWidth - width - 8),
            width,
            upward,
            maxHeight: Math.max(180, Math.min(PANEL_MAX_HEIGHT, upward ? above : below)),
            top: upward ? undefined : rect.bottom + PANEL_GAP,
            bottom: upward ? window.innerHeight - rect.top + PANEL_GAP : undefined
        });
    }, []);

    const openPanel = () => {
        setActive(Math.max(0, options.findIndex(group => String(group.id) === String(selected))));
        setOpen(true);
    };

    useLayoutEffect(() => {
        if (!open) return undefined;
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [open, place]);

    useEffect(() => {
        if (!open) return undefined;
        const onPointerDown = event => {
            if (triggerRef.current?.contains(event.target) || panelRef.current?.contains(event.target)) return;
            close(false);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => document.removeEventListener('pointerdown', onPointerDown, true);
    }, [open, close]);

    useEffect(() => {
        if (!open || !position) return;
        (searchable ? searchRef.current : listRef.current)?.focus({ preventScroll: true });
    }, [open, position, searchable]);

    useEffect(() => {
        if (!open) return;
        listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [active, open, filtered]);

    if (!isSuperAdmin) {
        const own = groups[0];
        if (!own) return null;
        return (
            <span className="user-group-summary" title="你只能看到和管理自己创建的教师及其学生">
                <ShieldCheck aria-hidden="true" className="h-4 w-4 shrink-0" />
                我的用户组
                <span aria-hidden="true" className="class-picker-divider" />
                <span className="user-group-summary__counts">{counts(own)}</span>
            </span>
        );
    }

    const choose = group => {
        if (group && String(group.id) !== String(selected)) onSelect(String(group.id));
        close();
    };

    const rename = group => {
        close(false);
        onRename(group);
    };

    const onKeyDown = event => {
        if (event.key === 'Escape') { event.preventDefault(); close(); return; }
        if (event.key === 'F2' && onRename && filtered[active] && canRenameGroup(filtered[active])) { event.preventDefault(); rename(filtered[active]); return; }
        if (event.key === 'Tab') { close(false); return; }
        if (!filtered.length) return;
        if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => (index + 1) % filtered.length); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => (index - 1 + filtered.length) % filtered.length); }
        else if (event.key === 'Home') { event.preventDefault(); setActive(0); }
        else if (event.key === 'End') { event.preventDefault(); setActive(filtered.length - 1); }
        else if (event.key === 'Enter') { event.preventDefault(); choose(filtered[active]); }
    };

    return (
        <>
            <button
                ref={triggerRef}
                type="button"
                aria-label={`用户组：${groupLabel(current)}，点击切换`}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                onClick={() => (open ? close() : openPanel())}
                onKeyDown={event => {
                    if (!open && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); openPanel(); }
                }}
                className="user-group-trigger class-picker-trigger"
            >
                <GroupIcon id={current.id} />
                <span className="user-group-trigger__label">用户组</span>
                <span aria-hidden="true" className="class-picker-divider" />
                <span className="class-picker-value">{groupLabel(current)}</span>
                {current.id !== 'all' && <span className="user-group-trigger__counts">{counts(current)}</span>}
                <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
            </button>
            {createPortal(
                <WindowTransition className={position?.dark ? 'dark' : ''}>{open && position && (
                    <div
                        ref={panelRef}
                        className={`mc-window-surface class-picker-panel ${position.upward ? 'class-picker-panel--up' : ''}`}
                        style={{ left: position.left, top: position.top, bottom: position.bottom, width: position.width }}
                    >
                        {searchable && (
                            <label className="class-picker-search">
                                <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                                <input
                                    ref={searchRef}
                                    value={query}
                                    onChange={event => { setQuery(event.target.value); setActive(0); }}
                                    onKeyDown={onKeyDown}
                                    placeholder="搜索管理员或用户组"
                                    aria-label="搜索管理员或用户组"
                                    aria-controls={listId}
                                    aria-activedescendant={filtered[active] ? `${listId}-${filtered[active].id}` : undefined}
                                />
                            </label>
                        )}
                        <ul
                            ref={listRef}
                            id={listId}
                            role="listbox"
                            tabIndex={-1}
                            aria-label="用户组"
                            aria-activedescendant={filtered[active] ? `${listId}-${filtered[active].id}` : undefined}
                            onKeyDown={onKeyDown}
                            className="class-picker-list"
                            style={{ maxHeight: position.maxHeight - (searchable ? 52 : 0) }}
                        >
                            {filtered.length ? filtered.map((group, index) => {
                                const isSelected = String(group.id) === String(selected);
                                return (
                                    <li
                                        key={group.id}
                                        id={`${listId}-${group.id}`}
                                        data-index={index}
                                        role="option"
                                        aria-selected={isSelected}
                                        onPointerEnter={() => setActive(index)}
                                        onClick={() => choose(group)}
                                        className={`class-picker-option user-group-option ${index === active ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}`}
                                    >
                                        <span className="user-group-option__icon"><GroupIcon id={group.id} /></span>
                                        <span className="min-w-0 flex-1">
                                            <span className="class-picker-option-name">
                                                {groupLabel(group)}
                                                {onRename && canRenameGroup(group) && (
                                                    <button type="button" tabIndex={-1} className="user-group-rename"
                                                        aria-label={`重命名 ${groupLabel(group)}`} title="重命名（F2）"
                                                        onClick={event => { event.stopPropagation(); rename(group); }}>
                                                        <PencilLine aria-hidden="true" className="h-3.5 w-3.5" />
                                                    </button>
                                                )}
                                                {group.isDisabled && <span className="ml-1 text-[11px] font-bold text-red-500">已禁用</span>}
                                            </span>
                                            <span className="class-picker-option-meta">{counts(group)}</span>
                                        </span>
                                        {isSelected && <Check aria-hidden="true" className="h-4 w-4 shrink-0" />}
                                    </li>
                                );
                            }) : <li className="class-picker-empty">没有匹配的用户组</li>}
                        </ul>
                    </div>
                )}</WindowTransition>,
                document.body
            )}
        </>
    );
}
