// The student race arena is its own page: /race/<raceId>[?module=<moduleId>].
// Kept free of browser globals at import time: the Worker imports it too.
export const RACE_ID = /^[A-Za-z0-9-]{1,64}$/;
const RACE_PATH = /^\/race\/([A-Za-z0-9-]{1,64})\/?$/;
export const LOGIN_RETURN_KEY = 'mcgo.loginReturn';
const LOGIN_RETURN_MS = 30 * 60 * 1000;

export function raceUrl(raceId, moduleId = null) {
    const path = '/race/' + encodeURIComponent(raceId);
    return moduleId == null || moduleId === '' ? path : path + '?module=' + encodeURIComponent(moduleId);
}

/** The arena an entry document's URL names: its own path, or an old /?simulation=<id> product return. */
export function legacyRaceUrl(url) {
    if (url.pathname !== '/' && url.pathname !== '/index.html') return null;
    const id = url.searchParams.get('simulation');
    return id && RACE_ID.test(id) ? raceUrl(id) : null;
}

export function readRaceRoute(url) {
    const match = RACE_PATH.exec(url.pathname);
    if (!match) return null;
    return { raceId: match[1], moduleId: url.searchParams.get('module') || null };
}

// No session in this tab: the arena sends the student to the normal sign-in
// page, which brings them back here after a successful login.
export function rememberLoginReturn(path) {
    clearRaceFromHome();
    try { sessionStorage.setItem(LOGIN_RETURN_KEY, JSON.stringify({ path, at: Date.now() })); } catch { /* storage disabled */ }
}

export function clearLoginReturn() {
    try { sessionStorage.removeItem(LOGIN_RETURN_KEY); } catch { /* storage disabled */ }
}

export function takeLoginReturn() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(LOGIN_RETURN_KEY) || 'null'); } catch { /* storage disabled */ }
    clearLoginReturn();
    if (typeof saved?.path !== 'string' || !(Date.now() - saved.at < LOGIN_RETURN_MS)) return null;
    // Only an arena on this site: never an open redirect.
    try {
        const url = new URL(saved.path, window.location.origin);
        return url.origin === window.location.origin && readRaceRoute(url) ? url.pathname + url.search : null;
    } catch { return null; }
}

// The homepage hands a race over to its arena through this tab's session
// storage; the arena moves the mark into its own history entry. Only then is
// the entry before the arena known to be the homepage, so 返回 can go Back.
const FROM_HOME_KEY = 'mcgo.raceFromHome';
const FROM_HOME_MS = 60 * 1000;
const FROM_HOME_STATE = 'mcgoFromHome';

export function markRaceFromHome(raceId) {
    try { sessionStorage.setItem(FROM_HOME_KEY, JSON.stringify({ raceId: String(raceId), at: Date.now() })); } catch { /* storage disabled */ }
}

export function clearRaceFromHome() {
    try { sessionStorage.removeItem(FROM_HOME_KEY); } catch { /* storage disabled */ }
}

/** On the arena: adopt a hand-off the homepage made for this race into the current history entry. */
export function claimRaceFromHome(raceId) {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(FROM_HOME_KEY) || 'null'); } catch { /* storage disabled */ }
    if (!saved) return;
    clearRaceFromHome();
    if (saved.raceId !== String(raceId) || !(Date.now() - saved.at < FROM_HOME_MS)) return;
    try { window.history.replaceState({ ...(window.history.state || {}), [FROM_HOME_STATE]: true }, ''); } catch { /* history unavailable */ }
}

/** The entry before this arena is the MCGo homepage that opened it. */
export function cameFromHome() {
    return window.history.state?.[FROM_HOME_STATE] === true && window.history.length > 1;
}
