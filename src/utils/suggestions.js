// Loose text matching for "pick an existing value or type a new one" inputs.
// NFKC folds full-width letters/digits/punctuation to half-width, so "ＩＴＭＣ" matches "ITMC".
export function normalizeSuggestionText(value) {
    return String(value ?? '').normalize('NFKC').toLocaleLowerCase('zh-CN').replace(/\s+/g, ' ').trim();
}

/** Trimmed, de-duplicated (loosely) values in their original order; first spelling wins. */
export function uniqueSuggestions(values) {
    const seen = new Set();
    const result = [];
    for (const raw of values || []) {
        const value = String(raw ?? '').trim();
        const key = normalizeSuggestionText(value);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        result.push(value);
    }
    return result;
}

/**
 * Suggestions matching `query`: prefix matches first, then substring matches,
 * each group in the original order. An empty query returns every suggestion.
 */
export function filterSuggestions(values, query) {
    const items = uniqueSuggestions(values);
    const needle = normalizeSuggestionText(query);
    if (!needle) return items;
    const prefix = [];
    const contains = [];
    for (const item of items) {
        const key = normalizeSuggestionText(item);
        if (key.startsWith(needle)) prefix.push(item);
        else if (key.includes(needle)) contains.push(item);
    }
    return [...prefix, ...contains];
}

/** True when `query` already equals one of the suggestions (loosely). */
export function hasExactSuggestion(values, query) {
    const needle = normalizeSuggestionText(query);
    return Boolean(needle) && (values || []).some(item => normalizeSuggestionText(item) === needle);
}
