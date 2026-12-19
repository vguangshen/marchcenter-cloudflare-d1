// The server sends score wait times relative to its own clock; fix them to this
// device's clock the first time each answer is seen, so a wrong device clock
// does not skew the countdown or the next check.
const fixed = new WeakMap();

export function waitTimes(wait) {
    if (!wait || typeof wait !== 'object' || !Number.isFinite(wait.expectedInMs)) return null;
    if (!fixed.has(wait)) {
        const at = Date.now();
        fixed.set(wait, {
            expectedAt: at + wait.expectedInMs,
            slowAfter: at + (Number.isFinite(wait.slowInMs) ? wait.slowInMs : wait.expectedInMs),
            nextCheckAt: Number.isFinite(wait.nextCheckInMs) ? at + wait.nextCheckInMs : null
        });
    }
    return fixed.get(wait);
}

export function formatCountdown(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(seconds / 60);
    return minutes >= 60 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
        : `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}
