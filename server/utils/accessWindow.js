function instant(value, stored) {
    if (value == null || value === '') return null;
    const timestamp = typeof value === 'string' ? value.replace(' ', 'T') : '';
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);
    const date = new Date(zoned ? timestamp : stored ? timestamp + 'Z' : NaN);
    if (Number.isNaN(date.getTime())) {
        throw Object.assign(new Error('开放时间格式无效，请提供含时区的日期时间'), { status: 400 });
    }
    return date;
}

export function parseAccessWindow(rule, { stored = false } = {}) {
    const unlockTime = instant(rule.unlockTime, stored);
    const lockTime = instant(rule.lockTime, stored);
    if (unlockTime && lockTime && unlockTime >= lockTime) {
        throw Object.assign(new Error('结束时间必须晚于开始时间'), { status: 400 });
    }
    return { unlockTime, lockTime };
}
