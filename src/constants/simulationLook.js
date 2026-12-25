import { CARD_STYLES } from './cardStyles.js';
import { THEMES } from './themes.js';

// The look of a module card on the race homepage (/race/<id>), chosen while the race is
// arranged. Shared by the editor, the race page and the server's validation.
// Two suites: ITMC 官方 repeats the three student homepages QT100103 has had, MCGo uses the
// card styles and icons of the MCGo dashboard. A missing key keeps the suite's default for
// the module's position; with no look at all that is the original student/index.jsp.
const hex = rgb => '#' + rgb.split(' ').map(n => Number(n).toString(16).padStart(2, '0')).join('');
const PLAIN_GREY = '#e0e5e9';
const GRADIENT_TONES = [['#50aaf9', '天蓝'], ['#a98cd9', '淡紫'], ['#26c6da', '青色']];
const BADGE_TONES = [['#5eb0f8', '天蓝'], ['#f9ca44', '明黄'], ['#3ac9dc', '青色'], ['#ef716a', '珊瑚红'], ['#5acc97', '翠绿']];
const MCGO_TONES = Object.values(THEMES).map(theme => [hex(theme.rgb), theme.label]);

export const LOOK_SUITES = [
    { id: 'itmc', name: 'ITMC 官方', icons: Array.from({ length: 18 }, (_, i) => String(i + 1).padStart(2, '0')),
        styles: [
            // student/index.jsp, index_bak20230428.jsp and index_old.jsp. `first` tones follow the position.
            { id: 'classic', name: '渐变', tones: [...GRADIENT_TONES, ...BADGE_TONES.slice(1, 2), ...BADGE_TONES.slice(3)], first: 3 },
            { id: 'badge', name: '圆标', tones: [...BADGE_TONES, GRADIENT_TONES[1]], first: 5 },
            { id: 'plain', name: '白卡', tones: [[PLAIN_GREY, '浅灰'], ...GRADIENT_TONES, ...BADGE_TONES.slice(1, 2), ...BADGE_TONES.slice(3)], first: 1 }
        ] },
    { id: 'mcgo', name: 'MCGo', icons: null,
        styles: CARD_STYLES.map(({ key, label }) => ({ id: key, name: label, tones: MCGO_TONES, first: MCGO_TONES.length })) }
];
const STYLES = new Map(LOOK_SUITES.flatMap(suite => suite.styles.map(style => [style.id, { ...style, suite: suite.id }])));

// Icons and order of the original homepage, and MCGo's own for its suite.
const POSITION_ICONS = {
    itmc: ['03', '05', '18', '06', '16', '17', '09', '10'],
    mcgo: ['sys:trophy', 'sys:target', 'sys:rocket', 'sys:bulb', 'sys:book', 'sys:globe', 'sys:puzzle', 'sys:code']
};
const ORIGINAL_ENDS = { '#50aaf9': '#93cafb', '#a98cd9': '#cab8e7', '#26c6da': '#79dce8' };

// An uploaded icon travels inside the race: twelve of them must fit one 1MB request.
export const LOOK_ICON_BYTES = 30 * 1024;
const UPLOADED = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_UPLOADED_LENGTH = Math.ceil(LOOK_ICON_BYTES / 3) * 4 + 40;
const isUpload = icon => icon.startsWith('data:');
const suiteOfIcon = icon => icon.startsWith('sys:') ? 'mcgo' : 'itmc';

/** The chosen keys only, null when nothing was chosen, undefined when the input is invalid. */
export function cleanLook(input) {
    if (input === null || input === undefined) return null;
    if (typeof input !== 'object' || Array.isArray(input)) return undefined;
    const look = {};
    const { icon, tone, style } = input;
    if (icon !== undefined) {
        if (typeof icon !== 'string' || !(LOOK_SUITES[0].icons.includes(icon) || /^sys:[a-z]{2,20}$/.test(icon)
            || (icon.length <= MAX_UPLOADED_LENGTH && UPLOADED.test(icon)))) return undefined;
        look.icon = icon;
    }
    if (tone !== undefined) {
        if (typeof tone !== 'string' || !/^#[0-9a-f]{6}$/i.test(tone)) return undefined;
        look.tone = tone.toLowerCase();
    }
    if (style !== undefined) {
        if (!STYLES.has(style)) return undefined;
        look.style = style;
    }
    return Object.keys(look).length ? look : null;
}

/** Changes the style. Moving to the other suite keeps an uploaded icon but not the old suite's icon and colour. */
export function withStyle(look, style) {
    const { icon, tone } = look || {};
    if (STYLES.get(look?.style ?? 'classic').suite === STYLES.get(style).suite) {
        const next = { ...look, style };
        // White icons would vanish on the grey that only 白卡 offers.
        if (tone === PLAIN_GREY && style !== 'plain') delete next.tone;
        return next;
    }
    const custom = tone && ![...STYLES.values()].some(({ tones }) => tones.some(([value]) => value === tone));
    return { ...(icon && isUpload(icon) ? { icon } : {}), ...(custom ? { tone } : {}), style };
}

const channels = value => [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16));
const mix = (value, target, amount) => '#' + channels(value)
    .map(c => Math.round(c + (target - c) * amount).toString(16).padStart(2, '0')).join('');
function luminance(value) {
    const [r, g, b] = channels(value).map(c => c / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** What a card shows: the chosen look over the default one for its position. */
export function resolveLook(look, index) {
    const style = STYLES.get(look?.style) ?? STYLES.get('classic');
    const defaults = POSITION_ICONS[style.suite];
    const icon = look?.icon && (isUpload(look.icon) || suiteOfIcon(look.icon) === style.suite)
        ? look.icon : defaults[index % defaults.length];
    const tone = look?.tone ?? style.tones[index % style.first][0];
    let deep = tone;
    while (luminance(deep) > 0.15) deep = mix(deep, 0, 0.08);
    // MCGo's 流光 fills the whole card: dark text on a lightening fill, or white on a darkening one.
    const filled = style.id === 'gradient';
    const dark = luminance(tone) > (filled ? 0.3 : 0.55);
    return {
        icon, tone, style: style.id, suite: style.suite, tones: style.tones, uploaded: isUpload(icon),
        // null for a MCGo icon, which is drawn by its component.
        iconUrl: isUpload(icon) ? icon : icon.startsWith('sys:') ? null
            : `/simulation/${style.id === 'badge' ? 'icons-white' : 'icons'}/icon-${icon}.png`,
        colors: {
            '--look-start': tone, '--look-end': filled ? mix(tone, dark ? 255 : 0, 0.35) : ORIGINAL_ENDS[tone] ?? mix(tone, 255, 0.35),
            '--look-on': dark ? '#24364d' : '#fff', '--look-deep': deep,
            // The grey circle of the old homepage, or the picked colour as pale as that grey.
            '--look-circle': tone === PLAIN_GREY ? tone : mix(tone, 255, 0.7),
            '--contest-theme-rgb': channels(tone).join(' ')
        }
    };
}
