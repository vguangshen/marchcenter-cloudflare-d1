import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanLook, LOOK_SUITES, resolveLook, withStyle } from '../src/constants/simulationLook.js';

test('module look: without a choice a card keeps the original icon and colours of its position', () => {
    const cards = Array.from({ length: 12 }, (_, i) => resolveLook(null, i));
    assert.deepEqual(cards.map(c => c.icon), ['03', '05', '18', '06', '16', '17', '09', '10', '03', '05', '18', '06']);
    assert.deepEqual(cards.slice(0, 4).map(c => [c.colors['--look-end'], c.colors['--look-start'], c.colors['--look-on']]), [
        ['#93cafb', '#50aaf9', '#fff'], ['#cab8e7', '#a98cd9', '#fff'], ['#79dce8', '#26c6da', '#fff'], ['#93cafb', '#50aaf9', '#fff']]);
});

test('module look: changing suite drops the old icon and preset colour, keeping uploads and custom colours', () => {
    assert.deepEqual(withStyle({ icon: '12', tone: '#50aaf9' }, 'guochao'), { style: 'guochao' });
    const own = { icon: 'data:image/png;base64,AAAA', tone: '#123456' };
    assert.deepEqual(withStyle(own, 'cyber'), { ...own, style: 'cyber' });
    assert.deepEqual(withStyle({ icon: '12', tone: '#e0e5e9', style: 'plain' }, 'badge'), { icon: '12', style: 'badge' });
    assert.equal(resolveLook({ icon: '12', style: 'solid' }, 0).icon, 'sys:trophy');
});

test('module look: every offered choice is accepted, and text stays readable on every 流光 colour', () => {
    const luminance = hex => [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
        return sum + weight * (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
    for (const { styles } of LOOK_SUITES) for (const { id: style, tones } of styles) for (const [tone] of tones) {
        assert.deepEqual(cleanLook({ style, tone }), { tone, style });
        if (style !== 'gradient') continue;
        const { colors } = resolveLook({ style, tone }, 0);
        const text = luminance(colors['--look-on'] === '#fff' ? '#ffffff' : colors['--look-on']);
        for (const fill of [colors['--look-start'], colors['--look-end']]) {
            const [low, high] = [text, luminance(fill)].sort((a, b) => a - b);
            assert.ok((high + 0.05) / (low + 0.05) >= 3, tone + ' ' + fill);
        }
    }
});
