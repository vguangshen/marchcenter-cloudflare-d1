import { useCallback, useLayoutEffect, useRef } from 'react';
import { prefersReducedMotion } from '../utils/motionPreferences';

const DRAG_THRESHOLD = 6;
const SCROLL_SETTLE_MS = 160;

function horizontalCenter(element) {
    const { left, width } = element.getBoundingClientRect();
    return left + width / 2;
}

/**
 * Scroll-snap carousel behaviour shared by the 主题色 and 卡片样式 pickers:
 * the slide that settles in the middle after a swipe, wheel or mouse drag
 * is chosen, and the wanted slide stays centred when the carousel resizes.
 *
 * Slides are the viewport's descendants carrying `keyAttribute`. `wantedRef`
 * holds the key that should be centred; `onChoose(key)` runs when a gesture
 * settles on a slide.
 */
export function useSnapCarousel({ wantedRef, onChoose, keyAttribute = 'data-carousel-key' }) {
    const viewportRef = useRef(null);
    const choose = useRef(onChoose);
    const nativeScroll = useRef(false);
    const touching = useRef(false);
    const scrollTimer = useRef(0);
    const mouseDrag = useRef(null);
    const suppressClick = useRef(false);

    useLayoutEffect(() => {
        choose.current = onChoose;
    }, [onChoose]);

    const findClosest = useCallback(viewport => {
        if (!viewport?.clientWidth) return null;
        const center = horizontalCenter(viewport);
        let closest = null;
        let distance = Infinity;
        for (const slide of viewport.querySelectorAll(`[${keyAttribute}]`)) {
            const nextDistance = Math.abs(horizontalCenter(slide) - center);
            if (nextDistance < distance) {
                distance = nextDistance;
                closest = slide.getAttribute(keyAttribute);
            }
        }
        return closest;
    }, [keyAttribute]);

    const centerOn = useCallback((key, animate = false) => {
        nativeScroll.current = false;
        window.clearTimeout(scrollTimer.current);
        const viewport = viewportRef.current;
        const slide = viewport?.querySelector(`[${keyAttribute}="${key}"]`);
        if (!viewport?.clientWidth || !slide) return;

        const distance = horizontalCenter(slide) - horizontalCenter(viewport);
        if (Math.abs(distance) < 1) return;
        viewport.scrollTo({
            left: viewport.scrollLeft + distance,
            behavior: animate && !prefersReducedMotion() ? 'smooth' : 'instant'
        });
    }, [keyAttribute]);

    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        const observer = new ResizeObserver(() => {
            if (!nativeScroll.current && !mouseDrag.current?.moved) centerOn(wantedRef.current);
        });
        observer.observe(viewport);
        return () => {
            observer.disconnect();
            window.clearTimeout(scrollTimer.current);
        };
    }, [centerOn, wantedRef]);

    const settleScroll = () => {
        window.clearTimeout(scrollTimer.current);
        if (touching.current || mouseDrag.current?.moved) return;
        if (!nativeScroll.current) {
            // A focus or resize during smooth scrolling can interrupt the final snap.
            centerOn(wantedRef.current);
            return;
        }
        nativeScroll.current = false;
        const closest = findClosest(viewportRef.current);
        if (closest) choose.current(closest);
    };

    const waitForScroll = () => {
        if (touching.current || mouseDrag.current?.moved) return;
        window.clearTimeout(scrollTimer.current);
        scrollTimer.current = window.setTimeout(settleScroll, SCROLL_SETTLE_MS);
    };

    const finishTouch = event => {
        if (event.touches.length) return;
        touching.current = false;
        waitForScroll();
    };

    const finishDrag = event => {
        const drag = mouseDrag.current;
        if (!drag || drag.id !== event.pointerId) return;
        mouseDrag.current = null;
        if (!drag.moved) return;

        const viewport = event.currentTarget;
        const closest = findClosest(viewport);
        delete viewport.dataset.dragging;
        viewport.style.removeProperty('scroll-snap-type');
        suppressClick.current = true;
        if (closest) choose.current(closest);
    };

    const viewportProps = {
        ref: viewportRef,
        onScroll: waitForScroll,
        onScrollEnd: settleScroll,
        onWheel: event => {
            if (event.deltaX || (event.shiftKey && event.deltaY)) nativeScroll.current = true;
        },
        onTouchStart: () => {
            touching.current = true;
            window.clearTimeout(scrollTimer.current);
        },
        onTouchEnd: finishTouch,
        onTouchCancel: finishTouch,
        onPointerDown: event => {
            if (event.pointerType !== 'mouse') {
                nativeScroll.current = true;
                return;
            }
            if (event.button !== 0) return;
            nativeScroll.current = false;
            suppressClick.current = false;
            mouseDrag.current = { id: event.pointerId, x: event.clientX, left: event.currentTarget.scrollLeft, moved: false };
        },
        onPointerMove: event => {
            const drag = mouseDrag.current;
            if (!drag || drag.id !== event.pointerId) return;
            const delta = drag.x - event.clientX;
            const viewport = event.currentTarget;
            if (!drag.moved) {
                if (Math.abs(delta) < DRAG_THRESHOLD) return;
                drag.moved = true;
                viewport.setPointerCapture(event.pointerId);
                viewport.dataset.dragging = 'true';
                viewport.style.scrollSnapType = 'none';
            }
            event.preventDefault();
            viewport.scrollTo({ left: drag.left + delta, behavior: 'instant' });
        },
        onPointerUp: finishDrag,
        onPointerCancel: finishDrag,
        onLostPointerCapture: finishDrag,
        onPointerLeave: () => {
            if (!mouseDrag.current?.moved) mouseDrag.current = null;
        },
        onDragStart: event => event.preventDefault(),
        onClickCapture: event => {
            if (suppressClick.current && event.detail) {
                suppressClick.current = false;
                event.preventDefault();
                event.stopPropagation();
            }
        }
    };

    return { viewportRef, centerOn, viewportProps };
}
