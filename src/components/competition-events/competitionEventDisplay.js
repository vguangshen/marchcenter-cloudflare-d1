const format = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export function dateLabel(value) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? format.format(date) : '—';
}

export function beijingInstant(value) {
    return value ? Date.parse(value + ':00+08:00') : NaN;
}

export function localTime(timestamp) {
    return new Date(timestamp + 8 * 3600000).toISOString().slice(0, 16);
}

export function tableCsv(table) {
    const cell = value => {
        const raw = String(value ?? '');
        // Quoting separates cells; a leading apostrophe keeps Excel formula-like names literal.
        const literal = /^\s*[=+@-]|^[\t\r\n]/u.test(raw) ? "'" + raw : raw;
        return '"' + literal.replaceAll('"', '""') + '"';
    };
    return '\uFEFF' + table.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
