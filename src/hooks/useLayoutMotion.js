import { useEffect } from 'react';

const DURATION = 240;
const EASING = 'cubic-bezier(.2, .8, .2, 1)';
const ENTER_OFFSET = 6;

function nearestTracked(element, root, tracked) {
    for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
        if (tracked.has(node)) return node;
    }
    return null;
}

function visible(rect) {
    return rect.bottom > -200 && rect.top < window.innerHeight + 200;
}

/**
 * Smooths layout changes caused by a click or a control change inside `ref`.
 *
 * Before the interaction is handled, the boxes matched by `selector` are
 * measured. After the UI has updated and before the next paint, every box that
 * moved slides from its old position to the new one, and every new box fades
 * in. A box inside another tracked box only animates its own offset, so nested
 * blocks never move twice. Typing does not animate, and reduced motion turns it off.
 */
export function useLayoutMotion(ref, selector) {
    useEffect(() => {
        const root = ref.current;
        if (!root || typeof root.animate !== 'function') return undefined;
        const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
        let frame = 0;
        let before = null;

        const snapshot = () => {
            const rects = new Map();
            for (const element of root.querySelectorAll(selector)) rects.set(element, element.getBoundingClientRect());
            return rects;
        };

        const play = () => {
            frame = 0;
            const previous = before;
            before = null;
            if (!previous || !root.isConnected) return;
            const after = snapshot();
            const deltas = new Map();
            for (const [element, rect] of after) {
                const old = previous.get(element);
                if (old) deltas.set(element, { x: old.left - rect.left, y: old.top - rect.top });
            }
            for (const [element, rect] of after) {
                if (!visible(rect)) continue;
                const parent = nearestTracked(element, root, after);
                const delta = deltas.get(element);
                if (!delta) {
                    // A new box: fade in, unless it appeared as part of a new parent that fades in itself.
                    if (parent && !deltas.has(parent)) continue;
                    element.animate([
                        { opacity: 0, transform: `translateY(-${ENTER_OFFSET}px)` },
                        { opacity: 1, transform: 'none' }
                    ], { duration: DURATION, easing: EASING });
                    continue;
                }
                const offset = parent ? deltas.get(parent) : null;
                const x = delta.x - (offset?.x || 0);
                const y = delta.y - (offset?.y || 0);
                if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) continue;
                element.animate([
                    { transform: `translate(${x}px, ${y}px)` },
                    { transform: 'none' }
                ], { duration: DURATION, easing: EASING });
            }
        };

        const capture = event => {
            if (motion.matches) return;
            if (event.type === 'change' && event.target.matches('input[type="search"], input[type="text"], textarea')) return;
            // Measure before the interaction runs; animate once the update has committed.
            if (!before) before = snapshot();
            if (!frame) frame = window.requestAnimationFrame(play);
        };

        root.addEventListener('click', capture, true);
        root.addEventListener('change', capture, true);
        return () => {
            root.removeEventListener('click', capture, true);
            root.removeEventListener('change', capture, true);
            if (frame) window.cancelAnimationFrame(frame);
        };
    }, [ref, selector]);
}
