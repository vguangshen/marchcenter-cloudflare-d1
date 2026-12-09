/**
 * The canonical form of a username: Unicode NFKC (full-width letters, digits
 * and the ideographic space typed with a Chinese IME in 全角 mode become their
 * ordinary forms), trimmed. Used when an account is created and when logging
 * in, so 'ｚｈａｎｇ３' and 'zhang3' are the same name.
 */
export function normalizeUsername(value) {
    return String(value ?? '').normalize('NFKC').trim();
}

const toFullWidth = value => value.replace(/[!-~]/g, char => String.fromCharCode(char.charCodeAt(0) + 0xfee0)).replace(/ /g, '\u3000');

/**
 * A canonical name and the full-width spelling an older account may still be
 * stored under (names were not normalized before), for duplicate checks: a new
 * 'zhang3' must not sit next to an existing 'ｚｈａｎｇ３'.
 */
export function usernameSpellings(name) {
    return [...new Set([name, toFullWidth(name)])];
}
