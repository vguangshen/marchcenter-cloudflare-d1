export const TIME_INCREMENT_OPTIONS = [
    { label: '+1小时', amount: 1, unit: 'hours' },
    { label: '+1天', amount: 1, unit: 'days' },
    { label: '+2天', amount: 2, unit: 'days' },
    { label: '+3天', amount: 3, unit: 'days' },
    { label: '+7天', amount: 7, unit: 'days' },
    { label: '+30天', amount: 30, unit: 'days' },
    { label: '+60天', amount: 60, unit: 'days' }
];

export function formatPermissionTime(date) {
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const getNowString = () => formatPermissionTime(new Date());

export function storedDate(value) {
    if (!value) return null;
    const timestamp = String(value).replace(' ', 'T');
    const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp) ? timestamp : timestamp + 'Z');
    return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Whether a card's access window has ended for the signed-in user. The server
 * checks the card's window and the user's own window, so access ends at
 * whichever end comes first.
 */
/**
 * The window the server actually enforces: the card's and the user's own
 * window both apply, so it opens at the later start and ends at the earlier end.
 */
export function effectiveAccessWindow(link, overrideTime) {
    const latest = dates => dates.filter(Boolean).reduce((a, b) => (b > a ? b : a), null);
    const earliest = dates => dates.filter(Boolean).reduce((a, b) => (b < a ? b : a), null);
    return {
        unlockDate: latest([storedDate(link?.unlockTime), storedDate(overrideTime?.unlockTime)]),
        lockDate: earliest([storedDate(link?.lockTime), storedDate(overrideTime?.lockTime)])
    };
}

export function isCardExpired(link, now = Date.now()) {
    return [link?.lockTime, link?._overrideTime?.lockTime]
        .map(storedDate)
        .some(end => end && now > end.getTime());
}

export function inputTimeFromStored(value) {
    const date = storedDate(value);
    return date ? formatPermissionTime(date) : '';
}

export function storedTimeFromInput(value, original) {
    if (!value) return null;
    const previous = storedDate(original);
    // Keep the precise instant for untouched fields, including repeated DST hours.
    if (previous && formatPermissionTime(previous) === value) return previous.toISOString();
    return new Date(value).toISOString();
}

export function permissionRulesForForm(rules = {}) {
    return Object.fromEntries(Object.entries(rules).map(([id, rule]) => [id, {
        ...rule, unlockTime: inputTimeFromStored(rule.unlockTime), lockTime: inputTimeFromStored(rule.lockTime)
    }]));
}

export function permissionRulesForSave(rules, original = {}) {
    return Object.fromEntries(Object.entries(rules).map(([id, rule]) => [id, {
        ...rule,
        unlockTime: storedTimeFromInput(rule.unlockTime, original[id]?.unlockTime),
        lockTime: storedTimeFromInput(rule.lockTime, original[id]?.lockTime)
    }]));
}

export function incrementPermissionTime(value, amount = 1, unit = 'hours') {
    let date = value ? new Date(value) : new Date();
    if (Number.isNaN(date.getTime())) date = new Date();
    if (unit === 'days') date.setDate(date.getDate() + amount);
    else date.setHours(date.getHours() + amount);
    return formatPermissionTime(date);
}

export function getPermissionCounts(allLinks = [], selectedIds = []) {
    const links = Array.isArray(allLinks) ? allLinks : [];
    const selected = new Set((Array.isArray(selectedIds) ? selectedIds : []).map(String));
    const agents = links.filter(link => link?.ssoMethod === 'paasV2');
    const platforms = links.filter(link => link?.ssoMethod !== 'paasV2');
    const countSelected = items => items.filter(item => selected.has(String(item.id))).length;
    return {
        totalPlatform: platforms.length,
        selectedPlatform: countSelected(platforms),
        totalAgent: agents.length,
        selectedAgent: countSelected(agents)
    };
}

export function applySelectedTimeRules(timeRules, selectedIds, batchTime) {
    if (!selectedIds.length || (!batchTime.unlockTime && !batchTime.lockTime)) return timeRules;
    const next = { ...timeRules };
    selectedIds.forEach(id => {
        next[id] = {
            ...next[id],
            ...(batchTime.unlockTime ? { unlockTime: batchTime.unlockTime } : {}),
            ...(batchTime.lockTime ? { lockTime: batchTime.lockTime } : {})
        };
    });
    return next;
}

export function clearSelectedTimeRules(timeRules, selectedIds) {
    const next = { ...timeRules };
    selectedIds.forEach(id => {
        if (!next[id]) return;
        const rule = { ...next[id] };
        delete rule.unlockTime;
        delete rule.lockTime;
        if (Object.keys(rule).length) next[id] = rule;
        else delete next[id];
    });
    return next;
}
