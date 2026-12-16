// The suffix is taken from the server-generated event/module ID, never a client request ID.
function part(text, limit) {
    const clean = text.normalize('NFKC').replace(/[^\p{L}\p{N}\p{M} ._-]+/gu, '_').trim();
    return clean.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trim() || '_';
}

export function competitionName(role, username, title, id) {
    const owner = part(username, 32);
    const suffix = id.replaceAll('-', '').slice(0, 12);
    return role + '-' + owner + '-' + part(title, 47 - owner.length) + '-' + suffix;
}

export function platformNames(username, title, id) {
    return { className: competitionName('BJ', username, title, id),
        teacherUserName: competitionName('JS', username, title, id) };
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
