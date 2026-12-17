import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { testBrowserOptions } from '../helpers/browser.mjs';
import { createProductionHarness } from './helpers/productionHarness.mjs';

test('on a computer the navbar search keeps its place while a reloaded page loads its cards', async t => {
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));
    const harness = await createProductionHarness({ port, bindings: { CORS_ORIGINS: `http://127.0.0.1:${port}` } });
    t.after(() => harness.dispose());
    await harness.run(`INSERT INTO competitions (id, title, url, category) VALUES
        (111, '数据分析', 'https://example.invalid/1', '实训平台'),
        (112, '电子商务', 'https://example.invalid/2', '竞赛平台')`);
    const browser = await chromium.launch(testBrowserOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(value => {
        localStorage.setItem('authToken', value);
        // Every distinct horizontal box the search takes from the first frame on.
        window.searchBoxes = [];
        const sample = () => {
            const box = document.querySelector('.dashboard-navbar-search')?.getBoundingClientRect();
            const key = box && `${Math.round(box.left)}/${Math.round(box.width)}`;
            if (key && window.searchBoxes.at(-1) !== key) window.searchBoxes.push(key);
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    }, harness.token);
    const arrange = page.getByRole('button', { name: '分类排列', exact: true });

    await page.goto((await harness.miniflare.ready).href);
    await arrange.waitFor();
    await page.reload();
    await arrange.waitFor();
    await page.getByText('数据分析').first().waitFor();
    await page.waitForTimeout(500);
    const boxes = await page.evaluate(() => window.searchBoxes);
    assert.equal(boxes.length, 1, `the search moved: ${boxes.join(' → ')}`);
});
