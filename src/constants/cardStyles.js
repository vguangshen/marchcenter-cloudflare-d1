// Visual styles a competition card can use. The server accepts the same keys
// (server/routes/competitions.js) and stores anything else as 'glass'.
export const DEFAULT_CARD_STYLE = 'glass';

export const CARD_STYLES = [
    { key: 'glass', label: '毛玻璃', description: '半透明磨砂，透出壁纸' },
    { key: 'solid', label: '实底', description: '不透明纯净底色，信息最清晰' },
    { key: 'gradient', label: '渐变', description: '主题色铺满，醒目突出' },
    { key: 'outline', label: '描边', description: '主题色细边与顶部色条，轻盈' },
    { key: 'neon', label: '霓虹', description: '深色底与发光边框，夜间感' },
    { key: 'ticket', label: '票券', description: '票根造型，虚线撕口' }
];

export function normalizeCardStyle(value) {
    return CARD_STYLES.some(style => style.key === value) ? value : DEFAULT_CARD_STYLE;
}
