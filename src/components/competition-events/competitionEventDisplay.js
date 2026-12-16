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

export const EVENT_LABELS = {
    scheduled: '待开赛', open: '进行中', expired: '已到期', inactive: '入口已变更',
    closed: '已结束', preparing: '创建中', failed: '创建失败'
};

export const PROGRESS_LABELS = { unread: '未读通知', seen: '已读未跳转', issued: '已签发入口' };

export function participantCsv(rows) {
    const table = [['教师账号', '状态', '通知已读时间（北京时间）', '入口签发时间（北京时间）'],
        ...rows.map(row => [row.username, PROGRESS_LABELS[row.status], row.seenAt && dateLabel(row.seenAt),
            row.enteredAt && dateLabel(row.enteredAt)])];
    return tableCsv(table);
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
