// Visual styles a competition card can use. The server accepts the same keys
// (server/routes/competitions.js) and stores anything else as 'glass'.
export const DEFAULT_CARD_STYLE = 'glass';

export const CARD_STYLES = [
    { key: 'glass', label: '毛玻璃', description: '半透明磨砂，透出壁纸' },
    { key: 'cyber', label: '赛博朋克', description: '切角霓虹边框，扫描线与故障字' },
    { key: 'aurora', label: '极光', description: '夜空星点，极光缓缓流动' },
    { key: 'holo', label: '镭射', description: '幻彩镭射膜，光泽随时间扫过' },
    { key: 'guochao', label: '国潮', description: '宣纸金线，祥云与朱红印章' },
    { key: 'pixel', label: '像素', description: '8-bit 阶梯边角与硬朗投影' },
    { key: 'gradient', label: '流光', description: '主题色铺满，光斑缓慢游移' },
    { key: 'ticket', label: '票券', description: '入场券造型，撕口与印戳' },
    { key: 'solid', label: '简约', description: '不透明纯净底色，信息最清晰' }
];

// Styles that were offered before and now map to their closest successor.
const RETIRED_CARD_STYLES = new Map([['neon', 'cyber'], ['outline', 'solid']]);

export function normalizeCardStyle(value) {
    if (CARD_STYLES.some(style => style.key === value)) return value;
    return RETIRED_CARD_STYLES.get(value) || DEFAULT_CARD_STYLE;
}
