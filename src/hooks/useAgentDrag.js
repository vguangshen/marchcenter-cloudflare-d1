import { useEffect, useRef } from 'react';
import { api } from '../utils/api';
import { notify } from '../utils/uiFeedback';

export function useAgentDrag(enabled, token, setLinks, onDrop) {
    const active = useRef(null);
    const pending = useRef(new Map());
    useEffect(() => () => active.current?.(), [enabled, token]);

    function save(card, target) {
        const body = { cards: [card.id], groupId: target.id ?? null };
        if (!target.custom) body.platformId = target.platform.id;
        const placement = {
            agentGroupId: body.groupId, agentGroupTitle: target.title,
            agentDisplayPlatform: target.custom ? null : target.platform.softwareUnique
        };
        const key = token + ':' + card.id;
        // Keep different cards independent. Serialize repeated moves of one card
        // so late responses cannot overwrite a newer destination.
        const previous = pending.current.get(key);
        const original = {
            agentGroupId: card.agentGroupId, agentGroupTitle: card.agentGroupTitle,
            agentDisplayPlatform: card.agentDisplayPlatform
        };
        const patch = fields => setLinks(rows => rows.map(row => row.id === card.id ? { ...row, ...fields } : row));
        patch(placement);
        onDrop({ id: card.id, group: target.key });
        const request = (previous || Promise.resolve(original)).then(async confirmed => {
            if (localStorage.getItem('authToken') !== token) return confirmed;
            try {
                const result = await api.post('/paas-v2/groups/move', body, { retry: 0, fallback: '移动智能体失败' });
                if (result.moved !== 1) throw new Error('卡片已变化，请刷新后重试');
                if (pending.current.get(key) === request && localStorage.getItem('authToken') === token) {
                    notify('已移至「' + target.title + '」', 'success');
                }
                return placement;
            } catch (err) {
                if (pending.current.get(key) === request && localStorage.getItem('authToken') === token) {
                    patch(confirmed);
                    notify(err.message, 'error');
                }
                return confirmed;
            }
        }).finally(() => {
            if (pending.current.get(key) === request) pending.current.delete(key);
        });
        pending.current.set(key, request);
    }

    return enabled ? (event, card, groups) => {
        if (event.button !== 0 || !event.isPrimary || active.current
            || event.target.closest('button, input, a, select, textarea')
            || (event.pointerType !== 'mouse' && !event.target.closest('[data-agent-grip]'))) return;
        const source = event.currentTarget;
        const origin = source.closest('[data-agent-group]');
        if (!origin) return;
        event.preventDefault();
        const { pointerId, clientX: startX, clientY: startY } = event;
        const controller = new AbortController();
        const opts = { signal: controller.signal };
        const destinations = new Map(groups);
        const rect = source.getBoundingClientRect();
        const grabX = startX - rect.left, grabY = startY - rect.top;
        let x = startX, y = startY, preview, hover, frame;
        function locate() {
            const section = document.elementFromPoint(x, y)?.closest('[data-agent-group]');
            const group = destinations.get(section?.dataset.agentGroup);
            const next = section !== origin && (group?.custom || group?.platform?.id) ? section : null;
            if (hover !== next) {
                hover?.removeAttribute('data-drop-active');
                hover = next;
                hover?.setAttribute('data-drop-active', 'true');
            }
            return hover && group;
        }
        function scroll() {
            const edge = Math.min(100, innerHeight / 5);
            const speed = y < edge ? y - edge : Math.max(0, y - innerHeight + edge);
            if (speed && y >= 0 && y <= innerHeight) {
                window.scrollBy({ top: Math.sign(speed) * Math.ceil(Math.abs(speed) / 4), behavior: 'instant' });
                locate();
            }
            frame = requestAnimationFrame(scroll);
        }
        function cancel() {
            controller.abort();
            cancelAnimationFrame(frame);
            hover?.removeAttribute('data-drop-active');
            source.removeAttribute('data-drag-active');
            preview?.remove();
            if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
            active.current = null;
        }
        function move(e) {
            if (e.pointerId !== pointerId) return;
            x = e.clientX;
            y = e.clientY;
            if (!preview) {
                if (Math.hypot(x - startX, y - startY) < 6) return;
                preview = source.cloneNode(true);
                preview.classList.add('agent-drag-preview');
                preview.classList.remove('agent-task-card--spotlight');
                preview.removeAttribute('data-agent-task-id');
                preview.removeAttribute('data-drag-enabled');
                preview.inert = true;
                preview.setAttribute('aria-hidden', 'true');
                preview.style.width = rect.width + 'px';
                preview.style.height = rect.height + 'px';
                document.body.appendChild(preview);
                source.setAttribute('data-drag-active', 'true');
                frame = requestAnimationFrame(scroll);
            }
            preview.style.transform = 'translate3d(' + (x - grabX) + 'px,' + (y - grabY) + 'px,0)';
            locate();
        }
        function finish(e) {
            if (e.pointerId !== pointerId) return;
            x = e.clientX;
            y = e.clientY;
            const target = preview && locate();
            cancel();
            if (target && source.isConnected) void save(card, target);
        }
        active.current = cancel;
        source.setPointerCapture(pointerId);
        source.addEventListener('pointermove', move, opts);
        source.addEventListener('pointerup', finish, opts);
        source.addEventListener('pointercancel', cancel, opts);
        source.addEventListener('lostpointercapture', cancel, opts);
        window.addEventListener('blur', cancel, opts);
        window.addEventListener('keydown', e => { if (e.key === 'Escape') cancel(); }, opts);
    } : null;
}
