export const COMPETITION_STUDENT_SUFFIX = '-BS';

export function isNamedCompetitionStudentAccount(value) {
    return typeof value === 'string' && value.length > COMPETITION_STUDENT_SUFFIX.length
        && value.length <= 64 + COMPETITION_STUDENT_SUFFIX.length && value.endsWith(COMPETITION_STUDENT_SUFFIX)
        && !/[\p{Cc}\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value);
}
