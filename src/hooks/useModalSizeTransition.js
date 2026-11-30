import { useLayoutEffect, useRef } from 'react';
import { useWindowActive } from '../components/feedback/WindowTransition';

const HEIGHT_EASING = 'cubic-bezier(.22, 1, .36, 1)';

export function useModalSizeTransition(dialogRef, contentRef, { open = true, holdHeight = false } = {}) {
    const updateRef = useRef(null);
    const active = useWindowActive();

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        const content = contentRef.current;
        if (!open || !dialog?.animate || !content || typeof ResizeObserver !== 'function') return undefined;

        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
        let settledHeight = dialog.offsetHeight;
        let animation;
        let holding = false;

        function cancelAnimation() {
            animation?.cancel();
            animation = undefined;
        }

        function resize(hold = holding) {
            const from = animation || holding ? dialog.offsetHeight : settledHeight;
            cancelAnimation();
            holding = hold;

            if (holding && !reducedMotion.matches) {
                dialog.style.setProperty('--mc-modal-held-height', `${from}px`);
                return;
            }

            dialog.style.removeProperty('--mc-modal-held-height');
            // Measure the natural, viewport-constrained height with no animation in effect.
            const to = dialog.offsetHeight;
            settledHeight = to;
            if (reducedMotion.matches || Math.abs(to - from) < 2) return;

            animation = dialog.animate([{ height: `${from}px` }, { height: `${to}px` }], {
                duration: 340, easing: HEIGHT_EASING
            });
            const current = animation;
            current.onfinish = () => { if (animation === current) animation = undefined; };
        }

        function syncViewport() {
            cancelAnimation();
            if (!holding || reducedMotion.matches) dialog.style.removeProperty('--mc-modal-held-height');
            settledHeight = dialog.offsetHeight;
        }

        const observer = new ResizeObserver(() => resize());
        observer.observe(content);
        // Only observe intrinsic content and fixed chrome. The scroll viewport changes every animation frame.
        for (const child of dialog.children) {
            if (!child.contains(content)) observer.observe(child);
        }
        updateRef.current = resize;
        window.addEventListener('resize', syncViewport);
        reducedMotion.addEventListener('change', syncViewport);

        return () => {
            observer.disconnect();
            window.removeEventListener('resize', syncViewport);
            reducedMotion.removeEventListener('change', syncViewport);
            cancelAnimation();
            dialog.style.removeProperty('--mc-modal-held-height');
            updateRef.current = null;
        };
    }, [contentRef, dialogRef, open]);

    useLayoutEffect(() => { updateRef.current?.(holdHeight || !active); }, [active, holdHeight, open]);
}
