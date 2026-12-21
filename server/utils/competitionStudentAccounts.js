import { createHash } from 'node:crypto';
import { gbkCode } from './officialCompat/ticketCodec.js';

// The suffix is taken from the server-generated event/module ID, never a client request ID.
function part(text, limit) {
    const clean = text.normalize('NFKC').replace(/[^\p{L}\p{N}\p{M} ._-]+/gu, '_').trim();
    return clean.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trim() || '_';
}

// GB2312 level-1 hanzi are ordered by pinyin, so each initial starts at a known code.
const PINYIN_STARTS = [[0xB0A1, 'a'], [0xB0C5, 'b'], [0xB2C1, 'c'], [0xB4EE, 'd'], [0xB6EA, 'e'], [0xB7A2, 'f'],
    [0xB8C1, 'g'], [0xB9FE, 'h'], [0xBBF7, 'j'], [0xBFA6, 'k'], [0xC0AC, 'l'], [0xC2E8, 'm'], [0xC4C3, 'n'],
    [0xC5B6, 'o'], [0xC5BE, 'p'], [0xC6DA, 'q'], [0xC8BB, 'r'], [0xC8F6, 's'], [0xCBFA, 't'], [0xCDDA, 'w'],
    [0xCEF4, 'x'], [0xD1B9, 'y'], [0xD4D1, 'z']];
const PINYIN_END = 0xD7F9;

// 电子商务师竞赛系统 → dzswsjsxt. Letters and digits stay; a character outside
// GB2312 level 1 (rare hanzi, symbols) is dropped.
export function pinyinInitials(text) {
    let result = '';
    for (const char of String(text).normalize('NFKC')) {
        if (/[A-Za-z0-9_-]/.test(char)) { result += char; continue; }
        if (/[\s.]/.test(char)) { result += '_'; continue; }
        const code = char.codePointAt(0) >= 0x80 ? gbkCode(char) : null;
        if (code === null || code < PINYIN_STARTS[0][0] || code > PINYIN_END) continue;
        result += PINYIN_STARTS.findLast(([start]) => code >= start)[1];
    }
    return result.replace(/_{2,}/g, '_').replace(/^_|_$/g, '');
}

function asciiPart(text, limit) {
    return pinyinInitials(text).slice(0, limit).replace(/_$/, '') || 'x';
}

// Two Chinese usernames can share initials (张三, 章三 → zs), so they keep a short hash of the original.
function asciiOwner(username) {
    const initials = asciiPart(username, 28);
    if (/^[A-Za-z0-9._-]+$/.test(username)) return initials;
    return initials + createHash('sha256').update(username).digest('hex').slice(0, 4);
}

// Platform account names hold only letters, digits, '-' and '_': Chinese becomes pinyin initials.
export function competitionName(role, username, title, id) {
    const owner = asciiOwner(username);
    const suffix = id.replaceAll('-', '').slice(0, 12);
    return role + '-' + owner + '-' + asciiPart(title, 47 - owner.length) + '-' + suffix;
}

// The names of races created before pinyin naming, whose platform accounts already exist.
export function legacyCompetitionName(role, username, title, id) {
    const owner = part(username, 32);
    const suffix = id.replaceAll('-', '').slice(0, 12);
    return role + '-' + owner + '-' + part(title, 47 - owner.length) + '-' + suffix;
}

export const PINYIN_NAMING = 2;

export function platformNames(username, title, id) {
    return { className: competitionName('BJ', username, title, id),
        teacherUserName: competitionName('JS', username, title, id), naming: PINYIN_NAMING };
}

export function isCompetitionName(value, role) {
    return typeof value === 'string' && value.length <= 64 && value.startsWith(role + '-')
        && /^(?:BJ|JS|XS)-[\p{L}\p{N}\p{M} ._-]+-[\p{L}\p{N}\p{M} ._-]+-[a-f0-9]{12}$/u.test(value);
}

export const COMPETITION_STUDENT_SUFFIX = '-BS';

export function isNamedCompetitionStudentAccount(value) {
    if (isCompetitionName(value, 'XS')) return true;
    return typeof value === 'string' && value.length > COMPETITION_STUDENT_SUFFIX.length
        && value.length <= 64 + COMPETITION_STUDENT_SUFFIX.length && value.endsWith(COMPETITION_STUDENT_SUFFIX)
        && !/[\p{Cc}\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value);
}
