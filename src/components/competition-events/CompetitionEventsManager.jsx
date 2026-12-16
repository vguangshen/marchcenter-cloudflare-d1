import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Flag, GraduationCap, Loader2, RefreshCw, Search, Timer, Trophy, Users, X } from 'lucide-react';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { useModalSizeTransition } from '../../hooks/useModalSizeTransition';
import { api } from '../../utils/api';
import LoadErrorNotice from '../feedback/LoadErrorNotice';
import { SSO_METHOD_OPTIONS } from '../modals/competitionEditConfig';
import { Spinner, ProductWait } from './CompetitionWait';
import EventParticipants from './EventParticipants';
import { beijingInstant, dateLabel, EVENT_LABELS } from './competitionEventDisplay';

const ROOT = '/competition-events';
const DURATIONS = [
    [1, '1 小时'], [4, '4 小时'], [8, '8 小时'], [24, '24 小时'], [72, '3 天'], [168, '7 天']
];
const MAX_TEACHERS = 100;
const MAX_CLASS_NAME = 60;
const PREPARE_TIMEOUT_MS = 100_000;
const EMPTY_FILTERS = { className: '', status: '', from: '', to: '' };

function ssoProfileLabel(profile) {
    const methodName = SSO_METHOD_OPTIONS.find(method => method.id === profile.method)?.name || profile.method;
    if (!profile.name) return methodName;
    return methodName && !profile.name.includes(methodName) ? `${profile.name} · ${methodName}` : profile.name;
}

function SearchBox({ label, value, onChange, inputRef }) {
    return (
        <label className="relative block">
            <span className="sr-only">{label}</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input ref={inputRef} className="mc-input mc-input--compact !pl-9" type="search" maxLength={120}
                value={value} placeholder={label} onChange={event => onChange(event.target.value)} />
        </label>
    );
}

function TeacherPicker({ selected, onToggle, disabled, onLoading }) {
    const [query, setQuery] = useState('');
    const [request, setRequest] = useState(null);
    const [retry, setRetry] = useState(0);
    const search = query.trim();
    const key = JSON.stringify([search, retry]);

    useEffect(() => {
        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            const teachers = new Map();
            try {
                let page = 1;
                let result;
                do {
                    const params = new URLSearchParams({ q: search, page });
                    result = await api.get(`${ROOT}/teachers?${params}`, {
                        signal: controller.signal, retry: 0, fallback: '教师账号读取失败'
                    });
                    if (controller.signal.aborted) return;
                    for (const teacher of result.teachers) teachers.set(teacher.id, teacher);
                    page += 1;
                } while (page <= result.totalPages);
                setRequest({ key, teachers: [...teachers.values()] });
            } catch (error) {
                if (!controller.signal.aborted) setRequest({ key, error: error.message });
            }
        }, search ? 180 : 0);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [key, search]);

    const current = request?.key === key ? request : null;
    const loading = !current;
    useEffect(() => { onLoading(loading); }, [loading, onLoading]);
    const atLimit = selected.size >= MAX_TEACHERS;
    return (
        <section className="competition-event-picker" aria-label="选择参赛的 mcgo 教师">
            <div className="competition-event-picker__heading">
                <Users className="h-4 w-4 text-[var(--mc-color-accent)]" aria-hidden="true" />
                <h3 className="font-extrabold">参赛的 mcgo 教师</h3>
                <span className="ml-auto whitespace-nowrap text-xs font-semibold text-[var(--mc-color-muted)]">已选 {selected.size} 人</span>
            </div>
            <SearchBox label="搜索教师账号" value={query} onChange={setQuery} />
            <div className="competition-event-picker__list" aria-busy={!current}>
                {!current && <p role="status" className="competition-event-empty"><Spinner/>正在读取教师账号…</p>}
                {current?.error && <LoadErrorNotice compact message={current.error} onRetry={() => setRetry(count => count + 1)} />}
                {current?.teachers?.length === 0 && <p className="competition-event-empty">没有符合条件的教师账号。</p>}
                {current?.teachers?.map(teacher => {
                    const checked = selected.has(teacher.id);
                    return (
                        <label key={teacher.id} className="competition-event-option" data-selected={checked}>
                            <input type="checkbox" checked={checked} disabled={disabled || (atLimit && !checked)}
                                onChange={() => onToggle(teacher)} className="h-4 w-4 shrink-0 accent-[var(--mc-color-accent)]" />
                            <span className="min-w-0 truncate font-semibold" title={teacher.username}>{teacher.username}</span>
                        </label>
                    );
                })}
            </div>
            {selected.size > 0 && (
                <div className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto border-t border-[var(--mc-color-border)] pt-2" aria-label="已选教师">
                    {Array.from(selected.values(), teacher => (
                        <button type="button" key={teacher.id} onClick={() => onToggle(teacher)} disabled={disabled}
                            aria-label={`移除教师 ${teacher.username}`} className="competition-event-tag">
                            <span className="truncate">{teacher.username}</span><X className="h-3 w-3 shrink-0" aria-hidden="true" />
                        </button>
                    ))}
                </div>
            )}
            {atLimit && <p className="text-xs text-[var(--mc-color-muted)]">一场竞赛最多邀请 {MAX_TEACHERS} 位教师。</p>}
        </section>
    );
}

export default function CompetitionEventsManager({ onClose, onEnterTeacher }) {
    const titleId = useId();
    const formId = useId();
    const cardSearchRef = useRef(null);
    const recordsTabRef = useRef(null);
    const bodyRef = useRef(null);
    const contentRef = useRef(null);
    const [tab, setTab] = useState('publish');
    const [cardsResult, setCardsResult] = useState(null);
    const [eventsResult, setEventsResult] = useState(null);
    const [cardsRevision, setCardsRevision] = useState(0);
    const [eventsRevision, setEventsRevision] = useState(0);
    const [cardQuery, setCardQuery] = useState('');
    const [competitionId, setCompetitionId] = useState(null);
    const [ssoConfigId, setSsoConfigId] = useState(null);
    const [loadingTeachers, setLoadingTeachers] = useState(true);
    const [teachers, setTeachers] = useState(() => new Map());
    const [title, setTitle] = useState('');
    const [className, setClassName] = useState('');
    const [durationHours, setDurationHours] = useState(24);
    const [scheduled, setScheduled] = useState(false);
    const [startInput, setStartInput] = useState('');
    const [endInput, setEndInput] = useState('');
    const [history, setHistory] = useState({ filters: EMPTY_FILTERS, cursors: [''] });
    const [draftFilters, setDraftFilters] = useState(EMPTY_FILTERS);
    const [actionError, setActionError] = useState('');
    const [status, setStatus] = useState('');
    const [confirmId, setConfirmId] = useState(null);
    const [writing, setWriting] = useState('');
    const [teacherLaunch, setTeacherLaunch] = useState(null);
    const writer = useRef(null);
    const createAttempt = useRef(null);
    const teacherLauncher = useRef(null);
    const close = () => { if (!writer.current) onClose(); };
    const dialogRef = useModalAccessibility(true, close, { initialFocusRef: cardSearchRef });
    const publishActive = tab === 'publish';
    useModalSizeTransition(dialogRef, contentRef, { holdHeight: !publishActive && !eventsResult });
    const cards = cardsResult?.items || [];
    const events = eventsResult?.items || [];
    const pending = Boolean(writing);
    const chosenCard = cards.find(card => card.id === competitionId);
    const ssoSelection = chosenCard?.ssoSelection;
    const ssoProfile = ssoSelection?.mode === 'auto'
        ? ssoSelection.profile
        : ssoSelection?.profiles?.find(profile => profile.id === ssoConfigId);
    const startsAt = beijingInstant(startInput);
    const endsAt = beijingInstant(endInput);
    const loadingChoices = !cardsResult || (!teachers.size && loadingTeachers);
    const hint = !cardsResult ? '正在读取竞赛卡片…'
        : cardsResult.error ? '卡片读取失败，请重试'
        : !chosenCard ? '请选择竞赛卡片'
        : !ssoProfile ? '请选择免密配置'
        : !teachers.size ? (loadingTeachers ? '正在读取教师账号…' : '请选择参赛教师')
        : !className.trim() ? '请填写班级名称'
        : scheduled && (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) ? '请填写预约开始和截止时间' : '';
    const canPublish = !hint;
    const query = new URLSearchParams(Object.entries({ ...history.filters, cursor: history.cursors.at(-1) })
        .filter(([, value]) => value)).toString();
    const filter = cardQuery.trim().toLocaleLowerCase();
    const filteredCards = cards.filter(card => !filter || `${card.title} ${card.category || ''}`.toLocaleLowerCase().includes(filter));

    useEffect(() => {
        const controller = new AbortController();
        api.get(`${ROOT}/cards`, { signal: controller.signal, retry: 0, fallback: '竞赛卡片读取失败' })
            .then(result => { if (!controller.signal.aborted) setCardsResult({ items: result.cards || [] }); })
            .catch(error => { if (!controller.signal.aborted) setCardsResult({ error: error.message }); });
        return () => controller.abort();
    }, [cardsRevision]);

    useEffect(() => {
        if (tab !== 'manage') return undefined;
        const controller = new AbortController();
        let timer;
        async function load() {
            try {
                const result = await api.get(`${ROOT}/manage${query ? '?' + query : ''}`, { signal: controller.signal, retry: 0, fallback: '竞赛记录读取失败' });
                if (controller.signal.aborted) return;
                const items = result.events || [];
                setEventsResult({ items, nextCursor: result.nextCursor });
                if (items.some(event => ['preparing', 'scheduled', 'open'].includes(event.status))) timer = window.setTimeout(load, 10000);
            } catch (error) {
                if (!controller.signal.aborted) setEventsResult({ error: error.message });
            }
        }
        void load();
        return () => { controller.abort(); window.clearTimeout(timer); };
    }, [eventsRevision, tab, query]);

    useEffect(() => () => writer.current?.abort(), []);
    useLayoutEffect(() => { bodyRef.current?.scrollTo({ top: 0 }); }, [tab]);

    function selectCard(cardId) {
        setCompetitionId(cardId);
        setSsoConfigId(null);
    }

    function toggleTeacher(teacher) {
        setTeachers(previous => {
            const next = new Map(previous);
            if (next.has(teacher.id)) next.delete(teacher.id);
            else if (next.size < MAX_TEACHERS) next.set(teacher.id, teacher);
            return next;
        });
    }

    function updateEvent(updated) {
        setEventsResult(previous => previous?.items ? {
            ...previous, items: previous.items.map(item => item.id === updated.id ? updated : item)
        } : previous);
    }

    function changeHistory(filters, cursors) {
        setConfirmId(null);
        setEventsResult(null);
        setHistory({ filters, cursors });
        setEventsRevision(count => count + 1);
    }

    async function write(path, data, onSuccess, { timeoutMs, prepare = false } = {}) {
        if (writer.current) return;
        const controller = new AbortController();
        writer.current = controller;
        setWriting(path);
        setActionError('');
        setStatus('');
        try {
            const result = await api.post(path, data, { signal: controller.signal, retry: 0, timeoutMs, fallback: '竞赛操作失败' });
            if (!controller.signal.aborted) onSuccess(result.event);
        } catch (error) {
            if (!controller.signal.aborted) {
                const details = error.message || '竞赛操作失败';
                const canCheckRecords = prepare && (!error.status || error.status === 409 || error.status >= 500);
                setActionError(canCheckRecords ? `${details}。可在竞赛记录中查看创建状态。` : details);
            }
        } finally {
            if (!controller.signal.aborted) {
                writer.current = null;
                setWriting('');
                if (prepare) setEventsRevision(count => count + 1);
            }
        }
    }

    function publish(event) {
        event.preventDefault();
        if (!canPublish) return;
        if (scheduled && (startsAt <= Date.now() || endsAt <= startsAt || endsAt - startsAt > 168 * 3_600_000)) {
            setActionError('预约开始须晚于现在，截止须晚于开始，时长最长为七天。');
            return;
        }
        const data = {
            competitionId: chosenCard.id, teacherIds: [...teachers.keys()].sort((left, right) => left - right),
            title: title.trim() || undefined, className: className.trim(),
            ...(scheduled ? { startsAt, endsAt } : { durationHours }),
            ...(ssoSelection.mode === 'manual' && { ssoConfigId: ssoProfile.id })
        };
        const key = JSON.stringify(data);
        if (createAttempt.current?.key !== key) createAttempt.current = { key, id: crypto.randomUUID() };
        void write(ROOT, { ...data, requestId: createAttempt.current.id }, published => {
            createAttempt.current = null;
            updateEvent(published);
            if (!['open', 'scheduled'].includes(published.status)) {
                setActionError('上一次提交的参赛入口已失效。再次确认可创建新的竞赛班级。');
                return;
            }
            setTitle('');
            setClassName('');
            setTeachers(new Map());
            setScheduled(false);
            setStartInput('');
            setEndInput('');
            setDraftFilters(EMPTY_FILTERS);
            changeHistory(EMPTY_FILTERS, ['']);
            selectCard(null);
            setStatus(`竞赛班级已创建，已通知 ${published.teacherCount} 位参赛教师。`);
            setTab('manage');
            window.requestAnimationFrame(() => recordsTabRef.current?.focus({ preventScroll: true }));
        }, { timeoutMs: PREPARE_TIMEOUT_MS, prepare: true });
    }

    function retryPreparation(event) {
        void write(`${ROOT}/${event.id}/prepare`, {}, prepared => {
            updateEvent(prepared);
            if (['open', 'scheduled'].includes(prepared.status)) setStatus(`竞赛班级已创建，已通知 ${prepared.teacherCount} 位参赛教师。`);
        }, { timeoutMs: PREPARE_TIMEOUT_MS, prepare: true });
    }

    function endEvent(event) {
        void write(`${ROOT}/${event.id}/close`, {}, closed => {
            updateEvent(closed);
            setConfirmId(null);
            setStatus(event.status === 'failed' ? '竞赛创建已取消。' : '竞赛已结束，参赛入口已关闭。');
            setEventsRevision(count => count + 1);
        });
    }

    function switchTab(next) {
        setTab(next);
        setActionError('');
        setStatus('');
        setConfirmId(null);
    }

    async function enterTeacher(event) {
        if (teacherLauncher.current) return;
        teacherLauncher.current = event.id;
        setTeacherLaunch({ id: event.id, pending: true });
        try {
            const opened = await onEnterTeacher(event);
            setTeacherLaunch(opened ? null : { id: event.id, error: '未能打开教师端，请检查入口提示后重试。' });
        } catch (error) {
            setTeacherLaunch({ id: event.id, error: error.message || '未能打开教师端，请重试。' });
        } finally {
            teacherLauncher.current = null;
        }
    }

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--top" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
            <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
                className="mc-modal mc-modal--medium mc-modal--resizable competition-event-modal">
                <header className="mc-modal__header">
                    <div className="flex min-w-0 items-center gap-3">
                        <span className="competition-event-mark"><Trophy aria-hidden="true" className="h-5 w-5" /></span>
                        <div className="min-w-0">
                            <h2 id={titleId} className="text-base font-black">开启竞赛</h2>
                            <p className="mt-0.5 text-xs leading-5 text-[var(--mc-color-muted)]">在所选平台创建独立的竞赛班级。</p>
                        </div>
                    </div>
                    <button className="mc-icon-button mc-modal__close" type="button" disabled={pending} onClick={close} aria-label="关闭竞赛窗口">
                        <X className="h-5 w-5" aria-hidden="true" />
                    </button>
                </header>
                <div className="competition-event-tabs" role="group" aria-label="竞赛选项">
                    <button type="button" aria-pressed={publishActive} disabled={pending} onClick={() => switchTab('publish')}>开启竞赛</button>
                    <button ref={recordsTabRef} type="button" aria-pressed={!publishActive} disabled={pending}
                        onClick={() => switchTab('manage')}>竞赛记录</button>
                </div>
                <div ref={bodyRef} className="mc-modal__body">
                    <div ref={contentRef} className="mc-modal__content space-y-3">
                        {status && <p className="mc-alert mc-alert--success" role="status">{status}</p>}
                        <LoadErrorNotice compact message={actionError} />
                        <form id={formId} onSubmit={publish} hidden={!publishActive} className="mc-modal__pane--enter space-y-4">
                            <div className="grid items-start gap-3 sm:grid-cols-2">
                                <section className="competition-event-picker" aria-label="选择竞赛卡片">
                                    <div className="competition-event-picker__heading">
                                        <Flag className="h-4 w-4 text-[var(--mc-color-accent)]" aria-hidden="true" />
                                        <h3 className="font-extrabold">选择竞赛卡片</h3>
                                    </div>
                                    <SearchBox label="搜索卡片名称或分类" value={cardQuery} onChange={setCardQuery} inputRef={cardSearchRef} />
                                    <div className="competition-event-picker__list" aria-busy={!cardsResult}>
                                        {!cardsResult && <p role="status" className="competition-event-empty"><Spinner/>正在读取竞赛卡片…</p>}
                                        {cardsResult?.error && <LoadErrorNotice compact message={cardsResult.error}
                                            onRetry={() => { setCardsResult(null); setCardsRevision(count => count + 1); }} />}
                                        {cardsResult?.items && filteredCards.length === 0 &&
                                            <p className="competition-event-empty">{filter ? '没有找到匹配的竞赛卡片。' : '当前没有可选卡片。请在「系统管理 → 免密登录配置」中配置支持独立建班的接入方式。'}</p>}
                                        {filteredCards.map(card => (
                                            <label key={card.id} className="competition-event-option" data-selected={competitionId === card.id}>
                                                <input type="radio" name="competition-event-card" value={card.id} checked={competitionId === card.id}
                                                    disabled={pending} onChange={() => selectCard(card.id)} className="h-4 w-4 shrink-0 accent-[var(--mc-color-accent)]" />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate font-semibold" title={card.title}>{card.title}</span>
                                                    <span className="block truncate text-xs text-[var(--mc-color-muted)]">
                                                        {[card.category, card.ssoSelection?.mode === 'manual' ? '需选择免密配置' : '支持独立建班'].filter(Boolean).join(' · ')}
                                                    </span>
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                </section>
                                <TeacherPicker selected={teachers} onLoading={setLoadingTeachers} onToggle={toggleTeacher} disabled={pending} />
                            </div>
                            {ssoSelection?.mode === 'auto' && ssoProfile && (
                                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm" aria-live="polite">
                                    <span className="font-bold">免密配置</span>
                                    <span className="wrap-anywhere">{ssoProfileLabel(ssoProfile)}</span>
                                    <span className="text-xs text-[var(--mc-color-muted)]">自动识别</span>
                                </div>
                            )}
                            {ssoSelection?.mode === 'manual' && (
                                <label className="grid min-w-0 gap-1.5 text-sm font-bold">
                                    免密配置
                                    <select className="mc-input mc-input--compact min-w-0" value={ssoProfile?.id ?? ''}
                                        disabled={pending} required onChange={event => setSsoConfigId(Number(event.target.value) || null)}>
                                        <option value="">请选择建班和跳转方式</option>
                                        {ssoSelection.profiles.map(profile => (
                                            <option key={profile.id} value={profile.id}>{ssoProfileLabel(profile)}</option>
                                        ))}
                                    </select>
                                </label>
                            )}
                            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_8rem]">
                                <label className="grid min-w-0 gap-1.5 text-sm font-bold">
                                    班级名称
                                    <input className="mc-input mc-input--compact" value={className} disabled={pending}
                                        onChange={event => setClassName(event.target.value)} maxLength={MAX_CLASS_NAME}
                                        placeholder="例如春季技能赛 A 班" required />
                                </label>
                                <label className="grid gap-1.5 text-sm font-bold">
                                    竞赛名称 <span className="sr-only">（选填）</span>
                                    <input className="mc-input mc-input--compact" value={title} disabled={pending}
                                        onChange={event => setTitle(event.target.value)} maxLength={120}
                                        placeholder={chosenCard ? chosenCard.title : '选填，默认使用卡片名称'} />
                                </label>
                                <label className="grid gap-1.5 text-sm font-bold">
                                    开赛方式
                                    <select className="mc-input mc-input--compact" value={scheduled ? 'scheduled' : 'immediate'} disabled={pending}
                                        onChange={event => setScheduled(event.target.value === 'scheduled')}>
                                        <option value="immediate">立即开赛</option><option value="scheduled">预约开赛</option>
                                    </select>
                                </label>
                            </div>
                            {scheduled ? <div className="grid gap-3 sm:grid-cols-2">
                                <label className="grid min-w-0 gap-1.5 text-sm font-bold">预约开始（北京时间）
                                    <input type="datetime-local" className="mc-input mc-input--compact" required disabled={pending} value={startInput} onChange={e => setStartInput(e.target.value)} />
                                </label>
                                <label className="grid min-w-0 gap-1.5 text-sm font-bold">预约截止（北京时间）
                                    <input type="datetime-local" className="mc-input mc-input--compact" required disabled={pending} value={endInput} onChange={e => setEndInput(e.target.value)} />
                                </label>
                            </div> : <label className="grid w-fit gap-1.5 text-sm font-bold">
                                参赛有效期
                                <select className="mc-input mc-input--compact" value={durationHours} disabled={pending}
                                    onChange={event => setDurationHours(Number(event.target.value))}>
                                    {DURATIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                                </select>
                            </label>}
                            <p className="flex items-start gap-2 text-xs leading-5 text-[var(--mc-color-muted)]">
                                <GraduationCap className="mt-0.5 h-4 w-4 shrink-0 text-[var(--mc-color-accent)]" aria-hidden="true" />
                                <span>管理员使用专用教师账号管理该班，受邀的 mcgo 教师使用该班的学生账号参赛。</span>
                            </p>
                        </form>
                        {!publishActive && (
                            <div className={eventsResult ? 'mc-modal__pane--enter space-y-2' : 'space-y-2'} aria-busy={!eventsResult}>
                                <details className="text-xs">
                                    <summary className="w-fit cursor-pointer font-bold">筛选竞赛记录</summary>
                                    <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); changeHistory(draftFilters, ['']); }}>
                                        <label>班级名称<input type="search" className="mc-input mc-input--compact" maxLength={60} value={draftFilters.className}
                                            onChange={e => setDraftFilters({ ...draftFilters, className: e.target.value })} /></label>
                                        <label>竞赛状态<select className="mc-input mc-input--compact" value={draftFilters.status} onChange={e => setDraftFilters({ ...draftFilters, status: e.target.value })}>
                                            <option value="">全部状态</option>{Object.entries(EVENT_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                                        </select></label>
                                        <label>开赛日期从（北京时间）<input type="date" className="mc-input mc-input--compact" value={draftFilters.from} max={draftFilters.to || undefined}
                                            onChange={e => setDraftFilters({ ...draftFilters, from: e.target.value })} /></label>
                                        <label>开赛日期至（北京时间）<input type="date" className="mc-input mc-input--compact" value={draftFilters.to} min={draftFilters.from || undefined}
                                            onChange={e => setDraftFilters({ ...draftFilters, to: e.target.value })} /></label>
                                        <div className="flex gap-2"><button className="mc-button mc-button--secondary mc-button--compact" type="submit">查询</button>
                                            <button className="mc-button mc-button--ghost mc-button--compact" type="button"
                                                onClick={() => { setDraftFilters(EMPTY_FILTERS); changeHistory(EMPTY_FILTERS, ['']); }}>重置筛选</button></div>
                                    </form>
                                </details>
                                {!eventsResult && <p className="competition-event-empty" role="status"><Spinner/>正在读取竞赛记录…</p>}
                                {eventsResult?.error && <LoadErrorNotice compact message={eventsResult.error}
                                    onRetry={() => { setEventsResult(null); setEventsRevision(count => count + 1); }} />}
                                {eventsResult?.items && events.length === 0 && <p className="competition-event-empty">{query ? '本页没有匹配的竞赛。' : '还没有已开启的竞赛。'}</p>}
                                {events.map(event => {
                                    const active = event.status === 'open';
                                    const failed = event.status === 'failed';
                                    const canEnd = active || failed || ['scheduled', 'inactive', 'preparing'].includes(event.status);
                                    const hasStarted = Boolean(event.startedAt || event.expiresAt);
                                    const canEnterTeacher = active && event.className && event.canEnterTeacher !== false && onEnterTeacher;
                                    const teacherLaunchPending = teacherLaunch?.id === event.id && teacherLaunch.pending;
                                    const isPreparing = writing === `${ROOT}/${event.id}/prepare`;
                                    const label = EVENT_LABELS[event.status];
                                    return (
                                        <article key={event.id} className="competition-event-record">
                                            <div className="flex flex-wrap items-start gap-2">
                                                <div className="min-w-0 flex-1">
                                                    <h3 className="break-words font-extrabold">{event.title}</h3>
                                                    <p className="mt-1 break-words text-xs text-[var(--mc-color-muted)]">{event.cardTitle} · {event.teacherCount} 位参赛教师</p>
                                                    {event.className && (
                                                        <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                                                            <div className="flex min-w-0 gap-1.5">
                                                                <dt className="shrink-0 text-[var(--mc-color-muted)]">班级</dt>
                                                                <dd className="wrap-anywhere font-semibold">{event.className}</dd>
                                                            </div>
                                                            {event.platformClassName && event.platformClassName !== event.className && (
                                                                <div className="flex min-w-0 gap-1.5">
                                                                    <dt className="shrink-0 text-[var(--mc-color-muted)]">平台班级</dt>
                                                                    <dd className="wrap-anywhere font-mono">{event.platformClassName}</dd>
                                                                </div>
                                                            )}
                                                            {event.teacherAccountName && (
                                                                <div className="flex min-w-0 gap-1.5">
                                                                    <dt className="shrink-0 text-[var(--mc-color-muted)]">教师账号</dt>
                                                                    <dd className="wrap-anywhere font-mono">{event.teacherAccountName}</dd>
                                                                </div>
                                                            )}
                                                            {event.ssoConfiguration && (
                                                                <div className="flex min-w-0 gap-1.5">
                                                                    <dt className="shrink-0 text-[var(--mc-color-muted)]">免密配置</dt>
                                                                    <dd className="wrap-anywhere">{ssoProfileLabel(event.ssoConfiguration)}</dd>
                                                                </div>
                                                            )}
                                                        </dl>
                                                    )}
                                                </div>
                                                <span className="competition-event-status" data-active={active}>{event.status === 'preparing' && <Spinner/>}{label}</span>
                                            </div>
                                            <EventParticipants event={event} />
                                            {active && event.className && event.canEnterTeacher === false && (
                                                <p className="mt-2 text-xs text-[var(--mc-color-muted)]">由创建者进入教师端。</p>
                                            )}
                                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                                <p className="flex items-center gap-1.5 text-xs text-[var(--mc-color-muted)]">
                                                    <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                                                    {hasStarted ? `${dateLabel(event.startedAt || event.createdAt)} 开启 · ${dateLabel(event.expiresAt)} 截止（北京时间）` : `${dateLabel(event.createdAt)} 提交（北京时间）`}
                                                </p>
                                                {confirmId !== event.id && (canEnterTeacher || canEnd || event.canRetry) && (
                                                    <div className="ml-auto flex flex-wrap justify-end gap-2">
                                                        {event.canRetry && (
                                                            <button type="button" className="mc-button mc-button--accent mc-button--compact"
                                                                aria-busy={isPreparing} disabled={pending} onClick={() => retryPreparation(event)}>
                                                                {isPreparing ? <Spinner/> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                                                                {isPreparing ? '正在创建…' : '重试创建'}
                                                            </button>
                                                        )}
                                                        {canEnterTeacher && (
                                                            <button type="button" className="mc-button mc-button--accent mc-button--compact"
                                                                disabled={pending || Boolean(teacherLaunch?.pending)} onClick={() => { void enterTeacher(event); }}>
                                                                {teacherLaunchPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowUpRight className="h-4 w-4" aria-hidden="true" />}
                                                                {teacherLaunchPending ? '正在打开…' : '进入教师端'}
                                                            </button>
                                                        )}
                                                        {canEnd && <button type="button" className="mc-button mc-button--secondary mc-button--compact"
                                                            disabled={pending || Boolean(teacherLaunchPending)} onClick={() => setConfirmId(event.id)}>{failed ? '取消创建' : '结束竞赛'}</button>}
                                                    </div>
                                                )}
                                            </div>
                                            {teacherLaunch?.id === event.id && teacherLaunch.error && (
                                                <div className="mt-2"><LoadErrorNotice compact message={teacherLaunch.error} /></div>
                                            )}
                                            {confirmId === event.id && canEnd && (
                                                <div className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--mc-color-border)] pt-2">
                                                    <p className="mr-auto text-xs text-[var(--mc-color-muted)]">{failed ? '取消后，这条记录将无法继续创建班级。' : '结束后将关闭本场竞赛的教师端和学生端入口。'}</p>
                                                    <button type="button" className="mc-button mc-button--secondary mc-button--compact" disabled={pending}
                                                        onClick={() => setConfirmId(null)}>取消</button>
                                                    <button type="button" className="mc-button mc-button--danger mc-button--compact" disabled={pending}
                                                        onClick={() => endEvent(event)}>{failed ? '确认取消' : '确认结束'}</button>
                                                </div>
                                            )}
                                        </article>
                                    );
                                })}
                                {(eventsResult?.nextCursor || history.cursors.length > 1) && <nav className="flex items-center justify-end gap-2 text-xs" aria-label="竞赛记录分页">
                                    <button type="button" className="mc-button mc-button--ghost mc-button--compact" disabled={history.cursors.length < 2 || pending}
                                        onClick={() => changeHistory(history.filters, history.cursors.slice(0, -1))}>上一页</button>
                                    <span>第 {history.cursors.length} 页</span>
                                    <button type="button" className="mc-button mc-button--ghost mc-button--compact" disabled={!eventsResult?.nextCursor || pending}
                                        onClick={() => changeHistory(history.filters, [...history.cursors, eventsResult.nextCursor])}>下一页</button>
                                </nav>}
                            </div>
                        )}
                    </div>
                </div>
                <footer className="mc-modal__footer">
                    {publishActive && (pending ? <ProductWait product={chosenCard?.title}/> :
                        hint && <span className="competition-hint" role="status">{hint}</span>)}
                    <button type="button" className="mc-button mc-button--secondary" disabled={pending} onClick={close}>关闭</button>
                    {publishActive && (
                        <button type="submit" form={formId} className="mc-button mc-button--accent" aria-busy={pending || loadingChoices} disabled={pending || !canPublish}>
                            {pending || loadingChoices ? <Spinner/> : <Check className="h-4 w-4" aria-hidden="true" />}
                            {pending ? '正在创建…' : loadingChoices ? '加载中…' : scheduled ? '提前建班并通知教师' : '开启竞赛并通知教师'}
                        </button>
                    )}
                </footer>
            </section>
        </div>
    );
}
