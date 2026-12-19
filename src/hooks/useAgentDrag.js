import { useEffect, useRef } from 'react';
import { api } from '../utils/api';
import { inAgentGroup, reorderAgentTasks } from '../utils/agentOrder';
import { notify } from '../utils/uiFeedback';

export function useAgentDrag(enabled, token, links, setLinks, onDrop, refresh) {
    const active = useRef(null);
    const pending = useRef(new Map());
    // A list fetch that started before a save committed would put the card back;
    // once every save has settled, reload so the list matches the server.
    const settle = key => request => {
        if (pending.current.get(key) === request) pending.current.delete(key);
        if (!pending.current.size && localStorage.getItem('authToken') === token) refresh?.();
    };
    useEffect(() => () => active.current?.(), [enabled, token]);

    function reorder(card, group, grid, anchor, after) {
        const visible = Array.from(grid.querySelectorAll('[data-agent-task-id]'), node => Number(node.dataset.agentTaskId));
        const change = reorderAgentTasks(links, group, visible, card.id, anchor, after);
        if (!change) return;
        const { cards, tasks } = change;
        const body = { cards, groupId: group.id ?? null, platform: group.custom ? undefined : group.key };
        const patch = ranks => setLinks(rows => rows.map(row => ranks.has(row.id) && inAgentGroup(row, group)
            ? { ...row, agentSortOrder: ranks.get(row.id) } : row));
        const ranks = new Map(cards.map((id, index) => [id, index]));
        const original = new Map(tasks.map(item => [item.id, item.agentSortOrder]));
        patch(ranks);
        const key = token + ':order:' + group.key;
        const previous = pending.current.get(key);
        const waiting = [...pending.current.values()];
        const request = Promise.all(waiting).then(async () => {
            const confirmed = previous ? await previous : original;
            if (localStorage.getItem('authToken') !== token) return confirmed;
            try {
                const result = await api.post('/paas-v2/groups/order', body, { retry: 0, fallback: '保存智能体顺序失败' });
                if (result.sorted !== cards.length) throw new Error('卡片已变化，请刷新后重试');
                return ranks;
            } catch (err) {
                if (pending.current.get(key) === request && localStorage.getItem('authToken') === token) {
                    patch(confirmed);
                    notify(err.message, 'error');
                }
                return confirmed;
            }
        }).finally(() => settle(key)(request));
        pending.current.set(key, request);
    }

    function save(card, target) {
        const body = { cards: [card.id], groupId: target.id ?? null };
        if (!target.custom) body.platformId = target.platform.id;
        const placement = {
            agentSortOrder: null, agentGroupId: body.groupId, agentGroupTitle: target.title,
            agentGroupTheme: target.custom ? target.theme : null, agentGroupCode: target.custom ? target.code : null,
            agentDisplayPlatform: target.custom ? null : target.platform.softwareUnique
        };
        const key = token + ':' + card.id;
        // Keep different cards independent. Serialize repeated moves of one card
        // so late responses cannot overwrite a newer destination.
        const previous = pending.current.get(key);
        const original = {
            agentSortOrder: card.agentSortOrder, agentGroupId: card.agentGroupId, agentGroupTitle: card.agentGroupTitle,
            agentGroupTheme: card.agentGroupTheme, agentGroupCode: card.agentGroupCode,
            agentDisplayPlatform: card.agentDisplayPlatform
        };
        const patch = fields => setLinks(rows => rows.map(row => row.id === card.id ? { ...row, ...fields } : row));
        patch(placement);
        onDrop({ id: card.id, group: target.key });
        const sorting = [...pending.current].filter(([name]) => name.startsWith(token + ':order:')).map(([, job]) => job);
        const request = Promise.all([previous || original, ...sorting]).then(async ([confirmed]) => {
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
        }).finally(() => settle(key)(request));
        pending.current.set(key, request);
    }

    return enabled ? (event, card, groups) => {
        if (event.button !== 0 || !event.isPrimary || active.current
            || event.target.closest('button, input, a, select, textarea')
            || (event.pointerType !== 'mouse' && !event.target.closest('[data-agent-drag-area]'))) return;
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
        const grid = source.parentElement;
        let marker;
        function locate() {
            const hit = document.elementFromPoint(x, y);
            const section = hit?.closest('[data-agent-group]');
            const group = destinations.get(section?.dataset.agentGroup);
            const next = section !== origin && (group?.custom || group?.platform?.id) ? section : null;
            if (hover !== next) {
                hover?.removeAttribute('data-drop-active');
                hover = next;
                hover?.setAttribute('data-drop-active', 'true');
            }
            const sameGrid = section === origin && grid.contains(hit);
            let anchor = sameGrid ? hit.closest('[data-agent-task-id]') : null;
            if (sameGrid && !anchor) {
                // Include the gap between grid cells in the drop area.
                let nearest = Infinity;
                for (const node of grid.querySelectorAll('[data-agent-task-id]')) {
                    const box = node.getBoundingClientRect();
                    const distance = Math.hypot(Math.max(box.left - x, x - box.right, 0), Math.max(box.top - y, y - box.bottom, 0));
                    if (distance < nearest) { nearest = distance; anchor = node; }
                }
            }
            if (anchor === source) anchor = null;
            if (marker !== anchor) marker?.removeAttribute('data-insert');
            marker = anchor;
            if (anchor && group) {
                const box = anchor.getBoundingClientRect();
                const vertical = box.width > grid.clientWidth * 0.8;
                const distance = vertical ? y - box.top - box.height / 2 : x - box.left - box.width / 2;
                const after = Math.abs(distance) <= 4
                    ? Boolean(source.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)
                    : distance > 0;
                anchor.dataset.insert = vertical ? (after ? 'bottom' : 'top') : (after ? 'right' : 'left');
                return { group, anchor: Number(anchor.dataset.agentTaskId), after };
            }
            return hover && { group };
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
            marker?.removeAttribute('data-insert');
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
            if (!target || !source.isConnected) return;
            if (target.anchor) reorder(card, target.group, grid, target.anchor, target.after);
            else save(card, target.group);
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
