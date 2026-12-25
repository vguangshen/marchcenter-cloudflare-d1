export const numerals = '一二三四五六七八九十'.split('').concat('十一', '十二');

const beijing = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

export function fullTime(value) {
    const date = new Date(value);
    if (!value || !Number.isFinite(date.getTime())) return '—';
    const part = Object.fromEntries(beijing.formatToParts(date).map(p => [p.type, p.value]));
    return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}:${part.second}`;
}
