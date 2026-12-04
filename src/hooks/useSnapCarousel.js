import { useCallback, useLayoutEffect, useRef } from 'react';
import { prefersReducedMotion } from '../utils/motionPreferences';

const DRAG_THRESHOLD = 6;
const SCROLL_SETTLE_MS = 160;
// A mouse drag released faster than this (px/ms) flicks to the next slide.
const FLICK_SPEED = 0.35;
const VELOCITY_WINDOW_MS = 90;

function horizontalCenter(element) {
    const { left, width } = element.getBoundingClientRect();
    return left + width / 2;
}

// Fast start, long soft landing, like iOS's app switcher.
function easeOutQuart(t) {
    return 1 - (1 - t) ** 4;
}

function glideDuration(distance) {
    return Math.min(640, 420 + Math.abs(distance) * 0.2);
}

/**
 * Scroll-snap carousel behaviour shared by the 主题色 and 卡片样式 pickers:
 * the slide that settles in the middle after a swipe, wheel or mouse drag
 * is chosen, and the wanted slide stays centred when the carousel resizes.
 * Arrows, dots and clicks glide the carousel with a frame-by-frame eased
 * scroll, which later re-centring, focus or snapping cannot cut short.
 *
 * Slides are the viewport's descendants carrying `keyAttribute`. `wantedRef`
 * holds the key that should be centred; `onChoose(key)` runs when a gesture
 * settles on a slide; `onFrame(viewport)`, if given, runs right after each
 * gliding step so scroll-driven effects stay in step with the position.
 */
export function useSnapCarousel({ wantedRef, onChoose, onFrame, keyAttribute = 'data-carousel-key' }) {
    const viewportRef = useRef(null);
    const choose = useRef(onChoose);
    const frameCallback = useRef(onFrame);
    const nativeScroll = useRef(false);
    const touching = useRef(false);
    const scrollTimer = useRef(0);
    const mouseDrag = useRef(null);
    const suppressClick = useRef(false);
    const glide = useRef(null);

    useLayoutEffect(() => {
        choose.current = onChoose;
        frameCallback.current = onFrame;
    }, [onChoose, onFrame]);

    const slidesOf = useCallback(viewport => [...viewport.querySelectorAll(`[${keyAttribute}]`)], [keyAttribute]);

    const findClosest = useCallback(viewport => {
        if (!viewport?.clientWidth) return null;
        const center = horizontalCenter(viewport);
        let closest = null;
        let distance = Infinity;
        for (const slide of slidesOf(viewport)) {
            const nextDistance = Math.abs(horizontalCenter(slide) - center);
            if (nextDistance < distance) {
                distance = nextDistance;
                closest = slide.getAttribute(keyAttribute);
            }
        }
        return closest;
    }, [keyAttribute, slidesOf]);

    // keepSnapOff leaves snapping off, so a mouse press that stops a glide
    // does not make the rail jump to the nearest slide before it is dragged
    // or clicked.
    const stopGlide = useCallback((keepSnapOff = false) => {
        const running = glide.current;
        if (!running) return;
        glide.current = null;
        window.cancelAnimationFrame(running.frame);
        if (!keepSnapOff) running.viewport.style.removeProperty('scroll-snap-type');
    }, []);

    const centerOn = useCallback((key, animate = false) => {
        nativeScroll.current = false;
        window.clearTimeout(scrollTimer.current);
        const viewport = viewportRef.current;
        const slide = viewport?.querySelector(`[${keyAttribute}="${key}"]`);
        if (!viewport?.clientWidth || !slide) return;
        // Already gliding there: a plain re-centre must not cut the glide short.
        if (!animate && glide.current?.key === key) return;

        stopGlide();
        const from = viewport.scrollLeft;
        const maxLeft = viewport.scrollWidth - viewport.clientWidth;
        const target = Math.max(0, Math.min(maxLeft, from + horizontalCenter(slide) - horizontalCenter(viewport)));
        if (Math.abs(target - from) < 1) return;

        if (!animate || prefersReducedMotion()) {
            viewport.scrollTo({ left: target, behavior: 'instant' });
            frameCallback.current?.(viewport);
            return;
        }

        // Snapping would pull every intermediate position back to a slide.
        viewport.style.scrollSnapType = 'none';
        const duration = glideDuration(target - from);
        const running = { key, viewport, frame: 0, start: null };
        const step = now => {
            // Count the first frame as already one frame in, so motion starts at once.
            if (running.start === null) running.start = now - 1000 / 60;
            const progress = Math.min(1, (now - running.start) / duration);
            viewport.scrollLeft = from + (target - from) * easeOutQuart(progress);
            frameCallback.current?.(viewport);
            if (progress < 1) {
                running.frame = window.requestAnimationFrame(step);
            } else if (glide.current === running) {
                glide.current = null;
                viewport.style.removeProperty('scroll-snap-type');
            }
        };
        glide.current = running;
        running.frame = window.requestAnimationFrame(step);
    }, [keyAttribute, stopGlide]);

    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        const observer = new ResizeObserver(() => {
            if (!glide.current && !nativeScroll.current && !mouseDrag.current?.moved) centerOn(wantedRef.current);
        });
        observer.observe(viewport);
        return () => {
            observer.disconnect();
            window.clearTimeout(scrollTimer.current);
            stopGlide();
        };
    }, [centerOn, stopGlide, wantedRef]);

    const settleScroll = () => {
        window.clearTimeout(scrollTimer.current);
        if (glide.current || touching.current || mouseDrag.current?.moved) return;
        if (!nativeScroll.current) {
            // A focus or resize during scrolling can interrupt the final snap.
            centerOn(wantedRef.current);
            return;
        }
        nativeScroll.current = false;
        const closest = findClosest(viewportRef.current);
        if (closest) choose.current(closest);
    };

    const waitForScroll = () => {
        if (glide.current || touching.current || mouseDrag.current?.moved) return;
        window.clearTimeout(scrollTimer.current);
        scrollTimer.current = window.setTimeout(settleScroll, SCROLL_SETTLE_MS);
    };

    const finishTouch = event => {
        if (event.touches.length) return;
        touching.current = false;
        waitForScroll();
    };

    // How fast the pointer was moving the rail when released, in px/ms
    // (positive scrolls towards later slides).
    const releaseVelocity = (samples, now) => {
        const recent = samples.filter(sample => now - sample.t <= VELOCITY_WINDOW_MS);
        if (recent.length < 2) return 0;
        const first = recent[0];
        const last = recent[recent.length - 1];
        return (first.x - last.x) / Math.max(1, last.t - first.t);
    };

    const finishDrag = event => {
        const drag = mouseDrag.current;
        if (!drag || drag.id !== event.pointerId) return;
        mouseDrag.current = null;
        const viewport = event.currentTarget;
        if (!drag.moved) {
            // A click that starts no glide of its own lets snapping back on.
            window.setTimeout(() => {
                if (!glide.current && !mouseDrag.current) viewport.style.removeProperty('scroll-snap-type');
            });
            return;
        }

        let closest = findClosest(viewport);
        // A quick flick that did not cross half a slide still moves on by one.
        const velocity = releaseVelocity(drag.samples, event.timeStamp);
        if (closest === wantedRef.current && Math.abs(velocity) >= FLICK_SPEED) {
            const keys = slidesOf(viewport).map(slide => slide.getAttribute(keyAttribute));
            closest = keys[keys.indexOf(closest) + Math.sign(velocity)] ?? closest;
        }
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
            if (event.deltaX || (event.shiftKey && event.deltaY)) {
                stopGlide();
                nativeScroll.current = true;
            }
        },
        onTouchStart: () => {
            stopGlide();
            touching.current = true;
            window.clearTimeout(scrollTimer.current);
        },
        onTouchEnd: finishTouch,
        onTouchCancel: finishTouch,
        onPointerDown: event => {
            if (event.pointerType !== 'mouse') {
                stopGlide();
                nativeScroll.current = true;
                return;
            }
            if (event.button !== 0) return;
            stopGlide(true);
            nativeScroll.current = false;
            suppressClick.current = false;
            mouseDrag.current = {
                id: event.pointerId,
                x: event.clientX,
                left: event.currentTarget.scrollLeft,
                moved: false,
                samples: [{ x: event.clientX, t: event.timeStamp }]
            };
        },
        onPointerMove: event => {
            const drag = mouseDrag.current;
            if (!drag || drag.id !== event.pointerId) return;
            const delta = drag.x - event.clientX;
            const viewport = event.currentTarget;
            drag.samples.push({ x: event.clientX, t: event.timeStamp });
            if (drag.samples.length > 8) drag.samples.shift();
            if (!drag.moved) {
                if (Math.abs(delta) < DRAG_THRESHOLD) return;
                drag.moved = true;
                viewport.setPointerCapture(event.pointerId);
                viewport.dataset.dragging = 'true';
                viewport.style.scrollSnapType = 'none';
            }
            event.preventDefault();
            viewport.scrollTo({ left: drag.left + delta, behavior: 'instant' });
            frameCallback.current?.(viewport);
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
