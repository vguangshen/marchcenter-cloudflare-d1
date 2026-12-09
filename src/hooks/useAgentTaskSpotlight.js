import { useCallback, useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../utils/motionPreferences';

// How long the returned task's card glows before it settles back.
const SPOTLIGHT_DURATION_MS = 7_000;
// The card is lazy-loaded and may still be revealing when the page opens.
const FIND_TIMEOUT_MS = 8_000;
// Fallback for browsers without `scrollend`.
const SCROLL_SETTLE_MS = 900;

function findCard(id) {
    return document.querySelector(`[data-agent-task-id="${CSS.escape(String(id))}"]`);
}

function isFullyVisible(element) {
    const rect = element.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight && rect.height > 0;
}

function waitForCard(id, signal) {
    return new Promise(resolve => {
        const found = findCard(id);
        if (found) return resolve(found);
        let frame = 0;
        const timer = window.setTimeout(() => finish(null), FIND_TIMEOUT_MS);
        const observer = new MutationObserver(() => {
            if (frame) return;
            frame = window.requestAnimationFrame(() => {
                frame = 0;
                const card = findCard(id);
                if (card) finish(card);
            });
        });
        function finish(card) {
            window.clearTimeout(timer);
            window.cancelAnimationFrame(frame);
            observer.disconnect();
            signal.removeEventListener('abort', onAbort);
            resolve(card);
        }
        function onAbort() { finish(null); }
        signal.addEventListener('abort', onAbort);
        observer.observe(document.body, { childList: true, subtree: true });
    });
}

function waitForScrollEnd(signal) {
    return new Promise(resolve => {
        const timer = window.setTimeout(finish, SCROLL_SETTLE_MS);
        function finish() {
            window.clearTimeout(timer);
            window.removeEventListener('scrollend', finish, true);
            signal.removeEventListener('abort', finish);
            resolve();
        }
        window.addEventListener('scrollend', finish, true);
        signal.addEventListener('abort', finish);
    });
}

/**
 * Brings the agent task the user just came back from into view and makes its
 * card glow for a few seconds, so they can find it again after the platform
 * sends them back to a freshly loaded dashboard.
 */
export function useAgentTaskSpotlight() {
    const [spotlightId, setSpotlightId] = useState(null);
    const runRef = useRef(null);

    useEffect(() => () => {
        runRef.current?.abort();
    }, []);

    const spotlightAgentTask = useCallback(async (id, { center = true } = {}) => {
        runRef.current?.abort();
        const controller = new AbortController();
        runRef.current = controller;
        const { signal } = controller;
        setSpotlightId(null);

        const card = await waitForCard(id, signal);
        if (!card || signal.aborted) return;

        // Stop steering as soon as the user scrolls on their own.
        let userMoved = false;
        const markUserMoved = () => { userMoved = true; };
        const inputEvents = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
        for (const type of inputEvents) window.addEventListener(type, markUserMoved, { passive: true, signal });

        const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
        if (center || !isFullyVisible(card)) {
            card.scrollIntoView({ block: center ? 'center' : 'nearest', inline: 'nearest', behavior });
            await waitForScrollEnd(signal);
            if (signal.aborted) return;
            // Content above the card (banners, other modules) can still grow
            // while the page settles; nudge once more if that pushed it away.
            if (!userMoved && card.isConnected && !isFullyVisible(card)) {
                card.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
            }
        }
        for (const type of inputEvents) window.removeEventListener(type, markUserMoved);
        // A frame between clearing and setting restarts the glow when the
        // same card is spotlighted twice in a row.
        await new Promise(resolve => window.requestAnimationFrame(resolve));
        if (signal.aborted || !card.isConnected) return;

        setSpotlightId(id);
        const timer = window.setTimeout(() => {
            if (runRef.current === controller) setSpotlightId(null);
        }, SPOTLIGHT_DURATION_MS);
        signal.addEventListener('abort', () => window.clearTimeout(timer));
    }, []);

    return { spotlightId, spotlightAgentTask };
}
