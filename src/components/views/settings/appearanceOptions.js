import { Cloud, Palette, PartyPopper, Sparkles, Snowflake, Ghost, Moon, Ship, CircleDot, Umbrella } from 'lucide-react';

export const EFFECT_MODES = [
    {
        id: 'default', short: '默认',
        icon: Sparkles,
        label: '默认效果',
        desc: '静态竞赛场景',
        accent: 'from-indigo-500 to-slate-800'
    },
    {
        id: 'immersive', short: '节日',
        icon: PartyPopper,
        label: '沉浸式节日场景',
        desc: '选择一个节日氛围',
        accent: 'from-fuchsia-500 to-purple-600'
    },
    {
        id: 'wallpaper', short: '壁纸',
        icon: Cloud,
        label: 'Bing 壁纸引擎',
        desc: '每日壁纸与手动上传',
        accent: 'from-sky-500 to-cyan-500'
    },
    {
        id: 'color', short: '主色调',
        icon: Palette,
        label: '手动选择主色调',
        desc: '滑动切换竞赛主题',
        accent: 'from-amber-400 to-rose-500'
    }
];

export const IMMERSIVE_OPTIONS = [
    { id: 'christmas', icon: Snowflake, label: '圣诞雪夜', desc: '物理积雪', color: 'red' },
    { id: 'lunar_new_year', icon: PartyPopper, label: '农历新年', desc: '烟花灯笼', color: 'orange' },
    { id: 'halloween', icon: Ghost, label: '万圣前夜', desc: '幽灵蝙蝠', color: 'purple' },
    { id: 'mid_autumn', icon: Moon, label: '中秋佳节', desc: '明月孔明灯', color: 'blue' },
    { id: 'dragon_boat', icon: Ship, label: '端午安康', desc: '龙舟粽子', color: 'teal' },
    { id: 'yuanxiao', icon: CircleDot, label: '闹元宵', desc: '汤圆灯谜', color: 'pink' },
    { id: 'qingming', icon: Umbrella, label: '清明雨上', desc: '烟雨纸鸢', color: 'gray' }
];

export function selectMode(mode, settings) {
    if (mode === 'wallpaper') return {
        effectMode: mode,
        immersive: null,
        backgroundMode: settings.backgroundMode === 'wallpaper' ? 'wallpaper' : 'bing'
    };
    return {
        effectMode: mode,
        immersive: mode === 'immersive' ? (IMMERSIVE_OPTIONS.find(item => item.id === settings.immersive) || IMMERSIVE_OPTIONS[0]).id : null,
        backgroundMode: 'default',
        wallpaperId: null,
        wallpaperVersion: null,
        themeAccent: null
    };
}

// 壁纸行/上传/同步响应的 theme_accent 是服务端落库的 JSON 字符串；
// 选择壁纸时必须把它带进 onSave 载荷，否则 App 内仍沿用上一张壁纸的
// 旧 accent，直到整页刷新才纠正。
export const parseThemeAccent = (value) => {
    if (!value) return null;
    if (typeof value === 'object') return value;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
};

export function wallpaperSelection(wallpaper, backgroundMode = 'wallpaper') {
    return {
        effectMode: 'wallpaper',
        immersive: null,
        backgroundMode,
        wallpaperId: Number(wallpaper.id),
        wallpaperVersion: wallpaper.content_hash,
        themeAccent: parseThemeAccent(wallpaper.theme_accent)
    };
}
