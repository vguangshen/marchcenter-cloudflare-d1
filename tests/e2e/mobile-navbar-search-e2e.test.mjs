import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { testBrowserOptions } from '../helpers/browser.mjs';
import { createProductionHarness } from './helpers/productionHarness.mjs';

async function openPhone(t) {
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));
    const harness = await createProductionHarness({ port, bindings: { CORS_ORIGINS: `http://127.0.0.1:${port}` } });
    t.after(() => harness.dispose());
    const browser = await chromium.launch(testBrowserOptions());
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.addInitScript(value => localStorage.setItem('authToken', value), harness.token);
    await page.goto((await harness.miniflare.ready).href);
    return page;
}

test('on a phone the navbar search takes a tap and sits clear of the page content', async t => {
    const page = await openPhone(t);
    const search = page.getByRole('searchbox', { name: '搜索竞赛或类目...' });
    await search.waitFor();
    const box = await search.boundingBox();
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('aria-label'), { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    assert.equal(hit, '搜索竞赛或类目...', 'nothing covers the search box');
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    assert.equal(await search.evaluate(element => element === document.activeElement), true);
    await page.keyboard.type('abc');
    await page.getByText('没有找到与「abc」匹配的竞赛卡片或智能体任务').waitFor();
    const contentTop = await page.locator('main header').evaluate(element => element.getBoundingClientRect().top);
    assert.ok(contentTop >= box.y + box.height, `page content starts below the search box (${contentTop} < ${box.y + box.height})`);
});

test('on a phone opening user management mounts only that settings tab', async t => {
    const page = await openPhone(t);
    await page.getByRole('button', { name: '系统工具', exact: true }).tap();
    await page.getByRole('button', { name: '用户管理' }).first().tap();
    await page.getByPlaceholder('搜索用户名、邮箱或 IP').waitFor();
    // Past the idle warm-up that mounts every tab on larger screens.
    await page.waitForTimeout(2000);
    // The visible tab, plus the super administrator's default tab the settings page opened on.
    const panels = await page.locator('.settings-panel').evaluateAll(list => list.map(panel => ({
        hidden: panel.hidden, heading: panel.querySelector('h1, h2')?.textContent.trim()
    })));
    assert.deepEqual(panels, [{ hidden: true, heading: 'API 设置AI' }, { hidden: false, heading: '用户管理' }]);
});
