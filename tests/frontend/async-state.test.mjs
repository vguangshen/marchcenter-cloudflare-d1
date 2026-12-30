import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { testBrowserOptions } from '../helpers/browser.mjs';

let server;
let browser;
let origin;

before(async () => {
    const apiStub = `
        const request = (method, url, body) => window.__testApi(method, url, body, localStorage.getItem('authToken'));
        export const api = { get: url => request('GET',url), post: (url,body) => request('POST',url,body),
            patch: (url,body) => request('PATCH',url,body), put: (url,body) => request('PUT',url,body),
            delete: url => request('DELETE',url), blob: url => request('GET',url),
            stream: (url, options, onEvent) => {
                window.__streamEvent = onEvent;
                return request('POST', url, options?.body ? JSON.parse(options.body) : undefined);
            } };
        export const onUnauthorized = listener => { window.addEventListener('fixture-unauthorized', listener); return () => window.removeEventListener('fixture-unauthorized', listener); };
        export const apiFetch = async url => new URL(url, location.href).pathname.startsWith('/immersive/')
            ? fetch(url)
            : new Response('{}', { headers: { 'Content-Type': 'application/json' } });
        export const changePassword = async body => {
            const previous = localStorage.getItem('authToken');
            const data = await request('POST', '/auth/change-password', body);
            if (previous && data?.token) window.dispatchEvent(new CustomEvent('fixture-token-rotated', { detail: { previous, token: data.token } }));
            return data;
        };
        export const requestEmailBindingCode = email => request('POST', '/users/me/email/code', { email });
        export const bindMyEmail = async (email, code) => (await request('PATCH', '/users/me/email', { email, code }))?.user;
        export const onTokenRotated = listener => { window.addEventListener('fixture-token-rotated', listener); return () => window.removeEventListener('fixture-token-rotated', listener); };
        export const onPasswordChangeRequired = () => () => {};
        export const revokeSession = async token => { (window.__revokedSessions ||= []).push(token); };
        export const stopImpersonationSession = async token => { (window.__stoppedImpersonations ||= []).push(token); };
    `;
    const feedbackStub = `export const feedbackEvents={notify:'fixture-notify',confirm:'fixture-confirm'}; export const notify=(message,type)=>window.__notifications.push({message,type}); export const confirmAction=async options=>{(window.__confirmations ||= []).push(options); return window.__confirmAnswer ?? true;};`;
    const result = await build({
        entryPoints: [path.resolve('tests/frontend/fixtures/async-state-harness.jsx')],
        bundle: true, format: 'esm', write: false, logLevel: 'silent',
        plugins: [{ name: 'vite-raw', setup(builder) {
            // Mirror Vite's `?raw` imports (the layered default scene SVGs).
            builder.onResolve({ filter: /\?raw$/ }, args => ({
                path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw'
            }));
            builder.onLoad({ filter: /.*/, namespace: 'raw' }, async args => ({
                contents: `export default ${JSON.stringify(await readFile(args.path, 'utf8'))};`, loader: 'js'
            }));
        } }, { name: 'fixture-transport', setup(builder) {
            builder.onResolve({ filter: /\/utils\/(api|uiFeedback)(\.js)?$/ }, args => ({ path: args.path.includes('uiFeedback') ? 'feedback' : 'api', namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'api' ? apiStub : feedbackStub }));
        } }]
    });
    const bundle = result.outputFiles[0].text;
    server = http.createServer(async (request, response) => {
        if (/^\/(immersive|default-scene)\/[a-z-]+\.svg$/.test(request.url)) {
            response.setHeader('Content-Type', 'image/svg+xml');
            response.end(await readFile(path.resolve('public' + request.url)));
            return;
        }
        if (/^\/simulation\/(icons\/)?[a-z0-9-]+\.(png|webp)$/.test(request.url)) {
            response.setHeader('Content-Type', 'image/' + request.url.split('.').pop());
            response.end(await readFile(path.resolve('public' + request.url)));
            return;
        }
        response.setHeader('Content-Type', request.url.startsWith('/fixture.js') ? 'text/javascript' : 'text/html');
        response.end(request.url.startsWith('/fixture.js') ? bundle : '<!doctype html><html><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch(testBrowserOptions());
});

after(async () => {
    await browser?.close();
    await new Promise(resolve => server?.close(resolve));
});

test('a dialog resizes from its current height, also when its pane changes back halfway', async () => {
    const page = await browser.newPage({ reducedMotion: 'no-preference' });
    try {
        await page.goto(origin + '/?mode=pane-height');
        const dialog = page.getByRole('dialog');
        await dialog.waitFor();
        const sizes = await dialog.evaluate(async element => {
            const frame = () => new Promise(requestAnimationFrame);
            async function nextAnimation(previous) {
                const end = performance.now() + 1500;
                while (performance.now() < end) {
                    await frame();
                    const animation = element.getAnimations().find(item => item !== previous);
                    if (animation) return animation;
                }
                throw new Error('Dialog did not start a height animation');
            }
            await frame();
            await frame();
            const initial = element.offsetHeight;
            element.querySelector('button').click();
            const shrink = await nextAnimation();
            shrink.pause();
            shrink.currentTime = 100;
            const mid = element.offsetHeight;
            const target = Number.parseFloat(shrink.effect.getKeyframes()[1].height);
            element.querySelector('button').click();
            const grow = await nextAnimation(shrink);
            grow.pause();
            grow.currentTime = 0;
            const reversed = element.offsetHeight;
            grow.finish();
            return { initial, mid, target, reversed, final: element.offsetHeight };
        });
        assert.ok(sizes.mid < sizes.initial && sizes.mid > sizes.target, JSON.stringify(sizes));
        assert.ok(Math.abs(sizes.reversed - sizes.mid) <= 2, JSON.stringify(sizes));
        assert.equal(sizes.final, sizes.initial);
    } finally { await page.close(); }
});

test('simulation: a published module is extended for chosen players and failures can be retried', async () => {
    const page = await browser.newPage({ viewport: { width: 1250, height: 820 } });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            window.sent = [];
            const module = (id, title, extra) => ({ id, title, competitionId: 1, startsAt: Date.now() - 7200000, endsAt: Date.now() - 3600000, readyAt: 1, ...extra });
            const race = { id: 'r', title: '省赛', publishedAt: 1, closedAt: null, modules: [module('m1', '视觉营销'), module('m2', '智能体', { agent: 1 })],
                players: Array.from({ length: 25 }, (_, i) => ({ id: i + 1, username: '选手' + (i + 1) })) };
            window.__simulationApi = (method, url, body) => {
                if (url.includes('/cards')) return { cards: [] };
                if (url.endsWith('/extend')) {
                    window.sent.push({ url, ...body });
                    race.modules[url.includes('m1') ? 0 : 1].endsAt = body.endsAt;
                    return { endsAt: body.endsAt, failed: window.sent.length === 2 ? [{ id: 25, message: '平台忙' }] : [] };
                }
                return { serverNow: Date.now(), races: [race] };
            };
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        const modal = page.locator('.sim');
        await modal.getByRole('button', { name: /比赛记录/ }).click();
        await modal.getByRole('button', { name: '延长时间：视觉营销' }).click();
        const form = modal.getByRole('form', { name: '延长 视觉营销' });
        await form.getByText('延长的选手 25 / 25').click();
        await form.getByLabel('选手1', { exact: true }).uncheck();
        const save = form.getByRole('button', { name: '确认延长' });
        await form.getByLabel('新的结束时间', { exact: true }).fill('2020-01-01T10:00');
        assert.equal(await save.isDisabled(), true);
        await form.getByRole('button', { name: '新的结束时间设为现在' }).click();
        await form.getByRole('button', { name: '新的结束时间增加1小时' }).click();
        await save.click();
        await form.getByText(/选手25（平台忙）/).waitFor();
        assert.equal(await form.getByLabel('新的结束时间', { exact: true }).count(), 0, 'a retry keeps the time');
        await form.getByRole('button', { name: '重试未成功的选手' }).click();
        await modal.getByText(/「视觉营销」已延长到/).waitFor();
        assert.equal(await modal.getByRole('form').count(), 0);
        await modal.getByRole('button', { name: '延长时间：智能体' }).click();
        await modal.getByRole('button', { name: '确认延长' }).click();
        await modal.getByText(/「智能体」已延长到/).waitFor();
        const sent = await page.evaluate(() => window.sent);
        assert.deepEqual(sent.map(s => s.players), [Array.from({ length: 20 }, (_, i) => i + 2), [22, 23, 24, 25], [25], []]);
        assert.ok(sent[0].endsAt > Date.now() && sent[0].endsAt === sent[2].endsAt);
    } finally { await page.close(); }
});

test('simulation: an administrator opens the race manager from the system tools', async () => {
    const page = await browser.newPage({ viewport: { width: 1250, height: 820 } });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(origin + '/?mode=app&simulationTest=1&role=admin');
        const tools = page.getByRole('button', { name: '系统工具', exact: true });
        await tools.press('ArrowDown');
        assert.equal(await page.getByRole('button', { name: '开启竞赛' }).count(), 0);
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        await page.locator('.sim').getByPlaceholder(/电子商务综合/).waitFor();
    } finally { await page.close(); }
});

test('window motion releases keyboard focus when closing and skips delayed removal with reduced motion', async () => {
    for (const reducedMotion of ['no-preference', 'reduce']) {
        const page = await browser.newPage({ reducedMotion });
        try {
            await page.addInitScript(() => {
                window.__testApiOverride = async () => ({});
            });
            await page.goto(`${origin}/?mode=window-motion`);
            await page.addStyleTag({ path: path.resolve('src/styles/cloudflare-components.css') });
            await page.addStyleTag({ path: path.resolve('src/styles/window-motion.css') });
            const trigger = page.getByRole('button', { name: '打开窗口' });
            const dialog = page.getByRole('dialog');
            await trigger.click();
            await dialog.waitFor();
            await page.waitForFunction(() => document.activeElement?.closest('[role="dialog"]'));
            await page.waitForFunction(() => getComputedStyle(document.querySelector('[role="dialog"]')).opacity === '1');
            const state = await page.evaluate(async () => {
                const windowShell = document.querySelector('.mc-window-transition');
                const surface = windowShell.querySelector('[role="dialog"]');
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                await new Promise(requestAnimationFrame);
                await new Promise(requestAnimationFrame);
                const opacity = getComputedStyle(surface).opacity;
                return {
                    exists: windowShell.isConnected,
                    inert: windowShell.inert,
                    hiding: surface.getAnimations().some(animation => animation.transitionProperty === 'opacity'),
                    opacity,
                    focus: document.activeElement?.textContent
                };
            });
            assert.equal(state.focus, '打开窗口');
            if (reducedMotion === 'reduce') {
                assert.equal(state.exists, false);
                assert.equal(state.hiding, false);
            } else {
                assert.equal(state.exists, true);
                assert.equal(state.inert, true);
                assert.equal(state.hiding, true, `closing opacity was ${state.opacity}`);
                await page.locator('.mc-window-transition').waitFor({ state: 'detached' });
            }
            assert.equal(await dialog.count(), 0);
        } finally { await page.close(); }
    }
});

test('refreshing page two of a teacher’s students keeps the open action panel and reconciles transfers', async () => {
    const page = await browser.newPage();
    try {
        // Installed before the first render so the background prefetch of the
        // teacher's students is served (and counted) by this transport too.
        await page.addInitScript(() => {
            let requests = 0;
            window.__testApiOverride = async (_method, path) => {
                // The administrator's group summary and password policy are not student page requests.
                if (new URL(path, location.origin).pathname.endsWith('/users/groups')) return { groups: [] };
                if (new URL(path, location.origin).pathname.endsWith('/users/password-policy')) return { lockEnabled: false, graceDays: 7 };
                const pageNumber = Number(new URL(path, location.origin).searchParams.get('page'));
                const refreshing = ++requests > 2;
                if (refreshing && pageNumber === 2) await new Promise(resolve => { window.__releaseStudents = resolve; });
                let ids = Array.from({ length: 52 }, (_, i) => i + 1);
                if (refreshing) ids = ids.filter(id => id !== 9);
                const users = ids.slice((pageNumber - 1) * 50, pageNumber * 50).map(id => ({
                    id, username: `Student-${id}`, role: 'student', is_disabled: id === 52 && refreshing
                }));
                return { users, totalPages: 2 };
            };
        });
        await page.goto(`${origin}/?mode=user-directory`);
        await page.getByRole('button', { name: /^展开 Teacher 的学生/ }).click();
        await page.getByRole('button', { name: '加载更多学生' }).click();
        await page.getByRole('button', { name: '管理 Student-52', exact: true }).click();
        const panel = page.getByRole('group', { name: 'Student-52 的管理操作' });
        await panel.getByRole('button', { name: '禁用用户' }).click();
        await page.waitForFunction(() => typeof window.__releaseStudents === 'function');
        assert.ok(await panel.isVisible());
        await page.evaluate(() => window.__releaseStudents());
        await panel.getByRole('button', { name: '启用用户' }).waitFor();
        assert.equal(await page.getByRole('button', { name: '管理 Student-9', exact: true }).count(), 0);
        assert.equal(await page.getByRole('list', { name: 'Teacher 的学生' }).getByRole('listitem').count(), 51);
    } finally { await page.close(); }
});

test('avatar commit stays successful when synchronization fails, and retry does not write again', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=profile&rejectRefresh=1`);
        await page.getByRole('button', { name: '移除', exact: true }).click();
        await page.getByRole('button', { name: '保存资料', exact: true }).click();
        await page.getByText('更改已保存，但账号信息同步失败，请重试刷新。', { exact: true }).waitFor();
        assert.equal(await page.getByRole('alert').count(), 0);
        assert.deepEqual(await page.evaluate(() => window.__notifications), [{ message: '个人资料已保存', type: 'success' }]);
        await page.evaluate(() => { window.__failRefresh = false; });
        await page.getByRole('button', { name: '重试刷新', exact: true }).click();
        await page.getByText('PROFILE CLOSED', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.method === 'PATCH').length), 1);
    } finally { await page.close(); }
});

test('password commit is not reported as failed after a synchronization error', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=profile&rejectRefresh=1`);
        // Signed in, only the new password is asked for.
        assert.equal(await page.getByLabel('当前密码', { exact: true }).count(), 0);
        await page.getByLabel('新密码', { exact: true }).fill('New-Password-2026');
        await page.getByLabel('确认新密码', { exact: true }).fill('New-Password-2026');
        await page.getByRole('button', { name: '更新密码', exact: true }).click();
        await page.getByText('登录密码已更新', { exact: true }).waitFor();
        await page.getByText('更改已保存，但账号信息同步失败，请重试刷新。', { exact: true }).waitFor();
        assert.equal(await page.getByRole('alert').count(), 0);
        assert.equal(await page.getByLabel('新密码', { exact: true }).inputValue(), '');
        assert.deepEqual(await page.evaluate(() => window.__calls.find(call => call.url === '/auth/change-password').body), { password: 'New-Password-2026' });
        await page.evaluate(() => { window.__failRefresh = false; });
        await page.getByRole('button', { name: '重试刷新', exact: true }).click();
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.url === '/auth/change-password').length), 1);
    } finally { await page.close(); }
});

test('an account without an email can bind one from the profile dialog', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=profile&remind=1`);
        await page.getByText('未绑定邮箱', { exact: true }).waitFor();
        await page.getByRole('button', { name: '绑定邮箱', exact: true }).click();
        // Enter in the nested field sends the code instead of saving the profile.
        await page.getByLabel('绑定邮箱', { exact: true }).fill('Bound@Example.Invalid');
        await page.getByLabel('绑定邮箱', { exact: true }).press('Enter');
        await page.getByLabel('邮箱验证码', { exact: true }).fill('246810');
        await page.getByLabel('邮箱验证码', { exact: true }).press('Enter');
        await page.getByText('bound@example.invalid', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: '绑定邮箱', exact: true }).count(), 0);
        assert.equal(await page.getByText('PROFILE CLOSED', { exact: true }).count(), 0);
        assert.deepEqual(await page.evaluate(() => window.__calls.map(call => `${call.method} ${call.url}`)),
            ['POST /users/me/email/code', 'PATCH /users/me/email']);
        assert.deepEqual(await page.evaluate(() => window.__notifications), [{ message: '邮箱已绑定', type: 'success' }]);
    } finally { await page.close(); }
});

test('a bound email is changed from the profile dialog with a code from the new inbox only', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=profile`);
        await page.getByText('fixture-user@example.invalid', { exact: true }).waitFor();
        await page.getByRole('button', { name: '更换邮箱', exact: true }).click();
        assert.equal(await page.getByLabel('当前邮箱验证码', { exact: true }).count(), 0);
        await page.getByLabel('新邮箱', { exact: true }).fill('New@Example.Invalid');
        await page.getByLabel('新邮箱', { exact: true }).press('Enter');
        await page.getByLabel('邮箱验证码', { exact: true }).fill('246810');
        await page.getByRole('button', { name: '确认更换', exact: true }).click();
        await page.getByText('new@example.invalid', { exact: true }).waitFor();
        assert.equal(await page.getByText('PROFILE CLOSED', { exact: true }).count(), 0);
        assert.deepEqual(await page.evaluate(() => window.__calls.map(call => `${call.method} ${call.url}`)),
            ['POST /users/me/email/code', 'PATCH /users/me/email']);
        assert.deepEqual(await page.evaluate(() => window.__calls.at(-1).body), { email: 'new@example.invalid', code: '246810' });
        assert.deepEqual(await page.evaluate(() => window.__notifications), [{ message: '邮箱已更换', type: 'success' }]);
    } finally { await page.close(); }
});

test('editor dialogs ask before Escape, close or cancel discards typed changes', async () => {
    const page = await browser.newPage();
    try {
        // Untouched: Escape closes at once.
        await page.goto(`${origin}/?mode=gift-editor`);
        await page.getByRole('dialog').waitFor();
        await page.keyboard.press('Escape');
        await page.getByText('EDITOR CLOSED', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => (window.__confirmations || []).length), 0);

        // Edited: Escape asks; "继续编辑" keeps the dialog and the text.
        await page.goto(`${origin}/?mode=gift-editor`);
        const title = page.getByRole('dialog').locator('input').first();
        await title.fill('改过的标题');
        await page.evaluate(() => { window.__confirmAnswer = false; });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => (window.__confirmations || []).length === 1);
        assert.equal(await title.inputValue(), '改过的标题');
        assert.equal(await page.getByText('EDITOR CLOSED', { exact: true }).count(), 0);
        assert.equal(await page.evaluate(() => window.__confirmations[0].confirmText), '放弃修改');

        // The cancel button asks too, and "放弃修改" closes.
        await page.evaluate(() => { window.__confirmAnswer = true; });
        await page.getByRole('button', { name: '取消', exact: true }).click();
        await page.getByText('EDITOR CLOSED', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.__confirmations.length), 2);

        // Typing a value back to the original counts as unchanged.
        await page.goto(`${origin}/?mode=gift-editor`);
        await title.fill('临时');
        await title.fill('练习链接');
        await page.getByRole('button', { name: '关闭编辑礼物窗口', exact: true }).click();
        await page.getByText('EDITOR CLOSED', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => (window.__confirmations || []).length), 0);
    } finally { await page.close(); }
});

test('the new-user dialog reports a failed group list and can retry it', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=add-user&failGroups=1`);
        const alert = page.getByRole('alert').filter({ hasText: '用户组列表读取失败' });
        await alert.waitFor();
        assert.match(await alert.innerText(), /网络连接中断/);
        await page.evaluate(() => { window.__failGroups = false; });
        await alert.getByRole('button', { name: '重试', exact: true }).click();
        await page.locator('#add-user-group option', { hasText: 'group-admin 的组' }).waitFor({ state: 'attached' });
        assert.equal(await alert.count(), 0);

        // The dialog is guarded too: a typed username asks before closing.
        await page.getByPlaceholder(/例如：/).first().fill('teacher09');
        await page.evaluate(() => { window.__confirmAnswer = false; });
        await page.getByRole('button', { name: '关闭添加账号窗口', exact: true }).click();
        await page.waitForFunction(() => (window.__confirmations || []).length === 1);
        assert.equal(await page.getByText('EDITOR CLOSED', { exact: true }).count(), 0);
    } finally { await page.close(); }
});

test('AI settings highlight the vendor that matches the saved address', async () => {
    const page = await browser.newPage();
    const pressed = () => page.locator('button[aria-pressed="true"]').allInnerTexts();
    try {
        // The built-in default is Zhipu GLM, saved before `provider` existed.
        await page.goto(`${origin}/?mode=ai-settings&apiUrl=${encodeURIComponent('https://open.bigmodel.cn/api/paas/v4/chat/completions')}`);
        await page.getByText('智谱 GLM 参数配置').waitFor();
        assert.equal((await pressed()).length, 1);
        assert.match((await pressed())[0], /智谱 GLM/);

        await page.goto(`${origin}/?mode=ai-settings&apiUrl=${encodeURIComponent('https://llm.example.invalid/v1/chat/completions')}`);
        await page.getByText('Custom / 其他 参数配置').waitFor();

        await page.goto(`${origin}/?mode=ai-settings&provider=deepseek&apiUrl=${encodeURIComponent('https://proxy.example.invalid/chat')}`);
        await page.getByText('DeepSeek 参数配置').waitFor();

        // Choosing a vendor replaces another vendor's default address.
        await page.goto(`${origin}/?mode=ai-settings&apiUrl=${encodeURIComponent('https://open.bigmodel.cn/api/paas/v4/chat/completions')}`);
        await page.getByRole('button', { name: /Kimi/ }).click();
        await page.getByText('Kimi (Moonshot) 参数配置').waitFor();
        assert.deepEqual(await page.evaluate(() => [window.__aiConfig.provider, window.__aiConfig.apiUrl]),
            ['moonshot', 'https://api.moonshot.cn/v1/chat/completions']);
    } finally { await page.close(); }
});

test('a delayed platform deletion blocks import, dismissal and duplicate mutation', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=platform`);
        await page.getByRole('button', { name: '全选未导入', exact: true }).click();
        await page.getByRole('button', { name: '管理软件平台 Fixture platform', exact: true }).click();
        await page.getByRole('button', { name: '删除 Fixture platform', exact: true }).click();
        await page.waitForFunction(() => typeof window.__releaseDelete === 'function');
        assert.equal(await page.getByRole('button', { name: '导入所选任务', exact: true }).isDisabled(), true);
        assert.equal(await page.getByRole('button', { name: '关闭智能体任务窗口', exact: true }).isDisabled(), true);
        await page.keyboard.press('Escape');
        await page.locator('.mc-modal-backdrop').dispatchEvent('mousedown');
        assert.equal(await page.getByRole('dialog').count(), 1);
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.method === 'DELETE').length), 1);
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.url === '/competitions/batch-paas-v2').length), 0);
        await page.evaluate(() => window.__releaseDelete({ success: true }));
        await page.waitForFunction(() => !document.querySelector('[aria-label="关闭智能体任务窗口"]').disabled);
    } finally { await page.close(); }
});

test('500 task covers are cached sequentially in batches of 100 and a rejected batch does not stop the import', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=platform&largeCatalog=1`);
        await page.getByRole('button', { name: '全选未导入', exact: true }).click();
        await page.getByRole('button', { name: '导入所选任务', exact: true }).click();
        await page.getByText('TASK CLOSED', { exact: true }).waitFor();
        const result = await page.evaluate(() => ({
            covers: window.__calls.filter(call => call.url === '/paas-v2/covers/cache').map(call => call.body.urls.length),
            tasks: window.__calls.find(call => call.url === '/competitions/batch-paas-v2').body.tasks,
            maxCoverRequests: window.__maxCoverRequests,
            notifications: window.__notifications
        }));
        assert.deepEqual(result.covers, [100, 100, 100, 100, 100]);
        assert.equal(result.maxCoverRequests, 1);
        assert.equal(result.tasks.length, 500);
        assert.equal(result.tasks[0].paasV2Cover, '/cached/0.png');
        assert.equal(result.tasks[100].paasV2Cover, 'https://covers.example/100.png');
        assert.equal(result.tasks[200].paasV2Cover, '/cached/200.png');
        assert.equal(result.tasks[499].paasV2Cover, '/cached/499.png');
        assert.deepEqual(result.notifications, [{ message: '已导入 500 个智能体任务（部分封面未缓存）', type: 'warning' }]);
    } finally { await page.close(); }
});

test('SSO settings arriving after the task modal opens preserve selected tasks and the loaded catalog', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=platform&lateSso=1`);
        await page.getByRole('button', { name: '全选未导入', exact: true }).click();
        const before = await page.evaluate(() => window.__calls.filter(call => call.url.startsWith('/paas-v2/catalog')).length);
        await page.evaluate(() => window.__setSsoConfigs([{ configData: { method: 'paasV2', jumpBaseUrl: 'https://fixture.example/jump', productModuleId: 'different-platform' } }]));
        await page.waitForFunction(() => window.__renderedSsoConfigCount === 1);
        await page.getByRole('button', { name: '清空选择', exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: '导入所选任务', exact: true }).isDisabled(), false);
        await page.getByRole('button', { name: '导入所选任务', exact: true }).click();
        await page.getByText('TASK CLOSED', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.url.startsWith('/paas-v2/catalog')).length), before);
        assert.equal(await page.evaluate(() => window.__calls.find(call => call.url === '/competitions/batch-paas-v2').body.tasks[0].url), 'https://fixture.example/jump');
    } finally { await page.close(); }
});

test('agent task starts unstarted, shows score actions after entering, and restores initial actions after reset', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=agent-score`);
        const enter = page.getByRole('button', { name: '进入智能体任务', exact: true });
        const query = page.getByRole('button', { name: '查询得分', exact: true });
        await page.getByText('未开始', { exact: true }).waitFor();
        assert.equal(await query.count(), 0);
        await enter.click();
        await page.getByText('未查分', { exact: true }).waitFor();
        await page.getByRole('button', { name: '继续智能体任务', exact: true }).waitFor();
        assert.equal(await query.isEnabled(), true);
        // Coming back from the first launch checks the score once on its own.
        await page.evaluate(() => {
            window.__agentResult = { status: 'in_progress', score: null };
            window.dispatchEvent(new Event('focus'));
        });
        await page.getByText('未完成', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.url === '/paas-v2/result').length), 1);
        assert.equal(await page.getByRole('button', { name: '得分详情', exact: true }).count(), 0);

        await page.evaluate(() => { window.__agentResult = { status: 'scoring', score: null }; });
        await page.getByRole('button', { name: '刷新得分', exact: true }).click();
        await page.getByText('评分中', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: '得分详情', exact: true }).count(), 0);

        await page.evaluate(() => { window.__agentResult = { status: 'completed', score: 0 }; });
        await page.getByRole('button', { name: '刷新得分', exact: true }).click();
        const scoreDetails = page.getByRole('button', { name: '得分详情', exact: true });
        await scoreDetails.waitFor();
        assert.match(await page.getByRole('status').textContent(), /0\s*分/);
        assert.equal(await page.getByRole('button', { name: '继续智能体任务', exact: true }).count(), 0);
        await scoreDetails.click();
        await page.waitForFunction(() => window.__agentPopups.filter(popup => popup.url).length === 2);
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(call => call.action === 'open-agent')), [
            { action: 'open-agent', cardId: 42, role: 'student', target: null, options: undefined },
            { action: 'open-agent', cardId: 42, role: 'student', target: null, options: { scoreDetails: true } }
        ]);
        const launchCalls = await page.evaluate(() => window.__calls.filter(call => call.url === '/sso/execute/stream'));
        assert.equal(launchCalls.length, 2);
        assert.deepEqual(launchCalls[1].body, launchCalls[0].body);

        await page.evaluate(() => { window.__agentResult = { status: 'completed', score: null }; });
        await page.getByRole('button', { name: '刷新得分', exact: true }).click();
        await page.getByText('暂无得分', { exact: true }).waitFor();
        assert.equal(await scoreDetails.isEnabled(), true);

        await page.evaluate(() => { window.__agentResult = { status: 'in_progress', score: null }; });
        await scoreDetails.click();
        await page.getByRole('button', { name: '继续智能体任务', exact: true }).waitFor();
        await page.waitForFunction(() => window.__agentPopups.length === 3 && window.__agentPopups[2].closed);
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.url === '/sso/execute/stream').length), 2);

        await page.getByRole('button', { name: '重置任务', exact: true }).click();
        await enter.waitFor();
        await page.getByText('未开始', { exact: true }).waitFor();
        assert.equal(await scoreDetails.count(), 0);
        assert.equal(await query.count(), 0);
    } finally { await page.close(); }
});

test('a stale progress cache and failed launch or reset preserve the appropriate score actions', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=agent-score&legacyProgress=1`);
        const enter = page.getByRole('button', { name: '进入智能体任务', exact: true });
        const query = page.getByRole('button', { name: '查询得分', exact: true });
        await page.evaluate(() => { window.__failAgentLaunch = true; });
        await enter.click();
        await page.waitForFunction(() => window.__agentPopups[0]?.closed);
        await page.getByText('未开始', { exact: true }).waitFor();
        assert.equal(await query.count(), 0);

        await page.evaluate(() => { window.__failAgentLaunch = false; });
        await enter.click();
        await page.getByText('未查分', { exact: true }).waitFor();
        await page.evaluate(() => { window.__agentResult = { status: 'scoring', score: null }; });
        await page.getByRole('button', { name: '继续智能体任务', exact: true }).click();
        await page.waitForFunction(() => window.__agentPopups[2]?.url);
        await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
        await page.getByText('评分中', { exact: true }).waitFor();
        await page.evaluate(() => {
            window.__agentResult = { status: 'completed', score: 88 };
            window.__failAgentReset = true;
        });
        await page.getByRole('button', { name: '刷新得分', exact: true }).click();
        const scoreDetails = page.getByRole('button', { name: '得分详情', exact: true });
        await scoreDetails.waitFor();
        await page.getByRole('button', { name: '重置任务', exact: true }).click();
        await page.waitForFunction(() => window.__notifications.some(notification => notification.message === 'Fixture reset failed'));
        assert.equal(await scoreDetails.isEnabled(), true);
        assert.match(await page.getByRole('status').textContent(), /88\s*分/);
        assert.equal(await enter.count(), 0);
    } finally { await page.close(); }
});

test('agent project filters are scoped to their platform and include unclassified cards', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=agent-modules`);
        const platforms = page.locator('section.agent-task-module');
        const analytics = platforms.filter({ has: page.getByRole('heading', { name: /数据分析方法与工具应用/ }) });
        const other = platforms.filter({ has: page.getByRole('heading', { name: /独立平台/ }) });
        const legacy = platforms.filter({ has: page.getByRole('heading', { name: /历史平台/ }) });
        const market = analytics.getByRole('button', { name: /^市场分析/ });
        await market.waitFor();
        await legacy.getByRole('heading', { name: '历史任务', exact: true }).waitFor();
        assert.match(await market.textContent(), /2\s*$/);
        assert.match(await analytics.getByRole('button', { name: /^全部/ }).textContent(), /4\s*$/);
        assert.deepEqual(await analytics.getByRole('heading', { level: 4 }).allTextContents(), [
            '市场分析', '供应链数据分析', '其他任务'
        ]);
        assert.deepEqual(await analytics.getByRole('article').getByRole('heading').allTextContents(), [
            '乙类指标解读', '甲类指标解读', '仓储任务', '补充练习'
        ]);
        assert.equal(await legacy.getByRole('button', { name: /^(全部|其他任务)/ }).count(), 0);
        assert.equal(await legacy.getByRole('article').count(), 1);

        await market.click();
        assert.equal(await market.getAttribute('aria-pressed'), 'true');
        assert.equal(await analytics.getByRole('article').count(), 2);
        assert.equal(await analytics.locator('article').count(), 2);
        assert.equal(await other.getByRole('article').count(), 2);
        assert.equal(await analytics.getByRole('button', { name: '得分详情', exact: true }).count(), 1);

        await analytics.getByRole('button', { name: /^其他任务/ }).click();
        assert.deepEqual(await analytics.getByRole('article').getByRole('heading').allTextContents(), ['补充练习']);

        const searchBox = page.getByPlaceholder('搜索竞赛或类目...').first();
        await searchBox.fill('供应链数据分析');
        await analytics.getByRole('heading', { name: '仓储任务', exact: true }).waitFor();
        assert.equal(await analytics.getByRole('article').count(), 1);
        assert.equal(await analytics.getByRole('heading', { name: '补充练习', exact: true }).count(), 0);
    } finally { await page.close(); }
});

const readMaintenanceCalls = page => page.evaluate(() => window.__calls.filter(call =>
    call.url === '/competitions' || call.url.startsWith('/sso') || call.method !== 'GET'
));

async function holdCardForMaintenance(page, title) {
    // The fixture does not load the styles that position the hold progress overlay.
    await page.mouse.move(0, 0);
    await title.dispatchEvent('pointerdown', {
        pointerType: 'mouse', pointerId: 99, button: 0, isPrimary: true
    });
    await page.getByRole('dialog', { name: '系统维护' }).waitFor({ timeout: 5000 });
}

test('login prepares visited cards only, joins a pending check and leaves first entry to the click', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    try {
        await page.goto(`${origin}/?mode=app&preparation=1`);
        const card = id => page.locator(`[data-flip-id="${id}"]`);
        const calls = url => page.evaluate(path => window.__calls.filter(c => c.url === path).map(c => c.body), url);
        await card(31).getByLabel('正在准备班级和账号').waitFor();
        await card(32).getByLabel('首次进入时检查班级和账号').waitFor({ state: 'attached' });
        assert.deepEqual(await calls('/sso/prepare'), [{ competitionId: 31, loginRole: 'student', studentIndex: 1 }]);
        await card(31).locator('.contest-card-student-action').click();
        assert.deepEqual(await calls('/sso/execute/stream'), []);
        await page.evaluate(() => window.__finishPreparation());
        await card(31).getByLabel('班级和账号已就绪').waitFor({ state: 'attached' });
        assert.equal((await calls('/sso/execute/stream'))[0].prepared, true);
        await card(32).locator('.contest-card-student-action').click();
        await card(32).getByLabel('班级和账号已就绪').waitFor({ state: 'attached' });
        assert.equal((await calls('/sso/prepare')).length, 1);
        assert.equal((await calls('/sso/execute/stream')).length, 2);
        assert.equal((await calls('/sso/execute/stream'))[1].recheckAccount, true);
        assert.equal(await page.evaluate(() => window.__agentPopups.every(popup =>
            popup.url && !popup.document.body.textContent)), true);
    } finally { await page.close(); }
});

test('all eligible cards start together even on the same host and clicks reuse pending checks', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    try {
        await page.goto(`${origin}/?mode=maintenance&preparation=1&queue=1`);
        const calls = () => page.evaluate(() => window.__calls.filter(c => c.url === '/sso/prepare').map(c => c.body));
        const card = id => page.locator(`[data-flip-id="${id}"]`);
        await page.waitForFunction(() => Object.keys(window.__checks || {}).length === 16);
        await card(5).getByLabel('正在准备班级和账号').waitFor();
        const first = await calls();
        assert.equal(first.length, 16);
        assert.equal(new Set(first.map(c => c.competitionId)).size, 16);
        assert.equal(first.filter(c => c.competitionId <= 6).length, 6);
        assert.ok(first.every(c => c.loginRole === 'teacher' && c.includeStudents === true));
        await card(5).locator('.contest-card-student-action').evaluate(button => button.click());
        await card(5).locator('.contest-side-panel[data-visible="true"]').waitFor();
        assert.equal(await page.evaluate(() => window.__agentPopups.length), 0);
        assert.equal((await calls()).length, 16);
        await page.evaluate(() => window.__checks[5]());
        await page.waitForFunction(() => window.__agentPopups[0]?.url);
        await card(5).getByLabel('班级和账号已就绪').waitFor({ state: 'attached' });
        assert.equal((await calls()).filter(c => c.competitionId === 5).length, 1);
        assert.equal(await page.evaluate(() => window.__calls.find(c => c.url === '/sso/execute/stream').body.prepared), true);
    } finally { await page.close(); }
});

for (const role of ['teacher', 'student']) {
    test(`first ${role} entry keeps account creation on the card until the redirect is ready`, async () => {
        const page = await browser.newPage({ reducedMotion: 'reduce' });
        page.setDefaultTimeout(6000);
        try {
            await page.goto(`${origin}/?mode=${role === 'teacher' ? 'maintenance' : 'app'}&preparation=1&firstEntry=1`);
            const card = page.locator('[data-flip-id="32"]');
            const button = card.locator(role === 'teacher' ? '.contest-card-action--teacher' : '.contest-card-student-action');
            const panel = card.locator('.contest-side-panel[data-visible="true"]');
            await button.hover();
            await button.click();
            await panel.waitFor();
            await page.waitForFunction(() => typeof window.__finishOfficial === 'function');
            await page.evaluate(() => window.__streamEvent({ event: 'stage', data: {
                stage: 'create_account', message: '正在检查账号，缺失时自动创建…'
            } }));
            await panel.getByText('正在检查账号，缺失时自动创建…').waitFor();
            assert.equal(await page.evaluate(() => window.__agentPopups.length), 0);
            assert.equal(await page.evaluate(() => window.__calls.find(c => c.url === '/sso/execute/stream').body.recheckAccount), true);
            await page.evaluate(() => window.__finishOfficial(false));
            await page.waitForFunction(() => window.__agentPopups[0]?.url === location.origin + '/provider');
            await panel.waitFor({ state: 'detached' });
        } finally { await page.close(); }
    });
}

test('first entry keeps failures on the card and ignores a cancelled retry', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    try {
        await page.goto(`${origin}/?mode=app&preparation=1&firstEntry=1`);
        const card = page.locator('[data-flip-id="32"]');
        const panel = card.locator('.contest-side-panel[data-visible="true"]');
        const student = card.locator('.contest-card-student-action');
        await student.click();
        await page.waitForFunction(() => typeof window.__finishOfficial === 'function');
        await page.evaluate(() => window.__finishOfficial(true));
        await panel.getByText('平台连接失败').waitFor();
        await student.click();
        await page.waitForFunction(() => window.__calls.filter(c => c.url === '/sso/execute/stream').length === 2);
        await panel.getByLabel('关闭执行流程').press('Enter');
        await page.evaluate(() => window.__finishOfficial(false));
        await panel.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => window.__agentPopups.length), 0);
        assert.equal(await page.evaluate(() => window.__calls.some(c => c.url === '/competitions/32/complete')), false);
    } finally { await page.close(); }
});

async function loadCardStyles(page) {
    if (process.env.MARCHCENTER_TEST_BUILD_READY === '1') {
        const html = await readFile('dist/index.html', 'utf8');
        const stylesheet = html.match(/href="(\/assets\/index-[^"]+\.css)"/)[1];
        await page.addStyleTag({ path: path.resolve('dist' + stylesheet) });
    }
}

test('ITMC官方 only opens on click, shows progress until success and supports cancel and retry', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    try {
        await page.setViewportSize({ width: 820, height: 760 });
        await page.goto(`${origin}/?mode=maintenance&official=1`);
        const card = page.locator('[data-flip-id="41"]');
        await loadCardStyles(page);
        const panel = card.locator('.contest-side-panel[data-visible="true"]');
        const teacher = card.locator('.contest-card-action--teacher');
        const student = card.locator('.contest-card-student-action');
        await student.waitFor();
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(c => c.url === '/sso/prepare')
            .map(c => c.body.competitionId)), [42]);
        assert.equal(await card.locator('[aria-label*="班级和账号"]').count(), 0);
        await student.click();
        await panel.waitFor();
        assert.equal(await page.evaluate(() => window.__agentPopups.length), 0);
        await page.evaluate(() => window.__streamEvent({ event: 'stage', data: { stage: 'check_class', message: '正在核对平台班级…' } }));
        await panel.getByText('正在核对平台班级…').waitFor();
        if (process.env.MARCHCENTER_TEST_BUILD_READY === '1') {
            await page.waitForFunction(() => {
                const panel = document.querySelector('.contest-side-panel[data-visible="true"]');
                const bounds = panel.getBoundingClientRect();
                const card = panel.closest('.competition-flow-card').getBoundingClientRect();
                return bounds.left >= card.right - 11 && bounds.right <= window.innerWidth;
            });
            await panel.getByLabel('关闭执行流程').click();
        } else {
            await panel.getByLabel('关闭执行流程').press('Enter');
        }
        await page.evaluate(() => window.__finishOfficial(false));
        await panel.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => window.__agentPopups.length), 0);
        await teacher.hover();
        await teacher.click();
        await panel.waitFor();
        await page.evaluate(() => window.__finishOfficial(true));
        await panel.getByText('平台连接失败').waitFor();
        await page.mouse.move(10, 10);
        await student.click();
        await page.evaluate(() => window.__finishOfficial(false));
        await page.waitForFunction(() => window.__agentPopups[0]?.url === location.origin + '/provider');
        await panel.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => window.__calls.filter(c => c.url === '/sso/execute/stream').length), 3);
    } finally { await page.close(); }
});

for (const [id, scenario] of [[41, 'official=1'], [32, 'preparation=1&firstEntry=1']]) {
    test(`blocked popup on card ${id} keeps the workbench and retries in a new tab without another SSO request`, async () => {
        const page = await browser.newPage({ reducedMotion: 'reduce' });
        page.setDefaultTimeout(8000);
        try {
            await page.addInitScript(() => { window.__nativeOpen = window.open.bind(window); });
            const url = `${origin}/?mode=app&${scenario}`;
            await page.goto(url);
            await loadCardStyles(page);
            const card = page.locator(`[data-flip-id="${id}"]`);
            await card.locator('.contest-card-student-action').waitFor();
            await page.evaluate(() => { window.open = () => null; });
            await card.locator('.contest-card-student-action').click();
            await page.waitForFunction(() => typeof window.__finishOfficial === 'function');
            await page.evaluate(() => window.__finishOfficial(false));
            const enter = card.getByRole('button', { name: '进入系统', exact: true });
            const clickEnter = () => process.env.MARCHCENTER_TEST_BUILD_READY === '1' ? enter.click() : enter.press('Enter');
            await clickEnter();
            await page.waitForFunction(() => window.__notifications.some(item => item.message.includes('浏览器阻止')));
            assert.equal(page.url(), url);
            assert.equal(await page.evaluate(id => window.__calls.some(c => c.url === '/competitions/' + id + '/complete'), id), false);
            await page.evaluate(() => { window.open = window.__nativeOpen; });
            const [tab] = await Promise.all([page.waitForEvent('popup'), clickEnter()]);
            await tab.waitForURL(`${origin}/provider`);
            assert.equal(await tab.evaluate(() => window.opener === null), true);
            await tab.close();
            await enter.waitFor({ state: 'detached' });
            assert.equal(page.url(), url);
            assert.equal(await page.evaluate(() => window.__calls.filter(c => c.url === '/sso/execute/stream').length), 1);
            assert.equal(await page.evaluate(id => window.__calls.filter(c => c.url === '/competitions/' + id + '/complete').length, id), 1);
        } finally { await page.close(); }
    });
}

test('prepared cards keep the workbench when a popup is blocked', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        const url = `${origin}/?mode=app&official=1`;
        await page.goto(url);
        const student = page.locator('[data-flip-id="42"] .contest-card-student-action');
        await student.waitFor();
        await page.evaluate(() => window.__finishPreparation());
        await page.locator('[data-flip-id="42"]').getByLabel('班级和账号已就绪').waitFor({ state: 'attached' });
        await page.evaluate(() => { window.open = () => null; });
        await student.click();
        await page.waitForFunction(() => window.__notifications.some(item => item.message.includes('浏览器阻止')));
        assert.equal(page.url(), url);
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url === '/sso/execute/stream')), false);
    } finally { await page.close(); }
});

test('a teacher card turns green only after both role checks finish', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    try {
        await page.goto(`${origin}/?mode=maintenance&preparation=1`);
        const card = page.locator('[data-flip-id="31"]');
        await card.getByLabel('正在准备班级和账号').waitFor();
        const roles = () => page.evaluate(() => window.__calls.filter(c => c.url === '/sso/prepare').map(c => c.body.loginRole));
        assert.deepEqual(await roles(), ['teacher']);
        await page.evaluate(() => window.__finishPreparation());
        await page.waitForFunction(() => window.__calls.filter(c => c.url === '/sso/prepare').length === 2);
        await card.getByLabel('正在准备班级和账号').waitFor();
        assert.deepEqual(await roles(), ['teacher', 'student']);
        await page.evaluate(() => window.__finishPreparation());
        await card.getByLabel('班级和账号已就绪').waitFor({ state: 'attached' });
    } finally { await page.close(); }
});

test('a failed background check is silent and the next click forces account verification', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    try {
        await page.goto(`${origin}/?mode=app&preparation=1&failPreparation=1`);
        const card = page.locator('[data-flip-id="31"]');
        await card.getByLabel('检查未完成，点击对应入口重试').waitFor({ state: 'attached' });
        assert.deepEqual(await page.evaluate(() => window.__notifications), []);
        await card.locator('.contest-card-student-action').click();
        await card.getByLabel('班级和账号已就绪').waitFor({ state: 'attached' });
        assert.equal(await page.evaluate(() => window.__calls.find(c => c.url === '/sso/execute/stream').body.recheckAccount), true);
    } finally { await page.close(); }
});

test('maintenance requires a hold and shows disabled action help on touch', async () => {
    const page = await browser.newPage({ hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    try {
        await page.clock.install();
        await page.goto(`${origin}/?mode=maintenance`);
        const title = page.getByRole('heading', { name: 'Java 实训', exact: true });
        const dialog = page.getByRole('dialog', { name: '系统维护' });
        await title.waitFor();
        assert.equal(await page.getByRole('button', { name: /打开系统维护/ }).count(), 0);

        await title.tap();
        await page.clock.runFor(700);
        assert.equal(await dialog.count(), 0);

        const box = await title.boundingBox();
        const touch = await page.context().newCDPSession(page);
        await touch.send('Input.dispatchTouchEvent', {
            type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
        });
        try {
            await page.clock.runFor(700);
            await dialog.waitFor();
        } finally {
            await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }
        // No separate info button: tapping the greyed-out button itself shows why.
        const info = dialog.getByRole('group', { name: '删除班级', exact: true });
        const disabled = dialog.getByRole('button', { name: '删除班级', exact: true });
        const cancel = dialog.getByRole('button', { name: '取消', exact: true });
        const tooltip = dialog.getByRole('tooltip').filter({ hasText: '班级删除映射未配置' });
        await info.waitFor();
        assert.equal(await disabled.isDisabled(), true);
        assert.equal(await tooltip.isVisible(), false);
        const before = await readMaintenanceCalls(page);
        await info.tap();
        await tooltip.waitFor();
        await page.clock.runFor(300);
        assert.equal(await tooltip.isVisible(), true, 'the touch pointer leaving at the end of a tap must not dismiss the hint');
        await info.tap();
        await tooltip.waitFor({ state: 'hidden' });
        assert.deepEqual(await readMaintenanceCalls(page), before);

        await cancel.tap();
        await dialog.waitFor({ state: 'detached' });
        await page.clock.runFor(50);
        assert.equal(await title.evaluate(element => document.activeElement === element), false);

        await title.press('Enter');
        assert.equal(await dialog.count(), 0);
        await page.keyboard.down('Space');
        await page.clock.runFor(700);
        assert.equal(await dialog.count(), 0);
        await page.keyboard.up('Space');
        await dialog.waitFor();
        await cancel.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Java 实训');
        assert.deepEqual(await readMaintenanceCalls(page), before);
    } finally { await page.close(); }
});

test('maintenance retry sends only the accounts that failed to sync', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        await page.goto(`${origin}/?mode=maintenance`);
        const title = page.locator('h3').filter({ hasText: /^已绑定实训$/ });
        const card = page.locator('.contest-card-shell').filter({ has: title });
        await holdCardForMaintenance(page, title);
        await card.getByRole('button', { name: '修复登录', exact: true }).click();
        await page.waitForFunction(() => window.__notifications.some(item => item.message.includes('1 个待重试')));
        const retry = card.getByRole('button', { name: '重试失败账号', exact: true });
        if (!await retry.isVisible()) await holdCardForMaintenance(page, title);
        await retry.click();
        await page.waitForFunction(() => window.__notifications.some(item => item.message.includes('账号同步完成')));
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(call => call.url.endsWith('/repair')).map(call => call.body)), [
            {}, { targets: [{ loginRole: 'student', studentIndex: 1 }] }
        ]);
    } finally { await page.close(); }
});

test('long press shows maintenance states with explanations on hover and makes no additional request', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        await page.clock.install();
        await page.goto(`${origin}/?mode=maintenance`);
        const title = page.getByRole('heading', { name: 'Java 实训', exact: true });
        const readyTitle = page.getByRole('heading', { name: '已绑定实训', exact: true });
        const actionReasons = [
            ['删除班级', '班级删除映射未配置'],
            ['修复登录', '登录修复未绑定平台实例'],
            ['初始化系统', '系统初始化未绑定平台实例']
        ];
        const remove = page.getByRole('button', { name: '删除班级', exact: true });
        const cancel = page.getByRole('button', { name: '取消', exact: true });
        await title.waitFor();
        const beforePress = await readMaintenanceCalls(page);
        await title.click();
        await page.clock.runFor(700);
        assert.equal(await page.getByRole('dialog', { name: '系统维护' }).count(), 0);
        await holdCardForMaintenance(page, title);
        await remove.waitFor();
        const maintenanceHeading = page.getByText('系统维护', { exact: true });
        for (const [, reason] of actionReasons) {
            assert.equal(await page.getByText(reason, { exact: true }).isVisible(), false);
        }
        for (const [name, reason] of actionReasons) {
            const action = page.getByRole('button', { name, exact: true });
            const tooltip = page.getByRole('tooltip').filter({ hasText: reason });
            assert.equal(await action.isDisabled(), true);
            assert.match(await action.getAttribute('class'), /\bbg-slate-200\b/);
            assert.equal(await action.evaluate(button => document.getElementById(button.getAttribute('aria-describedby'))?.textContent), reason);
            await action.locator('..').hover();
            await tooltip.waitFor();
            assert.equal(await tooltip.textContent(), reason);
            assert.equal(await page.getByRole('tooltip').count(), 1);
            await maintenanceHeading.hover();
            await tooltip.waitFor({ state: 'hidden' });
            await action.evaluate(button => button.click());
        }
        const removeTrigger = remove.locator('..');
        const removeTooltip = page.getByRole('tooltip').filter({ hasText: actionReasons[0][1] });
        assert.equal(await removeTrigger.getAttribute('tabindex'), '0');
        await cancel.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Shift+Tab');
        assert.equal(await removeTrigger.evaluate(element => element === document.activeElement), true);
        await removeTooltip.waitFor();
        await page.keyboard.press('Escape');
        await removeTooltip.waitFor({ state: 'hidden' });
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await removeTooltip.waitFor();
        await page.keyboard.press('Tab');
        await removeTooltip.waitFor({ state: 'hidden' });
        assert.deepEqual(await readMaintenanceCalls(page), beforePress);
        assert.deepEqual(await page.evaluate(() => window.__notifications), []);

        await cancel.click();
        await remove.waitFor({ state: 'detached' });
        await page.clock.runFor(50);
        assert.equal(await title.evaluate(element => document.activeElement === element), false);
        await holdCardForMaintenance(page, readyTitle);
        await remove.waitFor();
        for (const [name, reason] of actionReasons) {
            assert.equal(await page.getByRole('button', { name, exact: true }).isEnabled(), true);
            assert.equal(await page.getByText(reason, { exact: true }).isVisible(), false);
        }
        const readiness = page.getByText(/Java\s*账号已同步/);
        assert.equal(await readiness.isVisible(), false);
        await page.getByRole('button', { name: '修复登录', exact: true }).hover();
        await readiness.waitFor();
        await maintenanceHeading.hover();
        await readiness.waitFor({ state: 'hidden' });
        assert.deepEqual(await readMaintenanceCalls(page), beforePress);
        await page.evaluate(() => { window.__confirmAnswer = false; });
        await remove.click();
        assert.match(await page.evaluate(() => window.__confirmations.at(-1).message), /教师账号/);
        assert.deepEqual(await readMaintenanceCalls(page), beforePress);
        await page.evaluate(() => { window.__confirmAnswer = true; });
        await remove.click();
        await page.getByText('班级已从平台删除', { exact: true }).waitFor();
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(call => call.method === 'POST')), [
            { method: 'POST', url: '/sso/class/remove', body: { competitionId: 73 } }
        ]);
    } finally { await page.close(); }
});

test('saving the card binding updates maintenance on the normal catalog refresh', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        await page.goto(`${origin}/?mode=maintenance`);
        const title = page.getByRole('heading', { name: '已绑定实训', exact: true });
        const card = page.locator('.contest-card').filter({ has: title });
        const toolsTrigger = page.getByRole('button', { name: '展开系统工具菜单', exact: true });
        const toolsMenu = page.getByRole('group', { name: '系统工具菜单', exact: true });
        await title.waitFor();
        await toolsTrigger.click();
        await toolsMenu.getByRole('button', { name: '编辑', exact: true }).click();
        await card.getByRole('button', { name: '编辑「已绑定实训」', exact: true }).click();
        const editor = page.getByRole('dialog');
        const mapping = editor.getByRole('checkbox', { name: /Java 班级删除映射/ });
        assert.equal(await mapping.isChecked(), true);
        await mapping.uncheck();
        await editor.getByRole('button', { name: '保存', exact: true }).click();
        await editor.waitFor({ state: 'detached' });
        await page.waitForFunction(() => window.__calls.filter(call => call.url === '/competitions').length === 2);
        await toolsTrigger.click();
        await toolsMenu.getByRole('button', { name: '完成编辑', exact: true }).click();
        const callsAfterSave = await readMaintenanceCalls(page);
        assert.equal(callsAfterSave.find(call => call.method === 'PUT' && call.url === '/competitions/73').body.classDeleteMapping.enabled, false);

        await holdCardForMaintenance(page, title);
        const remove = page.getByRole('button', { name: '删除班级', exact: true });
        await remove.waitFor();
        assert.equal(await remove.isDisabled(), true);
        const explanation = page.getByText('班级删除映射未配置', { exact: true });
        assert.equal(await explanation.isVisible(), false);
        await remove.locator('..').hover();
        await explanation.waitFor();
        assert.equal(await page.getByRole('button', { name: '修复登录', exact: true }).isEnabled(), true);
        assert.equal(await page.getByRole('button', { name: '初始化系统', exact: true }).isEnabled(), true);
        assert.deepEqual(await readMaintenanceCalls(page), callsAfterSave);
    } finally { await page.close(); }
});

test('long-pressing a direct card shows disabled deletion without starting an SSO request', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=maintenance`);
        const title = page.getByRole('heading', { name: '直达实训', exact: true });
        const remove = page.getByRole('button', { name: '删除班级', exact: true });
        await title.waitFor();
        const beforePress = await readMaintenanceCalls(page);
        await holdCardForMaintenance(page, title);
        await remove.waitFor();
        assert.equal(await remove.isDisabled(), true);
        const explanation = page.getByText('直接跳转不支持删除班级', { exact: true });
        assert.equal(await explanation.isVisible(), false);
        await remove.locator('..').hover();
        await explanation.waitFor();
        assert.equal(await page.getByRole('button', { name: '修复登录', exact: true }).count(), 0);
        assert.equal(await page.getByRole('button', { name: '初始化系统', exact: true }).count(), 0);
        assert.deepEqual(await readMaintenanceCalls(page), beforePress);
        assert.deepEqual(await page.evaluate(() => window.__notifications), []);
    } finally { await page.close(); }
});

test('a reset account must change its password before the workbench loads', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=app&mustChange=1`);
        const dialog = page.getByRole('dialog', { name: '请先修改登录密码', exact: true });
        await dialog.waitFor();
        await page.keyboard.press('Escape');
        assert.equal(await dialog.isVisible(), true, 'Escape does not dismiss the required step');
        assert.equal(await page.getByRole('button', { name: '稍后修改' }).count(), 0);
        const protectedCalls = () => page.evaluate(() => window.__calls.filter(call => !['/auth/me', '/config/site'].includes(call.url)).map(call => call.url));
        assert.deepEqual(await protectedCalls(), [], 'no workbench requests run before the change');

        await page.getByLabel('新密码', { exact: true }).fill('123456');
        await page.getByLabel('确认新密码', { exact: true }).fill('123456');
        await page.getByRole('button', { name: '保存新密码并进入', exact: true }).click();
        await page.getByText('新密码不能继续使用默认密码 123456', { exact: true }).waitFor();
        assert.deepEqual(await protectedCalls(), []);

        await page.getByLabel('新密码', { exact: true }).fill('Chosen-Password-2026');
        await page.getByLabel('确认新密码', { exact: true }).fill('Chosen-Password-2026');
        await page.getByRole('button', { name: '保存新密码并进入', exact: true }).click();
        await dialog.waitFor({ state: 'detached' });
        await page.getByRole('button', { name: '打开个人资料', exact: true }).waitFor();
        assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), 'rotated-token');
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.url === '/auth/change-password').length), 1);
    } finally { await page.close(); }
});

test('during the reminder period the workbench keeps the security card clear of the support launcher', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=app&remind=1`);
        for (const sheet of ['src/styles/glass-dock.css', 'src/styles/support-chat.css']) await page.addStyleTag({ path: path.resolve(sheet) });
        await page.getByRole('button', { name: '打开个人资料', exact: true }).waitFor();
        assert.equal(await page.getByRole('dialog', { name: '请先修改登录密码' }).count(), 0, 'no lock before the deadline');
        const card = page.getByRole('region', { name: '完善账号安全', exact: true });
        await card.waitFor();
        await card.getByText('剩余 3 天', { exact: true }).waitFor();
        const box = await card.boundingBox();
        const launcher = page.getByRole('button', { name: /^打开客服/ });
        const launcherBox = await launcher.boundingBox();
        assert.ok(launcherBox, 'the support launcher is visible');
        assert.ok(box.x + box.width < launcherBox.x || box.y + box.height < launcherBox.y, 'security card and support launcher do not overlap');

        await card.getByRole('button', { name: '收起提醒', exact: true }).click();
        assert.match(await card.getAttribute('class'), /acct-card--exit/, 'collapsing plays the fold-away animation');
        await card.waitFor({ state: 'detached' });
        const edgeTab = page.getByRole('button', { name: /^账号安全待完善，剩余 3 天/ });
        const edgeBox = await edgeTab.boundingBox();
        assert.ok(edgeBox.y + edgeBox.height <= launcherBox.y, 'the collapsed reminder is an edge tab right above the support launcher');
        await edgeTab.click();
        await card.waitFor();
        assert.match(await card.getAttribute('class'), /acct-card--enter/, 'expanding grows the card back out');

        await card.getByLabel('绑定邮箱', { exact: true }).fill('bad');
        await card.getByRole('button', { name: '发送验证码', exact: true }).click();
        await card.getByText('请输入有效的邮箱地址', { exact: true }).waitFor();
        await card.getByLabel('绑定邮箱', { exact: true }).fill('Fixture@Example.invalid');
        await card.getByRole('button', { name: '发送验证码', exact: true }).click();
        assert.equal(await page.evaluate(() => window.__emailCodeSentTo), 'fixture@example.invalid', 'the code goes to the normalised address');
        await card.getByRole('button', { name: '60 秒', exact: true }).waitFor();
        await card.getByLabel('邮箱验证码', { exact: true }).fill('111111');
        await card.getByRole('button', { name: '确认绑定', exact: true }).click();
        await card.getByText('邮箱验证码无效或已过期', { exact: true }).waitFor();
        await card.getByLabel('邮箱验证码', { exact: true }).fill('246810');
        await card.getByRole('button', { name: '确认绑定', exact: true }).click();
        await card.getByLabel('绑定邮箱', { exact: true }).waitFor({ state: 'detached' });

        await card.getByLabel('新密码', { exact: true }).fill('Chosen-Password-2026');
        await card.getByLabel('确认新密码', { exact: true }).fill('Chosen-Password-2026');
        await card.getByRole('button', { name: '保存新密码', exact: true }).click();
        await card.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), 'rotated-token');
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('authUser')).user.email), 'fixture@example.invalid');
    } finally { await page.close(); }
});

test('the security card folds away after 10 seconds unless the user starts filling it in', async () => {
    const page = await browser.newPage();
    try {
        await page.clock.install();
        await page.goto(`${origin}/?mode=app&remind=1`);
        const card = page.getByRole('region', { name: '完善账号安全', exact: true });
        await card.waitFor();
        // The countdown is on the card: a note with the seconds and a ring on the collapse button.
        await card.getByText('10 秒后自动收起', { exact: false }).waitFor();
        assert.equal(await card.locator('.acct-timer-ring').count(), 1);
        await page.clock.fastForward(9_000);
        await card.getByText('1 秒后自动收起', { exact: false }).waitFor();
        assert.equal(await card.count(), 1, 'still open before 10 seconds');
        await page.clock.fastForward(1_500);
        await card.waitFor({ state: 'detached' });
        const edgeTab = page.getByRole('button', { name: /^账号安全待完善/ });
        await edgeTab.waitFor();

        // Reopened on purpose, it stays open.
        await edgeTab.click();
        await card.waitFor();
        assert.equal(await card.getByText('秒后自动收起', { exact: false }).count(), 0, 'no countdown on a card the user opened');
        await page.clock.fastForward(30_000);
        assert.equal(await card.count(), 1, 'a card the user opened does not fold itself away');

        // A fresh sign-in opens it again; typing keeps it open.
        await page.evaluate(() => sessionStorage.clear());
        await page.reload();
        await card.waitFor();
        await page.clock.fastForward(4_000);
        await card.getByLabel('新密码', { exact: true }).fill('Chosen');
        await card.getByText('已保持展开', { exact: true }).waitFor();
        assert.equal(await card.locator('.acct-timer-ring').count(), 0);
        await page.clock.fastForward(30_000);
        await card.getByText('已保持展开', { exact: true }).waitFor({ state: 'detached' });
        assert.equal(await card.count(), 1, 'a card being filled in stays open');
    } finally { await page.close(); }
});

test('a reset account can sign out from the required password step', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=app&mustChange=1`);
        await page.getByRole('dialog', { name: '请先修改登录密码', exact: true }).waitFor();
        await page.getByRole('button', { name: '退出登录', exact: true }).click();
        await page.waitForFunction(() => localStorage.getItem('authToken') === null);
        assert.deepEqual(await page.evaluate(() => window.__revokedSessions), ['fixture-token']);
    } finally { await page.close(); }
});

test('applying a returned profile does not restart application bootstrap or fetch protected SSO settings', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=app`);
        await page.getByRole('button', { name: '打开个人资料', exact: true }).waitFor();
        await page.waitForFunction(() => window.__calls.some(call => call.url.startsWith('/content/updates')));
        const before = await page.evaluate(() => window.__calls.map(call => call.url));
        await page.getByRole('button', { name: '打开个人资料', exact: true }).click();
        await page.getByRole('button', { name: '移除', exact: true }).click();
        await page.getByRole('button', { name: '保存资料', exact: true }).click();
        await page.getByRole('dialog', { name: '个人资料', exact: true }).waitFor({ state: 'detached' });
        const after = await page.evaluate(() => window.__calls.map(call => call.url));
        for (const url of ['/config/site', '/competitions', '/sso/student-accounts', '/ai/config', '/auth/me']) {
            assert.equal(after.filter(item => item === url).length, before.filter(item => item === url).length, `${url} should not reload for an avatar change`);
        }
        assert.equal(after.filter(url => url === '/sso-config').length, 0);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('authUser')).user.avatarDataUrl), null);
    } finally { await page.close(); }
});

test('a provider return checks only its agent task after auth and catalog load and removes only its callback parameter', async () => {
    const page = await browser.newPage();
    try {
        const nextUrl = `${origin}/?mode=agent-modules&deferCatalog=1&deferAuth=success&agentTaskId=42&source=return#tasks`;
        const cleanUrl = `${origin}/?mode=agent-modules&deferCatalog=1&deferAuth=success&source=return#tasks`;
        await page.goto(nextUrl);
        await page.waitForFunction(() => typeof window.__releaseAuth === 'function');
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url === '/paas-v2/result')), false);
        assert.equal(page.url(), nextUrl);
        await page.evaluate(() => window.__releaseAuth());
        await page.waitForFunction(() => typeof window.__releaseCatalog === 'function');
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url === '/paas-v2/result')), false);
        assert.equal(page.url(), nextUrl);
        await page.evaluate(() => window.__releaseCatalog());
        const returnedTask = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '甲类指标解读' }) });
        await returnedTask.getByRole('button', { name: '得分详情', exact: true }).waitFor();
        assert.match(await returnedTask.getByRole('status').textContent(), /86\.5\s*分/);
        await page.waitForURL(cleanUrl);
        assert.deepEqual(await page.evaluate(() => {
            window.dispatchEvent(new Event('focus'));
            document.dispatchEvent(new Event('visibilitychange'));
            return window.__calls.filter(call => call.url === '/paas-v2/result');
        }), [{ method: 'POST', url: '/paas-v2/result', body: { competitionId: 42 } }]);

        await page.reload();
        await page.waitForFunction(() => typeof window.__releaseAuth === 'function');
        await page.evaluate(() => window.__releaseAuth());
        await page.waitForFunction(() => typeof window.__releaseCatalog === 'function');
        await page.evaluate(() => window.__releaseCatalog());
        await returnedTask.getByRole('heading', { name: '甲类指标解读' }).waitFor();
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url === '/paas-v2/result')), false);
    } finally { await page.close(); }
});

test('an agent return follows up while scoring, then stops at the final result', async () => {
    const page = await browser.newPage();
    try {
        await page.clock.install();
        await page.goto(`${origin}/?mode=agent-modules&deferCatalog=1&agentTaskId=42`);
        await page.waitForFunction(() => typeof window.__releaseCatalog === 'function');
        await page.evaluate(() => {
            window.__agentResult = { status: 'scoring', score: null };
            window.__releaseCatalog();
        });
        const task = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '甲类指标解读' }) });
        await task.getByRole('status').filter({ hasText: '评分中' }).waitFor();
        await page.evaluate(() => { window.__agentResult = { status: 'completed', score: 91 }; });
        await page.clock.fastForward(60_100);
        await task.getByRole('button', { name: '得分详情', exact: true }).waitFor();
        assert.match(await task.getByRole('status').textContent(), /91\s*分/);
        await page.clock.fastForward(90_000);
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(call => call.url === '/paas-v2/result').map(call => call.body.competitionId)), [42, 42]);
    } finally { await page.close(); }
});

test('a provider return scrolls its agent task into view and makes only that card glow for a while', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 360 } });
    try {
        await page.clock.install();
        await page.goto(`${origin}/?mode=agent-modules&deferCatalog=1&agentTaskId=42`);
        await page.waitForFunction(() => typeof window.__releaseCatalog === 'function');
        await page.evaluate(() => window.__releaseCatalog());
        const glowing = page.locator('.agent-task-card--spotlight');
        await glowing.waitFor();
        assert.equal(await glowing.count(), 1);
        assert.equal(await glowing.getAttribute('data-agent-task-id'), '42');
        await glowing.getByText('刚刚返回', { exact: true }).waitFor();
        const box = await glowing.evaluate(card => {
            const rect = card.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom, viewport: window.innerHeight };
        });
        assert.ok(box.bottom > 0 && box.top < box.viewport, `returned card should be on screen: ${JSON.stringify(box)}`);
        await page.clock.fastForward(7_500);
        await glowing.waitFor({ state: 'detached' });
        assert.equal(await page.getByText('刚刚返回', { exact: true }).count(), 0);
    } finally { await page.close(); }
});

test('a task found scoring is checked once a minute, and a manual refresh restarts the minute', async () => {
    const page = await browser.newPage();
    try {
        await page.clock.install();
        await page.goto(`${origin}/?mode=agent-score`);
        await page.getByRole('button', { name: '进入智能体任务', exact: true }).click();
        await page.getByText('未查分', { exact: true }).waitFor();
        await page.evaluate(() => { window.__agentResult = { status: 'scoring', score: null }; });
        await page.getByRole('button', { name: '查询得分', exact: true }).click();
        await page.getByText('评分中', { exact: true }).waitFor();
        // Checks run quietly: no extra hint that would resize the card.
        assert.equal(await page.getByText('每分钟自动查询').count(), 0);
        const resultCalls = () => page.evaluate(() => window.__calls.filter(call => call.url === '/paas-v2/result').length);
        assert.equal(await resultCalls(), 1);

        // Nothing more inside the minute; the automatic check comes at one minute.
        await page.clock.fastForward(59_000);
        assert.equal(await resultCalls(), 1);
        await page.clock.fastForward(1100);
        await page.waitForFunction(() => window.__calls.filter(call => call.url === '/paas-v2/result').length === 2);

        // A manual refresh 30s later pushes the next automatic check a full minute out.
        await page.clock.fastForward(30_000);
        await page.getByRole('button', { name: '刷新得分', exact: true }).click();
        await page.waitForFunction(() => window.__calls.filter(call => call.url === '/paas-v2/result').length === 3);
        await page.getByText('评分中', { exact: true }).waitFor();
        await page.clock.fastForward(45_000);
        assert.equal(await resultCalls(), 3);

        await page.evaluate(() => { window.__agentResult = { status: 'completed', score: 78 }; });
        await page.clock.fastForward(16_000);
        await page.getByRole('button', { name: '得分详情', exact: true }).waitFor();
        assert.match(await page.getByRole('status').textContent(), /78\s*分/);
        await page.clock.fastForward(300_000);
        assert.equal(await resultCalls(), 4);
    } finally { await page.close(); }
});

test('reset cancels the next score check scheduled after an agent return', async () => {
    const page = await browser.newPage();
    try {
        await page.clock.install();
        await page.goto(`${origin}/?mode=agent-modules&deferCatalog=1&agentTaskId=42`);
        await page.waitForFunction(() => typeof window.__releaseCatalog === 'function');
        await page.evaluate(() => {
            window.__agentResult = { status: 'scoring', score: null };
            window.__releaseCatalog();
        });
        const task = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '甲类指标解读' }) });
        await task.getByRole('status').filter({ hasText: '评分中' }).waitFor();
        await task.getByRole('button', { name: '重置任务', exact: true }).click();
        await page.waitForFunction(() => window.__calls.some(call => call.url === '/paas-v2/reset'));
        // The reset awaits a catalog reload. Complete it using the normal fixture path.
        await page.evaluate(() => window.__releaseCatalog());
        await page.clock.fastForward(90_000);
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(call => call.url === '/paas-v2/result').map(call => call.body.competitionId)), [42]);
    } finally { await page.close(); }
});

test('a return parameter for an unavailable or non-agent card does not trigger a score lookup', async () => {
    const page = await browser.newPage();
    try {
        const cleanUrl = `${origin}/?mode=agent-modules#tasks`;
        const invalidIds = [[99999], [90], ['42x'], [42, 51]];
        for (const taskIds of invalidIds) {
            const params = new URLSearchParams({ mode: 'agent-modules' });
            taskIds.forEach(taskId => params.append('agentTaskId', taskId));
            await page.goto(`${origin}/?${params}#tasks`);
            await page.waitForURL(cleanUrl);
            await page.getByRole('heading', { name: '甲类指标解读' }).waitFor();
            assert.equal(await page.evaluate(() => window.__calls.some(call => call.url === '/paas-v2/result')), false);
        }
    } finally { await page.close(); }
});

test('a provider return waits through a fresh login and looks up the returned task', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        const nextUrl = `${origin}/?mode=agent-modules&signedOut=1&deferCatalog=1&agentTaskId=42`;
        const cleanUrl = `${origin}/?mode=agent-modules&signedOut=1&deferCatalog=1`;
        await page.goto(nextUrl);
        await page.locator('#login-username').fill('fixture-user');
        assert.equal(page.url(), nextUrl);
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url === '/paas-v2/result')), false);
        await page.locator('#login-password').fill('fixture-password');
        await page.getByRole('button', { name: '登录', exact: true }).click();
        await page.waitForFunction(() => typeof window.__releaseCatalog === 'function');
        assert.equal(page.url(), nextUrl);
        await page.evaluate(() => window.__releaseCatalog());
        const returnedTask = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '甲类指标解读' }) });
        await returnedTask.getByRole('button', { name: '得分详情', exact: true }).waitFor();
        await page.waitForURL(cleanUrl);
        assert.deepEqual(await page.evaluate(() => window.__calls
            .filter(call => call.url === '/paas-v2/result').map(call => call.body)), [{ competitionId: 42 }]);
    } finally { await page.close(); }
});

test('a delayed 401 for the previous account cannot log out the replacement session', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=auth&deferAuth=1`);
        await page.waitForFunction(() => typeof window.__releaseAuth === 'function');
        await page.evaluate(() => {
            window.__session.handleLoginSuccess({ id: 8, username: 'replacement-user', role: 'student' }, 'replacement-token', { animate: false });
        });
        await page.getByText('replacement-user', { exact: true }).waitFor();
        await page.evaluate(() => window.__releaseAuth());
        await page.waitForFunction(() => window.__oldAuthRejected === true);
        assert.equal(await page.getByTestId('session-user').textContent(), 'replacement-user');
        assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), 'replacement-token');
        assert.deepEqual(await page.evaluate(() => window.__notifications), []);
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-unauthorized', { detail: { token: null } })));
        assert.equal(await page.getByTestId('session-user').textContent(), 'replacement-user');
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-unauthorized', { detail: { token: 'replacement-token' } })));
        await page.getByText('anonymous', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), null);
    } finally { await page.close(); }
});

test('a password change adopts the rotated token and sign-out revokes it on the server', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=auth&signedOut=1`);
        await page.getByText('anonymous', { exact: true }).waitFor();
        await page.evaluate(() => window.__session.handleLoginSuccess(
            { ...window.__profileUser, passwordChangeRecommended: true }, 'fixture-token', { animate: false }
        ));
        await page.waitForFunction(() => window.__session.authStatus === 'authenticated');
        const meCalls = await page.evaluate(() => window.__calls.filter(call => call.url === '/auth/me').length);
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-token-rotated', {
            detail: { previous: 'fixture-token', token: 'rotated-token' }
        })));
        await page.waitForFunction(() => window.__session.token === 'rotated-token');
        assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), 'rotated-token');
        assert.equal(await page.evaluate(() => window.__session.currentUser.passwordChangeRecommended), false);
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.url === '/auth/me').length), meCalls,
            'the rotated token is already verified');
        // A late 401 for the revoked token must not sign the user out.
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-unauthorized', { detail: { token: 'fixture-token' } })));
        assert.equal(await page.getByTestId('session-user').textContent(), 'fixture-user');
        // A rotation for a token this tab does not hold is ignored.
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-token-rotated', {
            detail: { previous: 'someone-else', token: 'foreign-token' }
        })));
        assert.equal(await page.evaluate(() => window.__session.token), 'rotated-token');
        await page.evaluate(() => window.__session.handleLogout());
        await page.getByText('anonymous', { exact: true }).waitFor();
        assert.deepEqual(await page.evaluate(() => window.__revokedSessions), ['rotated-token']);
    } finally { await page.close(); }
});

test('switching accounts and signing out synchronizes already-open tabs', async () => {
    const context = await browser.newContext();
    try {
        const original = await context.newPage();
        const other = await context.newPage();
        const fixtureUrl = `${origin}/?mode=auth&signedOut=1`;
        await original.goto(fixtureUrl);
        await other.goto(fixtureUrl);
        await original.getByText('anonymous', { exact: true }).waitFor();
        await other.getByText('anonymous', { exact: true }).waitFor();
        await original.evaluate(() => window.__session.handleLoginSuccess(
            window.__profileUser, 'fixture-token', { animate: false }
        ));
        await other.getByText('fixture-user', { exact: true }).waitFor();
        await other.waitForFunction(() => window.__session.authStatus === 'authenticated');
        await other.evaluate(() => window.__session.handleLoginSuccess(
            { id: 8, username: 'replacement-user', role: 'student' }, 'replacement-token', { animate: false }
        ));
        await original.getByText('replacement-user', { exact: true }).waitFor();
        await original.waitForFunction(() => window.__session.authStatus === 'authenticated');
        assert.equal(await original.evaluate(() => window.__calls.filter(call => call.url === '/auth/me').length), 1);
        await other.evaluate(() => window.__session.handleLogout());
        await original.getByText('anonymous', { exact: true }).waitFor();
        assert.equal(await original.evaluate(() => window.__session.token), null);
    } finally { await context.close(); }
});

test('offline startup only restores a profile that belongs to the active login', async () => {
    const user = { id: 7, username: 'cached-user', role: 'student' };
    const payload = Buffer.from(JSON.stringify({ id: 7, role: 'student' })).toString('base64url');
    const token = `header.${payload}.fixture`;
    for (const [cached, expectedUser] of [
        [{ token, user }, 'cached-user'],
        [{ token: 'previous-login', user }, 'anonymous'],
        // A bare profile (the retired cache format) is never trusted.
        [user, 'anonymous']
    ]) {
        const page = await browser.newPage();
        try {
            await page.addInitScript(({ token, cached }) => {
                localStorage.setItem('authToken', token);
                localStorage.setItem('authUser', JSON.stringify(cached));
            }, { token, cached });
            await page.goto(`${origin}/?mode=auth&signedOut=1&authOffline=1`);
            await page.waitForFunction(() => window.__notifications?.length === 1);
            assert.equal(await page.getByTestId('session-user').textContent(), expectedUser);
        } finally { await page.close(); }
    }
});

test('system tools opens creation by keyboard and preserves the separate card editing mode', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=maintenance`);
        const trigger = page.getByRole('button', { name: '系统工具', exact: true });
        const menuToggle = page.getByRole('button', { name: '展开系统工具菜单', exact: true });
        const tools = page.locator('.nav-tools__menu');
        const edit = tools.getByRole('button', { name: '编辑', exact: true });
        const disclosure = tools.getByRole('button', { name: '展开创建选项' });
        await trigger.press('ArrowDown');
        await page.waitForFunction(() => document.activeElement?.textContent.trim() === '编辑');
        assert.equal(await menuToggle.getAttribute('aria-expanded'), 'true');
        assert.equal(await tools.getByRole('button', { name: '系统设置', exact: true }).count(), 0);
        await edit.press('ArrowRight');
        const contest = tools.getByRole('button', { name: '创建竞赛卡片', exact: true });
        await page.waitForFunction(() => document.activeElement?.textContent.trim() === '创建竞赛卡片');
        assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
        assert.equal(await edit.getAttribute('aria-pressed'), 'false');
        await contest.press('Escape');
        assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
        await disclosure.press('Escape');
        assert.equal(await menuToggle.getAttribute('aria-expanded'), 'false');

        await menuToggle.press('Enter');
        await edit.click();
        assert.equal(await menuToggle.getAttribute('aria-expanded'), 'false');
        await menuToggle.press('Enter');
        const done = tools.getByRole('button', { name: '完成编辑', exact: true });
        assert.equal(await done.getAttribute('aria-pressed'), 'true');
        await done.click();
        await menuToggle.press('Enter');
        assert.equal(await edit.getAttribute('aria-pressed'), 'false');
    } finally { await page.close(); }
});

test('the settings switch keeps its button and focus through repeated page changes', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=maintenance`);
        const trigger = page.getByRole('button', { name: '系统工具', exact: true });
        const exit = page.getByRole('button', { name: '退出设置', exact: true });
        const workbench = page.locator('.dashboard-view--workbench');
        const settings = page.locator('.dashboard-view--settings');
        const originalButton = await trigger.elementHandle();

        for (let round = 0; round < 2; round++) {
            await trigger.press('Enter');
            assert.equal(await exit.evaluate((button, original) => button === original && document.activeElement === button, originalButton), true);
            assert.equal(await workbench.evaluate(element => element.inert), true);
            assert.equal(await settings.evaluate(element => element.inert), false);

            await exit.press('Enter');
            assert.equal(await trigger.evaluate((button, original) => button === original && document.activeElement === button, originalButton), true);
            assert.equal(await workbench.evaluate(element => element.inert), false);
            assert.equal(await settings.evaluate(element => element.inert), true);
        }
        await settings.locator('.settings-shell').waitFor({ state: 'detached' });
    } finally { await page.close(); }
});

test('sending a page of gifts produces one distinct, compact gift per recipient', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=maintenance`);
        const toolsButton = page.getByRole('button', { name: '系统工具', exact: true });
        await toolsButton.waitFor();
        await page.evaluate(() => {
            const previous = window.__testApi;
            window.__testApi = (method, url, ...args) => url.startsWith('/users?')
                ? Array.from({ length: 50 }, (_, index) => ({ id: index + 1, username: `student-${index + 1}`, role: 'student' }))
                : previous(method, url, ...args);
        });
        await toolsButton.click();
        await page.getByRole('button', { name: '赠送礼物' }).click();
        await page.getByRole('button', { name: 'student-50', exact: true }).waitFor();
        await page.getByPlaceholder(/礼物名称/).fill('Fixture gift');
        await page.getByPlaceholder(/请输入跳转链接/).fill('https://fixture.example/help');
        await page.getByRole('button', { name: '全选', exact: true }).click();
        await page.getByRole('button', { name: '发送礼物', exact: true }).click();
        const gifts = await page.evaluate(() => window.__calls.find(call => call.url === '/content/gifts').body);
        assert.equal(new Set(gifts.map(gift => gift.id)).size, 50);
        assert.equal(new Set(gifts.map(gift => gift.targetUserId)).size, 50);
        assert.ok(gifts.every(gift => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(gift.id) && !('targetUsers' in gift)));
    } finally { await page.close(); }
});

test('received gifts use a separate glass dock and keep text readable after acknowledging it', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    try {
        await page.goto(`${origin}/?mode=app&incomingGifts=1&remind=1`);
        for (const file of [
            'src/styles/cloudflare-components.css', 'src/styles/glass-dock.css', 'src/styles/support-chat.css',
            'src/styles/gift-notice.css', 'src/styles/window-motion.css'
        ]) await page.addStyleTag({ path: path.resolve(file) });

        const gift = page.getByRole('region', { name: '礼物', exact: true });
        await gift.getByRole('heading', { name: '学习笔记' }).waitFor();
        assert.equal(await page.getByRole('dialog', { name: '礼物' }).count(), 0);
        await gift.getByRole('button', { name: '稍后查看' }).click();

        await page.setViewportSize({ width: 320, height: 700 });
        const launcher = page.getByRole('button', { name: '打开礼物，2 份未读' });
        const supportTab = page.getByRole('button', { name: '打开客服' });
        const [giftBounds, supportBounds] = await Promise.all([
            launcher.boundingBox(), supportTab.boundingBox()
        ]);
        assert.ok(giftBounds.y + giftBounds.height < supportBounds.y);
        assert.equal(await page.evaluate(() => window.__calls.filter(call => call.url.endsWith('/read')).length), 0);

        await launcher.click();
        await gift.getByRole('button', { name: '收起礼物到右侧边缘' }).waitFor();
        const mobilePanel = await gift.boundingBox();
        assert.ok(mobilePanel.x >= 0 && mobilePanel.x + mobilePanel.width <= 320);
        await supportTab.click();
        await page.getByRole('button', { name: '收起客服' }).waitFor();
        await gift.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: '收起客服' }).click();
        await gift.getByRole('button', { name: '查看详情' }).click();
        await gift.getByText('这是礼物正文。').waitFor();
        await page.waitForFunction(() => window.__calls.some(call => call.url === '/content/gifts/note/read'));
        await gift.getByRole('button', { name: '完成' }).click();
        const link = gift.getByRole('link', { name: '立即打开' });
        assert.equal(await link.getAttribute('target'), '_blank');
        assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
        await page.context().route('https://gifts.example/lesson', route => route.fulfill({ body: 'Lesson' }));
        const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
        await popup.waitForURL('https://gifts.example/lesson');
        await popup.close();
        await gift.waitFor({ state: 'detached' });
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(call => call.url.endsWith('/read')).map(call => call.url)), [
            '/content/gifts/note/read', '/content/gifts/link/read'
        ]);
    } finally { await page.close(); }
});

test('site settings keeps a copy draft while appearance is saved and preserves both changes', async () => {
    const page = await browser.newPage();
    try {
        const readSiteWrites = () => page.evaluate(() => window.__calls
            .filter(call => call.method === 'POST' && call.url === '/config/site')
            .map(call => call.body));
        await page.goto(`${origin}/?mode=maintenance`);
        await page.getByRole('button', { name: '系统工具', exact: true }).click();

        const sidebar = page.locator('.settings-shell > aside');
        await sidebar.getByRole('button', { name: '站点设置', exact: true }).click();
        assert.equal(await sidebar.getByRole('button', { name: '全局文案', exact: true }).count(), 0);
        assert.equal(await sidebar.getByRole('button', { name: '界面外观', exact: true }).count(), 0);
        const sidebarLabels = (await sidebar.getByRole('button').allTextContents()).map(label => label.trim());
        const accessConfigIndex = sidebarLabels.indexOf('免密登录配置');
        assert.deepEqual(sidebarLabels.slice(accessConfigIndex, accessConfigIndex + 3), [
            '免密登录配置', '账号管理 API', '数据库配置'
        ]);

        const copyTab = page.getByRole('button', { name: '全局文案', exact: true });
        const appearanceTab = page.getByRole('button', { name: '界面外观', exact: true });
        await copyTab.click();
        const welcomeEditor = page.getByRole('textbox', { name: /显示文案/ });
        const initialWelcome = await welcomeEditor.inputValue();
        const draftWelcome = '欢迎访问测试站点';
        await welcomeEditor.fill(draftWelcome);

        await appearanceTab.click();
        await page.getByRole('button', { name: 'Dark', exact: true }).click();
        await page.getByText('当前：深色模式', { exact: true }).waitFor();
        const appearanceWrites = await readSiteWrites();
        assert.equal(appearanceWrites.length, 1);
        assert.equal(appearanceWrites[0].globalTheme.lightDark, 'dark');
        assert.equal(appearanceWrites[0].loginWelcomeTitle, initialWelcome);

        await copyTab.click();
        assert.equal(await welcomeEditor.inputValue(), draftWelcome);
        await page.getByRole('button', { name: '保存并生效', exact: true }).click();
        await page.getByRole('button', { name: '已保存并生效', exact: true }).waitFor();
        const writes = await readSiteWrites();
        assert.equal(writes.length, 2);
        assert.equal(writes[1].loginWelcomeTitle, draftWelcome);
        assert.deepEqual(writes[1].globalTheme, appearanceWrites[0].globalTheme);
    } finally { await page.close(); }
});

async function openAppearance(page) {
    await page.goto(`${origin}/?mode=maintenance`);
    await page.addStyleTag({ path: path.resolve('src/styles/appearance-preview.css') });
    for (const name of ['系统工具', '站点设置', '界面外观']) {
        await page.getByRole('button', { name, exact: true }).click();
    }
    await page.getByRole('button', { name: '预览模式' }).waitFor();
}

test('festival previews are local, switch real pages and restore the editor on Escape', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
    try {
        await openAppearance(page);
        const original = await page.evaluate(() => localStorage.getItem('competition_hub_site_config'));
        const trigger = page.getByRole('button', { name: '预览模式' });
        await trigger.scrollIntoViewIfNeeded();
        const scroll = await page.evaluate(() => window.scrollY);
        await trigger.click();
        const dialog = page.getByRole('dialog', { name: '外观预览' });
        await dialog.waitFor();
        assert.equal(await dialog.evaluate(el => el.scrollWidth === el.clientWidth), true);
        await dialog.getByRole('button', { name: '节日', exact: true }).click();
        for (const id of ['christmas', 'lunar_new_year', 'halloween', 'mid_autumn', 'dragon_boat', 'yuanxiao', 'qingming']) {
            await page.locator(`[data-scene="immersive:${id}"] .layered-scene-layer--sky`).waitFor({ state: 'attached' });
            await page.locator('[data-appearance-preview] > canvas').waitFor({ state: 'attached' });
            assert.equal(await page.locator('[data-appearance-preview] > canvas').count(), 1);
            await page.keyboard.press('ArrowRight');
        }
        await dialog.getByRole('button', { name: '深色' }).click();
        await dialog.getByRole('button', { name: '纯背景' }).click();
        for (const width of [320, 360, 390]) {
            await page.setViewportSize({ width, height: 780 });
            assert.equal(await dialog.evaluate(el => el.scrollWidth === el.clientWidth), true, `预览栏宽度 ${width}`);
        }
        await dialog.getByRole('button', { name: '收起预览栏' }).click();
        assert.equal(await dialog.getByRole('button').count(), 1);
        await page.keyboard.press('ArrowLeft');
        await page.locator('[data-scene="immersive:qingming"]').waitFor({ state: 'attached' });
        await dialog.getByRole('button', { name: '展开预览栏' }).click();
        await dialog.getByRole('button', { name: '下一个节日' }).click();
        await dialog.getByRole('button', { name: '登录页' }).click();
        await page.locator('.dark[data-appearance-preview="login"] [inert] .login-auth-card').waitFor({ state: 'attached' });
        await dialog.getByRole('button', { name: '工作台' }).click();
        await page.locator('[data-appearance-preview="dashboard"] .dashboard-view--workbench[data-active="true"][inert] .contest-card').first().waitFor({ state: 'attached' });
        assert.equal(await page.locator('.dashboard-navbar').getAttribute('data-immersive'), 'christmas');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        await page.waitForFunction(top => window.scrollY === top, scroll);
        assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
        assert.equal(await page.locator('[data-appearance-preview],.login-auth-card,.immersive-wallpaper-layer').count(), 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('competition_hub_site_config')), original);
        assert.deepEqual(await page.evaluate(() => window.__calls.filter(call =>
            (call.url === '/config/site' && call.method === 'POST') || call.url.startsWith('/auth/setup-status'))), []);
    } finally { await page.close(); }
});

test('preview applies only the last selection, keeps failed changes and respects reduced motion', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        await openAppearance(page);
        await page.evaluate(() => {
            const original = window.__testApi;
            let fail = true;
            window.__testApi = async (method, url, body, token) => {
                if (url === '/wallpapers' && method === 'GET') {
                    return { wallpapers: [{ id: 7, title: '春日', content_hash: 'abc', source_type: 'bing' }] };
                }
                if (url === '/config/site' && method === 'POST' && fail) {
                    fail = false;
                    throw new Error('保存失败');
                }
                return original(method, url, body, token);
            };
        });
        await page.getByRole('button', { name: '预览模式' }).click();
        const dialog = page.getByRole('dialog', { name: '外观预览' });
        const choose = name => dialog.getByRole('button', { name, exact: true }).click();
        await choose('壁纸');
        await choose('春日');
        await choose('主色调');
        await choose('梦幻紫');
        await choose('节日');
        await choose('中秋佳节');
        await choose('深色');
        await page.locator('[data-scene="immersive:mid_autumn"][data-scene-phase="static"]').waitFor({ state: 'attached' });
        assert.equal(await page.locator('[data-appearance-preview] > canvas').count(), 0);
        await choose('应用到全站');
        await dialog.getByRole('alert').waitFor();
        assert.equal(await dialog.getByRole('button', { name: '中秋佳节', exact: true }).getAttribute('aria-pressed'), 'true');
        await choose('应用到全站');
        await dialog.waitFor({ state: 'detached' });
        const writes = await page.evaluate(() => window.__calls.filter(call =>
            (call.url === '/config/site' || call.url.startsWith('/wallpapers')) && call.method !== 'GET'));
        assert.equal(writes.length, 1);
        const saved = writes[0].body.globalTheme;
        assert.equal(saved.immersive, 'mid_autumn');
        assert.equal(saved.effectMode, 'immersive');
        assert.equal(saved.lightDark, 'dark');
        assert.equal(saved.manualColor, 'blue');
        assert.equal(saved.wallpaperId, null);
        assert.equal(saved.systemEffects.dashboardCardReveal, true);
    } finally { await page.close(); }
});

test('swiping theme cards saves once and queued choices keep newer appearance settings', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        const readWrites = () => page.evaluate(() => window.__calls
            .filter(call => call.method === 'POST' && call.url === '/config/site')
            .map(({ body }) => [body.globalTheme.effectMode, body.globalTheme.manualColor, body.globalTheme.lightDark]));
        const choose = color => page.locator(`.theme-carousel-swatch[data-theme-key=${color}]`).click();
        const release = () => page.evaluate(() => {
            const resolve = window.__releaseThemeSave;
            window.__releaseThemeSave = null;
            resolve();
        });

        await page.goto(`${origin}/?mode=maintenance`);
        // The component fixture omits the app stylesheet. Supply the snapping layout for the mouse gesture.
        await page.addStyleTag({ content: `
            .theme-carousel-viewport { width: min(75vw, 660px); overflow: auto hidden; scroll-snap-type: x mandatory; }
            .theme-carousel-rail { display: flex; width: 100%; }
            .theme-carousel-rail::before, .theme-carousel-rail::after { content: ''; flex: 0 0 15%; }
            .theme-carousel-slide { flex: 0 0 70%; min-width: 0; height: 150px; scroll-snap-align: center; }
            .theme-carousel-art { width: 100%; height: 100px; pointer-events: none; }
        ` });
        await page.getByRole('button', { name: '系统工具', exact: true }).click();
        await page.getByRole('button', { name: '站点设置', exact: true }).click();
        await page.getByRole('button', { name: '界面外观', exact: true }).click();
        await page.getByRole('button', { name: /手动选择主色调/ }).click();
        const viewport = page.locator('.theme-carousel-viewport');
        await viewport.scrollIntoViewIfNeeded();
        const initialWrites = await readWrites();
        assert.equal(initialWrites.length, 1);
        const [initialMode, initialColor, initialLightDark] = initialWrites[0];
        assert.equal(initialMode, 'color');
        assert.equal(initialColor, 'blue');

        await page.evaluate(() => {
            const original = window.__testApi;
            window.__holdThemeColor = 'red';
            window.__testApi = async (method, url, body, ...args) => {
                const response = await original(method, url, body, ...args);
                if (method === 'POST' && url === '/config/site' && body.globalTheme.manualColor === window.__holdThemeColor) {
                    window.__holdThemeColor = null;
                    await new Promise(resolve => { window.__releaseThemeSave = resolve; });
                }
                return response;
            };
        });

        const { x, y, width, height } = await viewport.boundingBox();
        await page.mouse.move(x + width * .75, y + height / 2);
        await page.mouse.down();
        await page.mouse.move(x + width * .2, y + height / 2, { steps: 10 });
        assert.deepEqual(await readWrites(), initialWrites);
        await page.mouse.up();
        await page.waitForFunction(() => typeof window.__releaseThemeSave === 'function');
        assert.deepEqual(await readWrites(), [...initialWrites, ['color', 'red', initialLightDark]]);

        await choose('orange');
        await choose('yellow');
        await page.getByRole('button', { name: 'Dark', exact: true }).click();
        await release();
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('competition_hub_site_config')).globalTheme.manualColor === 'yellow');
        const afterDark = [...initialWrites, ['color', 'red', initialLightDark], ['color', 'red', 'dark'], ['color', 'yellow', 'dark']];
        assert.deepEqual(await readWrites(), afterDark);

        await page.evaluate(() => { window.__holdThemeColor = 'green'; });
        await choose('green');
        await page.waitForFunction(() => typeof window.__releaseThemeSave === 'function');
        await choose('teal');
        await page.getByRole('button', { name: /默认效果/ }).click();
        await release();
        await viewport.waitFor({ state: 'detached' });
        await page.getByRole('button', { name: 'Light', exact: true }).click();
        await page.getByText('当前：浅色模式', { exact: true }).waitFor();
        assert.deepEqual(await readWrites(), [...afterDark, ['color', 'green', 'dark'], ['default', 'green', 'dark'], ['default', 'green', 'light']]);
    } finally { await page.close(); }
});

test('a wide SVG uploads as a proportional transparent raster image and malformed SVG is rejected', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=logo-upload`);
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 120"><rect x="120" y="30" width="240" height="60" fill="#236bc5"/></svg>';
        const image = await page.evaluate(async markup => {
            const file = new File([markup], 'brand.svg', { type: 'image/svg+xml' });
            const dataUrl = await window.__prepareLogoDataUrl(file);
            const raster = await (await fetch(dataUrl)).blob();
            const bitmap = await createImageBitmap(raster);
            try {
                const canvas = document.createElement('canvas');
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                const context = canvas.getContext('2d');
                context.drawImage(bitmap, 0, 0);
                return {
                    type: raster.type,
                    size: raster.size,
                    width: bitmap.width,
                    height: bitmap.height,
                    cornerAlpha: context.getImageData(0, 0, 1, 1).data[3],
                    centerAlpha: context.getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2), 1, 1).data[3]
                };
            } finally { bitmap.close(); }
        }, svg);
        assert.match(image.type, /^image\/(png|webp)$/);
        assert.ok(image.size > 0 && image.size <= 100 * 1024);
        assert.ok(image.width > 0 && image.height > 0);
        assert.ok(Math.abs(image.width / image.height - 4) < 0.05, `${image.width}x${image.height}`);
        assert.equal(image.cornerAlpha, 0);
        assert.equal(image.centerAlpha, 255);

        await assert.rejects(page.evaluate(() => window.__prepareLogoDataUrl(new File(
            ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 120"><rect></svg>'],
            'broken.svg', { type: 'image/svg+xml' }
        ))));
    } finally { await page.close(); }
});

test('brand image alignment balances visible pixels within transparent margins', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/?mode=logo-upload`);
        const offsets = await page.evaluate(async () => {
            const getOffset = async shapes => {
                const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100">${shapes}</svg>`;
                const image = new Image();
                image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
                await image.decode();
                return window.__getBrandImageCenterOffset(image);
            };
            // The body and descender have centered outer bounds, but vary in visual weight.
            const wordmark = '<rect x="40" y="20" width="320" height="30"/><rect x="180" y="50" width="40" height="30"/>';
            return {
                upper: await getOffset(wordmark),
                mirrored: await getOffset(`<g transform="translate(0 100) scale(1 -1)">${wordmark}</g>`),
                centered: await getOffset('<rect x="100" y="25" width="200" height="50"/>'),
                nearTop: await getOffset('<rect x="100" y="8" width="200" height="20"/>'),
                empty: await getOffset('')
            };
        });
        assert.ok(offsets.upper > 11 && offsets.upper < 12.5, `upper offset: ${offsets.upper}%`);
        assert.ok(Math.abs(offsets.upper + offsets.mirrored) < 0.1);
        assert.equal(offsets.centered, 0);
        assert.equal(offsets.nearTop, 12.5);
        assert.equal(offsets.empty, 0);
    } finally { await page.close(); }
});

test('80 competition cards share the dashboard clock and skip idle dimension reads', async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    try {
        await page.clock.install();
        await page.addInitScript(() => {
            window.__cardDimensionsRead = 0;
            for (const property of ['offsetWidth', 'offsetHeight']) {
                const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, property);
                Object.defineProperty(HTMLElement.prototype, property, {
                    ...descriptor,
                    get() {
                        if (this.classList.contains('contest-card')) window.__cardDimensionsRead++;
                        return descriptor.get.call(this);
                    }
                });
            }
            const interval = window.setInterval.bind(window);
            window.__halfMinuteTimers = 0;
            window.setInterval = (callback, delay, ...args) => {
                if (delay === 30_000) window.__halfMinuteTimers++;
                return interval(callback, delay, ...args);
            };
        });
        await page.goto(`${origin}/?mode=app&timedCards=1`);
        await page.getByRole('heading', { name: 'Fixture card 80', exact: true }).waitFor();
        const timedCard = page.locator('.contest-card').filter({ has: page.getByRole('heading', { name: 'Fixture card 1', exact: true }) });
        await timedCard.getByText(/开启/).waitFor();
        await page.evaluate(() => window.dispatchEvent(new Event('resize')));
        assert.equal(await page.evaluate(() => window.__cardDimensionsRead), 0);
        assert.equal(await page.evaluate(() => window.__halfMinuteTimers), 1);
        await page.clock.fastForward(31_000);
        await timedCard.getByText('长期开放', { exact: true }).waitFor();
    } finally { await page.close(); }
});

test('simulation: system tools assembles an agent task and two products, prepares them and shows invite progress', async () => {
    const page = await browser.newPage({ viewport: { width: 1250, height: 820 } });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            const cards = ['网络营销', '数据分析'].map((title, i) => ({ id: i + 1, title, category: '实训', ssoSelection: { mode: 'auto' } }));
            const profile = { id: 7, name: '智能体平台', method: 'paasV2' };
            cards.push({ id: 8, title: '直播脚本撰写', category: '', kind: 'agent', agentGroupTitle: 'Other智能体', agentGroupSort: 20000,
                ssoSelection: { mode: 'auto', profile } });
            cards.push({ id: 9, title: '智能客服任务', category: '', kind: 'agent', agentGroupTitle: '大渔智能体', agentGroupSort: 10,
                ssoSelection: { mode: 'auto', profile } });
            let race;
            window.__simulationApi = (method, url, body) => {
                if (url.includes('/cards')) return { cards };
                if (url.includes('/players?')) return { players: [{ id: 3, username: '选手甲', role: 'student' }, {id:4,username:'评委乙',role:'teacher'}] };
                if (url.endsWith('/scores')) return { modules: race.modules, title: race.title, manager:true, rows:[], invitees:['选手甲'] };
                if (url.endsWith('/judges')) { window.panel = body; return { success:true }; }
                if (url.endsWith('?manage=1')) return { races: race ? [race] : [] };
                if (url.endsWith('/prepare')) {
                    race.modules.find(m => url.endsWith('/' + m.id + '/prepare')).readyAt = 1;
                    if (race.modules.every(m => m.readyAt)) race.publishedAt = 1;
                    return new Promise(resolve => { window.finishModule = () => resolve({ success: true }); });
                }
                if (method === 'POST') {
                    window.published = body;
                    race = { ...body, modules: body.modules.map((m, i) => ({ ...m, id: i + 1, agent: m.competitionId === 9 ? 1 : 0,
                        platformClassName: m.competitionId === 9 ? null : 'BJ-' + (i + 1) })), players: [{ username: '选手甲' }] };
                    return { id: body.id };
                }
                return { serverNow: Date.now(), races: [] };
            };
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        const modal = page.locator('.sim');
        await modal.getByPlaceholder(/电子商务综合/).fill('春季技能模拟赛');
        // Agent tasks fold into their group, ordered as the permission list orders them:
        // only the group rows show until one is expanded, and a search opens matching groups.
        const groupHeads = modal.locator('.sim-agent-group-head');
        assert.deepEqual((await groupHeads.allInnerTexts()).map(t => t.replace(/\s+/g, '')), ['大渔智能体1', 'Other智能体1']);
        assert.equal(await modal.locator('.sim-products button', { hasText: '智能客服任务' }).count(), 0);
        await modal.getByPlaceholder('搜索产品或分类').fill('直播');
        await modal.locator('.sim-product-child', { hasText: '直播脚本撰写' }).waitFor();
        assert.deepEqual((await groupHeads.allInnerTexts()).map(t => t.replace(/\s+/g, '')), ['Other智能体1/1']);
        await modal.getByPlaceholder('搜索产品或分类').fill('');
        assert.equal(await modal.locator('.sim-product-child').count(), 0);
        await groupHeads.filter({ hasText: '大渔智能体' }).click();
        assert.equal(await groupHeads.filter({ hasText: '大渔智能体' }).getAttribute('aria-expanded'), 'true');
        // An agent task only scores 实操.
        const agentProduct = modal.locator('.sim-product-child', { hasText: '智能客服任务' });
        await agentProduct.click();
        await modal.locator('.sim-agent-count.is-picked', { hasText: '已选 1' }).waitFor();
        const agentModule = modal.locator('article', { hasText: '智能客服任务' });
        assert.equal(await agentModule.locator('option[value=theory]').count(), 0);
        await agentModule.getByText(/无需创建班级和账号/).waitFor();
        for (const name of ['网络营销', '数据分析']) await modal.getByRole('button', { name: new RegExp(name) }).click();
        await modal.getByText('下一步 · 邀请选手').click();
        await modal.getByRole('button', { name: /选手甲/ }).click();
        await modal.getByText('发布并邀请 1 人').click();
        for (const [index, name] of ['智能客服任务', '网络营销', '数据分析'].entries()) {
            const progress = modal.locator('footer .competition-wait');
            await progress.getByText(name).waitFor();
            assert.match(await progress.innerText(), new RegExp('模块 ' + (index + 1) + '/3'));
            // Preparing an agent task only checks its configuration; it creates no class or account.
            assert.equal(/班级和账号/.test(await progress.innerText()), index > 0);
            if (!index) assert.match(await progress.innerText(), /正在检查智能体配置/);
            await modal.locator('.sim-line[aria-busy=true] .competition-spinner').waitFor();
            await modal.locator('footer button[aria-busy=true] .competition-spinner').waitFor();
            await page.evaluate(() => window.finishModule());
        }
        await modal.getByText(/全部模块已就绪/).waitFor();
        const [agentPayload] = await page.evaluate(() => window.published.modules);
        assert.deepEqual([agentPayload.competitionId, agentPayload.scoreKind, agentPayload.ssoConfigId], [9, 'train', undefined]);
        assert.equal(await modal.locator('.sim-line', { hasText: '智能客服任务' }).locator('.sim-agent-tag').count(), 1);
        await modal.getByText('查看产品班级和教师账号').click();
        assert.deepEqual(await modal.locator('.sim-note').allInnerTexts().then(notes => notes.map(n => n.includes('智能客服任务'))), [false, false]);
        assert.equal(await modal.locator('.competition-spinner').count(), 0);
        assert.equal(await modal.getByText('等待开赛').count(), 1);
        await modal.getByText('成绩与排名').click();
        await modal.getByText('邀请评委').first().click();
        await modal.getByRole('button', {name:/评委乙/}).click();
        assert.equal(await modal.getByRole('button', {name:/选手甲/}).count(), 0);
        await modal.getByText('采用评委评分并发送邀请').click();
        await modal.getByText(/评委名单已保存/).waitFor();
        assert.deepEqual(await page.evaluate(() => window.panel.judges), [4]);
        await modal.getByText('返回', { exact:true }).click();
        await page.evaluate(() => { window.__confirmAnswer = false; });
        await modal.getByText('关闭比赛', { exact: true }).click();
        assert.equal(await page.evaluate(() => window.__confirmations.at(-1).title), '关闭比赛');
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url?.endsWith('/close'))), false);
        await modal.getByText('编排比赛', { exact: true }).click();
        await modal.getByPlaceholder(/电子商务综合/).fill('草稿');
        await modal.getByLabel('关闭模拟比赛').click();
        assert.equal(await page.evaluate(() => window.__confirmations.at(-1).title), '放弃比赛编排');
        assert.ok(await modal.isVisible());
    } finally { await page.close(); }
});

test('simulation: an unpublished race goes back to the editor with all its content and is saved in place', async () => {
    const page = await browser.newPage({ viewport: { width: 1250, height: 820 } });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            window.__confirmAnswer = true;
            const cards = ['视觉营销', '数据分析'].map((title, i) => ({ id: i + 1, title, category: '实训', ssoSelection: { mode: 'auto' } }));
            cards[0].ssoSelection.profile = { id: 2, name: '跨境', method: 'crossBorderCommerce' };
            cards.push({ id: 5, title: '手动产品', category: '实训', ssoSelection: { mode: 'manual', profiles: [{ id: 7, name: '甲平台', method: 'net' }, { id: 8, name: '乙平台', method: 'net' }] } });
            const start = Math.ceil(Date.now() / 3600000 + 24) * 3600000;
            const module = (competitionId, title, extra) => ({ competitionId, title, instructions: '要求' + title, notes: '注意' + title,
                startsAt: start, endsAt: start + 7200000, ssoConfigId: 8, scoreKind: 'train', fullScore: 100, points: 30, look: null, ...extra });
            window.draft = { id: 'r1', title: '省赛模拟', players: [{ id: 3, username: '选手甲', role: 'student' }], disabledPlayers: ['停用乙'],
                modules: [module(1, '视觉', { look: { icon: '05' }, scoreKind: 'theory' }), module(5, '手动'), module(99, '已删产品')] };
            const race = { id: 'r1', title: '省赛模拟', publishedAt: null, closedAt: null, players: [{ username: '选手甲' }],
                modules: window.draft.modules.map((m, i) => ({ ...m, id: 'm' + i })) };
            const open = { ...race, id: 'r2', title: '已发布', publishedAt: 1 };
            window.__simulationApi = (method, url, body) => {
                if (url.includes('/cards')) return { cards };
                if (url.endsWith('/draft')) return window.draft;
                if (method === 'PUT') { window.saved = { url, body }; Object.assign(race, { title: body.title, modules: body.modules.map((m, i) => ({ ...m, id: 'n' + i })) }); return { id: 'r1' }; }
                if (url.endsWith('/prepare')) throw new Error('产品配置已变更');
                if (url.includes('/players?')) return { players: [] };
                return { serverNow: Date.now(), races: [race, open] };
            };
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        const modal = page.locator('.sim');
        const records = modal.getByRole('button', { name: /比赛记录/ });
        await records.click();
        const record = modal.locator('.sim-record', { hasText: '省赛模拟' });
        await record.waitFor();
        assert.equal(await modal.getByRole('button', { name: '编辑', exact: true }).count(), 1, 'a published race has no edit button');
        await record.getByRole('button', { name: '编辑', exact: true }).click();
        await modal.getByText(/未载入：已删产品。以下账号已停用或不在可邀请范围，未载入：停用乙/).waitFor();
        const name = modal.getByPlaceholder(/电子商务综合/);
        assert.equal(await name.inputValue(), '省赛模拟');
        const items = modal.locator('.sim-module');
        assert.equal(await items.count(), 2);
        assert.equal(await items.nth(0).getByLabel('竞赛要求', { exact: true }).inputValue(), '要求视觉');
        assert.equal(await items.nth(1).getByLabel('免密配置').inputValue(), '8');
        // Leaving the changes keeps the saved race; editing starts from it again.
        await name.fill('不要保存');
        await modal.getByRole('button', { name: '放弃修改' }).click();
        await record.getByRole('button', { name: '编辑', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.sim-title-field input')?.value === '省赛模拟');
        await items.nth(0).getByLabel('模块名称').fill('视觉新版');
        // Looking at the records and coming back loses nothing.
        await records.click();
        assert.deepEqual(await record.locator('.sim-record-head button').allInnerTexts(), ['继续编辑'], 'the saved version cannot go out meanwhile');
        await record.getByRole('button', { name: '继续编辑' }).click();
        assert.equal(await items.nth(0).getByLabel('模块名称').inputValue(), '视觉新版');
        await modal.getByText('下一步 · 邀请选手').click();
        await modal.getByText('保存并邀请 1 人').click();
        await modal.getByText(/视觉新版 准备失败/).waitFor();
        const saved = await page.evaluate(() => window.saved);
        assert.match(saved.url, /\/simulations\/r1$/);
        assert.deepEqual(saved.body.players, [3]);
        assert.equal(saved.body.modules[0].scoreKind, 'train');
        assert.deepEqual(saved.body.modules.map(m => [m.competitionId, m.title, m.notes, m.points, m.ssoConfigId, m.look]),
            [[1, '视觉新版', '注意视觉', 30, undefined, { icon: '05' }], [5, '手动', '注意手动', 30, 8, undefined]]);
        assert.deepEqual(saved.body.modules.map(m => [m.startsAt, m.endsAt]), await page.evaluate(() => window.draft.modules.slice(0, 2).map(m => [m.startsAt, m.endsAt])));
        // The failed race can be edited again.
        await record.getByRole('button', { name: '编辑', exact: true }).waitFor();
        assert.equal(await modal.locator('.sim-editing').count(), 0);
    } finally { await page.close(); }
});

test('simulation: invited student enters the arena directly, reads instructions and is told the second module has not started', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            const now = Date.now();
            const race = { id: 'spring', title: '电子商务技能模拟赛', modules: ['网络营销', '数据分析'].map((title, i) => ({
                id: i + 1, title, product: title + '实训平台', competitionId: i + 11, instructions: '完成商品推广任务',
                startsAt: now - 60000 + i * 3600000, endsAt: now + (i + 1) * 3600000
            })) };
            window.__simulationApi = () => ({ races: [structuredClone(race)], serverNow: Date.now() });
        });
        await page.goto(origin + '/?mode=app&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        const dock = page.locator('.sim-dock');
        const tab = dock.getByRole('button', { name: /打开模拟比赛通知/ });
        assert.equal(await page.locator('.sim-banner').count(), 0);
        await dock.getByLabel('收起比赛通知').click();
        await tab.click();
        await dock.getByText('进入赛场').click();
        // The arena opens as its own page in the same tab, without the workbench.
        await page.waitForURL(origin + '/race/spring');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        const modal = page.getByRole('main', { name: '电子商务技能模拟赛' });
        const enterModule = modal.getByRole('button', { name: '进入模块' });
        await enterModule.first().waitFor();
        assert.equal(await page.locator('.dashboard-navbar, .sim-dock').count(), 0);
        assert.equal(await enterModule.count(), 2);
        assert.equal(await modal.getByText(/^开始时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/).count(), 2);
        assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
        await enterModule.nth(1).click();
        await modal.getByText('距开始：').waitFor();
        await modal.getByRole('button', { name: '开 始', exact: true }).click();
        await modal.getByRole('alert').getByText('比赛时间未到').waitFor();
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url === '/sso/execute/stream')), false);
        await modal.getByText('返回模块列表').click();
        await page.setViewportSize({ width: 1280, height: 820 });
        const boxes = await modal.locator('.sim-race-card').evaluateAll(cards => cards.map(c => c.getBoundingClientRect().toJSON()));
        assert.deepEqual(boxes.map(b => [b.width, b.height]), [[300, 400], [300, 400]]);
        assert.equal(boxes[1].left - boxes[0].right, 40);
        await enterModule.first().click();
        await modal.getByText('完成商品推广任务').waitFor();
        await modal.getByRole('heading', { name: '模块一 网络营销' }).waitFor();
        const rules = modal.getByRole('list', { name: '比赛守则' });
        assert.equal(await rules.getByRole('listitem').count(), 5);
        await rules.getByText(/请一定在裁判宣布开始后再进行操作/).waitFor();
        await page.setViewportSize({ width: 390, height: 820 });
        await modal.getByRole('button', { name: '注意事项' }).click();
        assert.equal(await page.evaluate(() => document.activeElement.textContent), '注意事项');
        for (const part of ['', '.sim-race-header', '.sim-race-panel']) {
            const target = part ? modal.locator(part) : modal;
            assert.ok(await target.evaluate(el => el.scrollWidth <= el.clientWidth), part || 'arena');
        }
        await modal.getByRole('button', { name: '竞赛要求' }).click();
        await page.setViewportSize({ width: 1280, height: 820 });
        const popup = page.context().waitForEvent('page', { timeout: 5000 });
        await modal.getByRole('button', { name: '开 始', exact: true }).click();
        await (await popup).close();
        assert.deepEqual(await page.evaluate(() => window.__calls.find(call => call.url === '/sso/execute/stream')?.body),
            { competitionId: 11, competitionEventId: 'sim:1' });
        await modal.getByText('返回模块列表').click();
        await enterModule.first().waitFor();
    } finally { await page.close(); }
});

test('simulation: the organiser styles module cards with a live preview, and the race homepage shows them', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            const cards = ['网络营销', '数据分析'].map((title, i) => ({ id: i + 1, title, category: '实训', ssoSelection: { mode: 'auto' } }));
            window.__simulationApi = (method, url, body) => {
                if (url.includes('/cards')) return { cards };
                if (url.includes('/players?')) return { players: [{ id: 3, username: '选手甲', role: 'student' }] };
                if (method === 'POST') { sessionStorage.setItem('race', JSON.stringify(body)); throw new Error('stop'); }
                const saved = JSON.parse(sessionStorage.getItem('race') || 'null');
                if (!saved || !url.includes('arena=')) return { races: [], serverNow: Date.now() };
                return { serverNow: Date.now(), races: [{ ...saved, id: 'look', acceptedAt: 1,
                    modules: saved.modules.map((m, i) => ({ ...m, id: 'm' + i, product: cards[i].title })) }] };
            };
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        const modal = page.getByRole('dialog', { name: '模拟比赛管理' });
        await modal.getByPlaceholder(/电子商务综合/).fill('外观赛');
        for (const name of ['网络营销', '数据分析']) await modal.getByRole('button', { name: new RegExp('添加 ' + name) }).click();
        const looks = modal.locator('.sim-look');
        const [first, second] = [looks.nth(0), looks.nth(1)];
        await first.locator('summary').click();
        const source = card => card.locator('.sim-race-card-img img').getAttribute('src');
        // Untouched, the preview is the original look for its position.
        assert.equal(await source(first), '/simulation/icons/icon-03.png');
        assert.equal(await first.getByRole('button', { name: '天蓝' }).getAttribute('aria-pressed'), 'true');
        await first.getByRole('button', { name: '图标 12' }).click();
        await first.getByRole('button', { name: '珊瑚红' }).click();
        await first.getByRole('button', { name: '圆标' }).click();
        assert.equal(await source(first), '/simulation/icons-white/icon-12.png');
        assert.equal(await first.locator('.sim-race-card.is-badge').count(), 1);
        await first.getByRole('button', { name: '样式用于全部模块' }).click();
        await second.locator('summary').click();
        assert.equal(await second.locator('.sim-race-card.is-badge').count(), 1);
        // The other suite brings its own icons and styles; the first suite's icon does not follow.
        assert.equal(await second.getByLabel('卡片图标').getByRole('button', { name: /^图标/ }).count(), 18);
        await second.getByRole('button', { name: '图标 12' }).click();
        await second.getByRole('button', { name: 'MCGo', exact: true }).click();
        assert.equal(await second.getByLabel('卡片图标').getByRole('button', { name: /^图标/ }).count(), 0);
        assert.equal(await second.getByLabel('卡片样式').getByRole('button').count(), 9);
        await second.getByRole('button', { name: '国潮' }).click();
        await second.getByRole('button', { name: '加速' }).click();
        await second.locator('.sim-race-card.is-mcgo.contest-card-style--guochao .gc-seal').waitFor({ state: 'attached' });
        await second.locator('.contest-card-logo svg').waitFor();
        await second.getByLabel('选择图标文件').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
        await second.getByRole('alert').getByText(/仅支持/).waitFor();
        await second.getByLabel('选择图标文件').setInputFiles({ name: 'a.svg', mimeType: 'image/svg+xml',
            buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="9" fill="red"/></svg>') });
        await second.locator('.contest-card-logo img[src^="data:image/"]').waitFor();
        assert.equal(await second.getByRole('alert').count(), 0);
        await second.getByLabel('自定义颜色').fill('#123456');
        await modal.getByRole('button', { name: '预览竞赛首页' }).click();
        await page.locator('.sim-race-stage').getByText('外观赛').waitFor();
        assert.deepEqual(await page.locator('.sim-race-stage .sim-race-card').evaluateAll(all => all.map(c => c.className.split(' ')[1])), ['is-badge', 'is-mcgo']);
        assert.equal(await page.locator('.sim-race-stage button').count(), 0);
        // Escape closes only the preview; the editor keeps its open panels and focus.
        await page.keyboard.press('Escape');
        await page.locator('.sim-race-stage').waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => document.activeElement.textContent), '预览竞赛首页');
        assert.equal(await modal.locator('.sim-look[open]').count(), 2);
        await modal.getByText('下一步 · 邀请选手').click();
        await modal.getByRole('button', { name: /选手甲/ }).click();
        await modal.getByText('发布并邀请 1 人').click();
        await modal.getByRole('alert').getByText('stop').waitFor();
        const sent = await page.evaluate(() => JSON.parse(sessionStorage.getItem('race')).modules.map(m => m.look));
        assert.deepEqual(sent[0], { icon: '12', tone: '#ef716a', style: 'badge' });
        assert.match(sent[1].icon, /^data:image\/(webp|png);base64,/);
        assert.deepEqual([sent[1].tone, sent[1].style], ['#123456', 'guochao']);
        await page.goto(origin + '/race/look');
        const cards = page.locator('main .sim-race-card');
        await cards.nth(1).waitFor();
        assert.equal(await source(cards.nth(0)), '/simulation/icons-white/icon-12.png');
        assert.equal(await cards.nth(1).locator('.contest-card-logo img').getAttribute('src'), sent[1].icon);
        await cards.nth(1).getByRole('button', { name: '进入模块' }).click();
        await page.getByRole('button', { name: '返回模块列表' }).click();
        assert.equal(await cards.nth(1).evaluate(el => el.style.getPropertyValue('--look-start')), '#123456');
    } finally { await page.close(); }
});

test('simulation: each module takes an original brief, which stays editable and shows in the arena', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            window.__confirmAnswer = true;
            const cards = ['网店运营', '数字营销推广'].map((title, i) => ({ id: i+1, title, category: '电商', ssoSelection: { mode: 'auto' } }));
            window.__simulationApi = (_method, url) => url.includes('/cards') ? { cards } : { serverNow: Date.now(), races: [] };
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        const modal = page.locator('.sim');
        for (const title of ['网店运营', '数字营销推广']) await modal.locator('.sim-products').getByText(title).click();
        const [first, second] = await modal.locator('article').all();
        const race = first.getByLabel('原版赛项');
        const template = first.getByLabel('原版模块');
        const scope = first.getByLabel('要求范围');
        const asks = first.getByLabel('竞赛要求', { exact: true });
        const notes = first.getByLabel('注意事项', { exact: true });
        assert.equal(await template.isDisabled(), true);
        assert.equal(await scope.isDisabled(), true);
        assert.match(await notes.inputValue(), /裁判宣布开始/);
        const seen = new Set();
        const counts = [];
        let parts = 0;
        for (let r = 0; r < 4; r++) {
            const before = await asks.inputValue();
            await race.selectOption(String(r));
            assert.equal(await asks.inputValue(), before, 'the race alone changes no text');
            assert.equal(await template.inputValue(), '');
            const names = (await template.locator('option').allTextContents()).slice(1);
            counts.push(names.length);
            for (const [m, name] of names.entries()) {
                assert.match(name, / · [\d+]+ 分钟$/);
                await template.selectOption(String(m));
                const whole = await asks.inputValue();
                assert.ok(whole.length > 100, name);
                const tasks = await scope.locator('option').allTextContents();
                assert.ok(tasks.length > 2, name);
                for (const [i, task] of tasks.entries()) {
                    await scope.selectOption(String(i));
                    const text = await asks.inputValue();
                    if (i) {
                        assert.ok(whole.includes(text) && text.startsWith('**' + task + '**\n'), task);
                        assert.equal(tasks.filter(other => text.includes('**' + other + '**')).length, 1, task);
                        assert.doesNotMatch(text, /竞赛时间|竞赛平台提供了/, task);
                    }
                    for (const value of [text, await notes.inputValue()]) {
                        assert.ok(value.length > 20 && value.length <= 3000, name);
                        assert.doesNotMatch(value, /[<>]|&\w+;/, name);
                        assert.equal(value.split('**').length % 2, 1, name);
                    }
                    seen.add(text + await notes.inputValue());
                    parts += 1;
                }
            }
        }
        assert.deepEqual(counts, [3, 3, 4, 3]);
        assert.equal(seen.size, parts);
        assert.equal(await page.evaluate(() => (window.__confirmations || []).length), 0);
        await race.selectOption({ label: 'GZ046 市场营销' });
        await template.selectOption({ label: '方案策划 · 90+10 分钟' });
        await first.getByText('竞赛要求中写的是 100 分钟，本模块设定为 60 分钟，请核对。').waitFor();
        await race.selectOption({ label: 'ZZ020 电子商务运营' });
        await template.selectOption({ label: '网店开设装修 · 120 分钟' });
        await first.getByText('竞赛要求中写的是 120 分钟，本模块设定为 60 分钟，请核对。').waitFor();
        assert.equal(await second.getByLabel('竞赛要求', { exact: true }).inputValue(), '');
        // Typed text is replaced only after a confirmation.
        await notes.fill('请先检查设备');
        assert.equal(await race.inputValue(), 'own');
        await race.selectOption({ label: 'GZ047 电子商务' });
        await page.evaluate(() => { window.__confirmAnswer = false; });
        await template.selectOption({ label: '视觉营销 · 150 分钟' });
        await page.waitForFunction(() => window.__confirmations?.at(-1)?.title === '替换已填写的内容');
        assert.equal(await notes.inputValue(), '请先检查设备');
        assert.equal(await template.inputValue(), '');
        await page.evaluate(() => { window.__confirmAnswer = true; });
        await template.selectOption({ label: '视觉营销 · 150 分钟' });
        await scope.locator('option', { hasText: '任务3' }).waitFor({ state: 'attached' });
        const requirement = await asks.inputValue();
        const rule = await notes.inputValue();

        const player = await browser.newPage({ viewport: { width: 1280, height: 860 } });
        player.setDefaultTimeout(5000);
        try {
            await player.addInitScript(([instructions, notes]) => {
                const now = Date.now();
                window.__simulationApi = () => ({ serverNow: now, races: [{ id: 'spring', title: '模拟赛', acceptedAt: now, modules: [
                    { id: 1, title: '视觉营销', competitionId: 1, instructions, notes, startsAt: now - 1000, endsAt: now + 3600000 }] }] });
            }, [requirement, rule]);
            await player.goto(origin + '/race/spring?mode=app&simulationTest=1');
            await player.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
            await player.getByRole('button', { name: '进入模块' }).click();
            await player.locator('.sim-race-ql strong').getByText('任务1：网店首页视觉营销设计').waitFor();
            const list = player.getByRole('list', { name: '比赛守则' });
            assert.equal(await list.getByRole('listitem').count(), 6);
            await list.getByText(/^1\.每个任务操作完成且确认无误后/).waitFor();
            assert.equal(await player.locator('.sim-race-ql').getByText('**').count(), 0);
        } finally { await player.close(); }
    } finally { await page.close(); }
});

test('simulation: a player may enter the arena early and waits there for the start', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            const start = Date.now() + 600000;
            window.__simulationApi = () => ({ serverNow: Date.now(), races: [{ id: 'early', title: '提前入场赛', modules: [
                { id: 'a', title: '运营', product: '运营', competitionId: 1, startsAt: start, endsAt: start + 600000 }] }] });
        });
        await page.goto(origin + '/?mode=app&simulationTest=1');
        const dock = page.locator('.sim-dock');
        await dock.getByText(/可提前进入赛场等候/).waitFor();
        await dock.getByText('进入赛场', { exact: true }).click();
        await page.waitForURL(origin + '/race/early');
        await page.getByText(/^比赛尚未开始，请在此等候。距开始 00:(10:00|09:\d\d)$/).waitFor();
    } finally { await page.close(); }
});

test('simulation: the organiser hides results from students, whose arena then has no results entry', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            const now = Date.now();
            const race = { id: 'final', title: '决赛', publishedAt: 1, acceptedAt: 1, scoresHidden: sessionStorage.getItem('fixture-hidden') === '1', players: [],
                modules: [{ id: 'a', title: '运营', product: '运营', competitionId: 1, readyAt: 1, startsAt: now - 1000, endsAt: now + 600000 }] };
            window.__simulationApi = (_method, url, body) => {
                if (url.endsWith('/score-visibility')) {
                    race.scoresHidden = body.hidden;
                    sessionStorage.setItem('fixture-hidden', body.hidden ? '1' : '0');
                }
                if (url.includes('/cards')) return { cards: [] };
                return { races: [structuredClone(race)], serverNow: Date.now() };
            };
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        const manager = page.getByRole('dialog', { name: '模拟比赛管理' });
        await manager.getByRole('button', { name: '比赛记录' }).click();
        await manager.getByRole('button', { name: '对学生隐藏成绩' }).click();
        await manager.getByRole('button', { name: '对学生显示成绩' }).waitFor();
        await manager.getByText('成绩未公开').waitFor();
        await page.goto(origin + '/race/final');
        await page.locator('.sim-race-user-trigger').click();
        await page.getByLabel('关闭模拟比赛').waitFor();
        assert.equal(await page.getByRole('button', { name: '成绩与排名' }).count(), 0);
    } finally { await page.close(); }
});

test('simulation: one notification panel restores both player and judge invitations after reload', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5500);
    try {
        await page.addInitScript(() => {
            const now = Date.now();
            const modules = [{ id: 'a', title: '运营', startsAt: now - 1000, endsAt: now + 60000 }];
            window.__simulationApi = () => ({ serverNow: Date.now(),
                races: ['春季赛', '秋季赛'].map((title, id) => ({ title, id: 'race' + id, modules })),
                judging: [{ id: 'judge', title: '评审', race: '邀请赛', entered: 2, opensAt: now - 1000 }]
            });
        });
        await page.goto(origin + '/?mode=app&simulationTest=1');
        const dock = page.locator('.sim-dock');
        await dock.getByText('春季赛').waitFor();
        assert.equal(await dock.locator('aside').count(), 1);
        await dock.getByLabel('收起比赛通知').click();
        await page.reload();
        await dock.getByRole('button', { name: /打开模拟比赛通知，共 3 项/ }).click();
        await dock.getByText('立即评分').waitFor();
        assert.equal(await dock.getByText('进入赛场', { exact: true }).count(), 2);
    } finally { await page.close(); }
});

test('simulation: ignored reminder stays folded until a module opens on server time', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.clock.install();
        await page.addInitScript(() => {
            const start = Date.now() + 3600000 + 30000;
            window.__simulationApi = () => ({ serverNow: Date.now() + 3600000, races: [
                { id: 'timer', title: '限时赛', acceptedAt: 1, modules: [
                    { id: 'm1', title: '运营', startsAt: start, endsAt: start + 60000, competitionId: 11 }
                ] }
            ] });
        });
        await page.goto(origin + '/?mode=app&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        const dock = page.locator('.sim-dock');
        await dock.getByText(/可提前进入赛场等候/).waitFor();
        await page.clock.runFor(14000);
        await dock.getByRole('button', { name: /打开模拟比赛通知/ }).waitFor();
        await page.clock.fastForward(18000);
        await dock.getByText('进入赛场').click();
        await page.locator('.sim-race').getByRole('button', { name: '进入模块' }).waitFor();
        await page.locator('.sim-race-user-trigger').click();
        await page.getByLabel('关闭模拟比赛').click();
        // Back to the homepage it came from: the same history entry, not a new one.
        await page.waitForURL(origin + '/?mode=app&simulationTest=1');
        await dock.getByRole('button', { name: /打开模拟比赛通知/ }).waitFor();
    } finally { await page.close(); }
});

test('simulation: product return restores the accepted race and opens the module on server time', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    try {
        await page.addInitScript(() => {
            let start;
            window.__simulationApi = () => {
                const serverNow = Date.now() + 3600000;
                start ??= serverNow + 2200;
                return { serverNow, races: [{ id: 'final', title: '跨产品联赛', acceptedAt: 1, modules: [
                    { id: 'first', title: '实操模块', product: '财务数据分析', competitionId: 2, enteredAt: 1,
                        startsAt: start, endsAt: start + 60000, instructions: serverNow >= start ? '本场赛题说明' : '', notes: '文档上传时如有问题，请及时举牌' },
                    { id: 'second', title: '理论模块', product: '理论平台', competitionId: 3,
                        startsAt: start + 60000, endsAt: start + 120000 }
                ] }] };
            };
        });
        // A product opened before the arena had its own page returns to /?simulation=<id>.
        await page.goto(origin + '/?mode=app&simulationTest=1&simulation=final');
        await page.waitForURL(origin + '/race/final');
        const modal = page.getByRole('main', { name: '跨产品联赛' });
        await modal.getByRole('button', { name: '进入模块' }).first().click();
        await page.waitForURL(origin + '/race/final?module=first');
        // A refresh keeps the open module.
        await page.reload();
        await modal.getByRole('heading', { name: '模块一 实操模块' }).waitFor();
        await modal.getByText('本场赛题说明').waitFor();
        await modal.getByText(/倒计时：/).waitFor();
        await modal.getByText(/文档上传时如有问题/).waitFor();
        await modal.getByRole('button', { name: '继 续', exact: true }).waitFor();
        await modal.locator('.sim-race-user-trigger').click();
        await modal.getByRole('button', { name: '成绩与排名' }).waitFor();
        await modal.getByRole('button', { name: '成绩与排名' }).click();
        const board = page.getByRole('dialog', { name: '成绩与排名' });
        await board.waitFor();
        assert.equal(await modal.evaluate(el => el.inert), true, 'the arena waits under the scores');
        await board.getByLabel('关闭模拟比赛').click();
        await board.waitFor({ state: 'detached' });
        await modal.getByRole('button', { name: '继 续', exact: true }).waitFor();
        await modal.locator('.sim-race-user-trigger').click();
        await modal.getByLabel('关闭模拟比赛').click();
        // Opened directly (a product return): leaving goes to a fresh homepage.
        await page.waitForURL(origin + '/');
    } finally { await page.close(); }
});

test('simulation arena page: a direct load shows only the spinner until the session and race load', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            const now = Date.now();
            const race = { id: 'spring', title: '电子商务技能模拟赛', acceptedAt: 1, modules: ['网络营销', '数据分析'].map((title, i) => ({
                id: i + 1, title, product: title + '实训平台', competitionId: i + 11, startsAt: now - 60000, endsAt: now + 3600000
            })) };
            let release;
            const ready = new Promise(resolve => { release = resolve; });
            window.__releaseRaces = release;
            window.__simulationApi = async () => {
                await ready;
                return { races: [race], serverNow: Date.now() };
            };
        });
        await page.goto(origin + '/race/spring?mode=app&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        const spinner = page.locator('.sim-race-loading[role=status]');
        await spinner.waitFor();
        assert.equal(await spinner.textContent(), '', 'the original spinner has no text');
        assert.equal(await page.locator('.sim-race').count(), 0);
        await page.evaluate(() => window.__releaseRaces());
        const arena = page.getByRole('main', { name: '电子商务技能模拟赛' });
        await arena.getByRole('button', { name: '进入模块' }).first().waitFor();
        assert.equal(await spinner.count(), 0);
        // No workbench: no navbar, no dashboard data, no dark mode.
        assert.equal(await page.locator('.dashboard-navbar, .sim-dock, .dark').count(), 0);
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url.startsWith('/competitions'))), false);
        assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), 'one scroll area, the arena');
        assert.equal(await page.title(), '电子商务技能模拟赛');
        await page.keyboard.press('Escape');
        await page.waitForURL(origin + '/');
    } finally { await page.close(); }
});

test('simulation arena page: a closed or uninvited race and a failed load each say so with a way home', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            window.__simulationApi = () => {
                if (!sessionStorage.getItem('fixture-failed')) {
                    sessionStorage.setItem('fixture-failed', '1');
                    throw new Error('网络连接中断');
                }
                return { races: [], serverNow: Date.now() };
            };
        });
        await page.goto(origin + '/race/gone?mode=app&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        const failed = page.getByRole('main', { name: '暂时无法进入比赛' });
        await failed.getByText('网络连接中断').waitFor();
        await failed.getByRole('button', { name: '重 试' }).click();
        const missing = page.getByRole('main', { name: '这场比赛已结束或当前账号未受邀' });
        await missing.waitFor();
        assert.equal(await missing.getByRole('button', { name: '重 试' }).count(), 0);
        await missing.getByRole('button', { name: '返回首页' }).click();
        await page.waitForURL(origin + '/');
    } finally { await page.close(); }
});

test('simulation arena page: without a session it signs in first, then returns to the arena', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    try {
        await page.addInitScript(() => {
            const now = Date.now();
            window.__simulationApi = () => ({ serverNow: Date.now(), races: [{ id: 'spring', title: '电子商务技能模拟赛', acceptedAt: 1,
                modules: [{ id: 1, title: '网络营销', competitionId: 11, startsAt: now - 60000, endsAt: now + 3600000 }] }] });
        });
        // Opened from another page in this tab: that page, not the homepage, is the entry before the arena.
        await page.goto(origin + '/race-fixture-elsewhere.txt');
        await page.goto(origin + '/race/spring?module=1');
        await page.waitForURL(origin + '/');
        assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('mcgo.loginReturn')).path), '/race/spring?module=1');
        await page.locator('input[type=password]').first().waitFor();
        await page.locator('input:not([type=password]):not([type=hidden]):not([type=checkbox])').first().fill('fixture-user');
        await page.locator('input[type=password]').first().fill('fixture-password');
        await page.locator('input[type=password]').first().press('Enter');
        await page.waitForURL(origin + '/race/spring?module=1');
        await page.getByRole('main', { name: '电子商务技能模拟赛' }).getByRole('heading', { name: '模块一 网络营销' }).waitFor();
        assert.equal(await page.evaluate(() => sessionStorage.getItem('mcgo.loginReturn')), null);
        assert.equal(await page.evaluate(() => window.__calls.some(call => call.url.startsWith('/competitions'))), false,
            'the workbench never loaded on the way');
        // The sign-in detour left a homepage referrer, but leaving still opens the homepage, not the earlier page.
        assert.equal(await page.evaluate(() => new URL(document.referrer).pathname), '/');
        const arena = page.getByRole('main', { name: '电子商务技能模拟赛' });
        await arena.locator('.sim-race-user-trigger').click();
        await arena.getByLabel('关闭模拟比赛').click();
        await page.waitForURL(origin + '/');
    } finally { await page.close(); }
});

test('simulation: a cancelled navigation to the arena gives the homepage back', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    try {
        await page.addInitScript(() => {
            const now = Date.now();
            window.__simulationApi = () => ({ serverNow: Date.now(), races: [{ id: 'spring', title: '电子商务技能模拟赛', acceptedAt: 1,
                modules: [{ id: 1, title: '网络营销', competitionId: 11, startsAt: now - 60000, endsAt: now + 3600000 }] }] });
        });
        await page.goto(origin + '/?mode=app&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        const dock = page.locator('.sim-dock');
        await dock.getByText('进入赛场').waitFor();
        // Unsaved work elsewhere on the page: the student chooses to stay.
        await page.evaluate(() => window.addEventListener('beforeunload', event => { event.preventDefault(); event.returnValue = ''; }));
        page.once('dialog', dialog => { void dialog.dismiss(); });
        await dock.getByText('进入赛场').click();
        // The spinner shows while the browser asks, then gives the homepage back.
        await page.locator('.sim-race-leave').waitFor({ state: 'attached' });
        await page.locator('.sim-race-leave').waitFor({ state: 'detached' });
        assert.equal(page.url(), origin + '/?mode=app&simulationTest=1');
        await dock.getByRole('button', { name: /打开模拟比赛通知/ }).click();
        await dock.getByText('进入赛场').waitFor();
        assert.equal(await page.evaluate(() => sessionStorage.getItem('mcgo.raceFromHome')), null, 'no hand-off left behind');
    } finally { await page.close(); }
});

test('simulation scores: participant reviews a finished race without management controls', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    try {
        await page.addInitScript(() => {
            const title = '电子商务综合模拟赛';
            const mark = (raw, points) => ({ status: 'scored', raw, points });
            window.__simulationApi = (_method, url) => url.endsWith('/scores') ? {
                title, manager: false, modules: [
                    { id: 'a', title: '网店运营推广', kind: 'train', fullScore: 100, points: 60 },
                    { id: 'b', title: '电子商务理论', kind: 'theory', fullScore: 100, points: 40 }
                ], rows: [
                    { rank: 1, name: '选手 02', cells: [mark(95,57),mark(85,34)], total: 91 },
                    { rank: 2, self: true, name: '小林', cells: [mark(90,54),mark(80,32)], total: 86 },
                    { rank: null, name: '选手 03', cells: [mark(96,57.6),{status:'pending'}], total: 57.6, provisional: true },
                    { rank: null, name: '选手 04', cells: [{status:'absent'},{status:'absent'}], total: null, provisional: true }
                ]
            } : { races: [], serverNow: Date.now(), history: [{ id: 'final', title, endTime: Date.now() }] };
        });
        await page.goto(origin + '/?mode=app&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.locator('.sim-history summary').click();
        await page.locator('.sim-history button').click();
        const board = page.locator('.sim-board');
        await board.getByText('原始分 90').waitFor();
        await board.locator('.sim-self').getByText('86').waitFor();
        const totals = board.locator('tbody tr td:last-child strong');
        assert.deepEqual(await totals.allTextContents(), ['91', '86', '57.6', '—']);
        assert.equal(await board.getByText('暂计', { exact: true }).count(), 1, 'only the incomplete total is marked');
        await board.getByRole('button', { name: '按总分升序排列' }).click();
        assert.deepEqual(await totals.allTextContents(), ['86', '91', '57.6', '—']);
        assert.equal(await board.locator('.sim-self td:first-child').textContent(), '2');
        await board.getByRole('button', { name: '按总分降序排列' }).click();
        assert.deepEqual(await totals.allTextContents(), ['91', '86', '57.6', '—']);
        // Any module sorts the same way; players without a mark there stay last.
        const names = board.locator('tbody .sim-col-name span');
        await board.getByRole('button', { name: '按网店运营推广降序排列' }).click();
        assert.deepEqual(await names.allTextContents(), ['选手 03', '选手 02', '小林', '选手 04']);
        assert.equal(await board.locator('thead th').nth(2).getAttribute('aria-sort'), 'descending');
        assert.equal(await board.locator('thead th[aria-sort]').count(), 1);
        await board.getByRole('button', { name: '按网店运营推广升序排列' }).click();
        assert.deepEqual(await names.allTextContents(), ['小林', '选手 02', '选手 03', '选手 04']);
        await board.getByRole('button', { name: '按电子商务理论降序排列' }).click();
        assert.deepEqual((await names.allTextContents()).slice(0, 2), ['选手 02', '小林']);
        await board.getByRole('button', { name: '按总分降序排列' }).click();
        await board.getByText('待评分', { exact: true }).waitFor();
        assert.equal(await board.getByText(/同步产品成绩|导出成绩/).count(), 0);
        await board.getByText('返回', { exact: true }).click();
        await board.waitFor({ state: 'hidden' });
    } finally { await page.close(); }
});

test('simulation scores: a large board searches, filters, pages and pins the viewer row', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(6500);
    try {
        await page.addInitScript(() => {
            const title = '百人模拟赛';
            const modules = [{ id: 'a', title: '网店运营', kind: 'train', fullScore: 100, points: 50 },
                { id: 'b', title: '数据分析', kind: 'theory', fullScore: 100, points: 50 }];
            // 120 players: the first 70 are complete and ranked, the viewer (#100) still waits for a score.
            const rows = Array.from({ length: 120 }, (_, i) => i < 70
                ? { rank: i + 1, name: '选手 ' + String(i + 1).padStart(3, '0'), total: 100 - i / 2,
                    cells: [{ status: 'scored', raw: 90, points: 45 }, { status: 'scored', raw: 80, points: 40 }] }
                : { rank: null, name: i === 99 ? '小林' : '选手 ' + String(i + 1).padStart(3, '0'), self: i === 99, total: null,
                    cells: [{ status: 'scored', raw: 70, points: 35 }, { status: 'pending' }] });
            window.__simulationApi = (_method, url) => url.endsWith('/scores') ? { title, manager: false, modules, rows, provisional: true }
                : { races: [], serverNow: Date.now(), history: [{ id: 'big', title, endTime: Date.now() }] };
        });
        await page.goto(origin + '/?mode=app&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.locator('.sim-history summary').click();
        await page.locator('.sim-history button').click();
        const board = page.locator('.sim-board');
        const body = board.locator('tbody tr');
        await body.first().waitFor();
        assert.equal(await body.count(), 50);
        await board.getByText('第 1–50 位，共 120 人').waitFor();
        assert.match(await board.locator('.sim-mine').innerText(), /待汇总[\s\S]*取得成绩后排名/);
        await board.getByText('暂计排名', { exact: true }).waitFor();
        // The viewer is on page 2, so the row is pinned under the header of page 1.
        const pinned = board.locator('thead .sim-self');
        assert.equal(await pinned.locator('.sim-col-name').innerText(), '小林我');
        // The pinned row's frozen rank cell stays above its own module cells when scrolled sideways.
        assert.ok(await pinned.locator('.sim-col-rank').evaluate(td => Number(getComputedStyle(td).zIndex)
            > Number(getComputedStyle(td.parentElement.children[2]).zIndex)));
        // Reading to the end of page 1 and turning the page starts page 2 at its first row.
        const scroller = board.locator('.sim-scores');
        await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
        await board.getByRole('button', { name: '第 2 页' }).click();
        assert.equal(await board.getByRole('button', { name: '第 2 页' }).getAttribute('aria-current'), 'page');
        assert.equal(await scroller.evaluate(el => el.scrollTop), 0);
        assert.equal(await pinned.count(), 0);
        assert.equal(await board.locator('tbody .sim-self').count(), 1);
        await board.getByRole('button', { name: '下一页' }).click();
        assert.equal(await body.count(), 20);
        await board.getByRole('button', { name: /^已入榜/ }).click();
        assert.equal(await body.count(), 50);
        assert.equal(await board.getByRole('button', { name: '第 1 页' }).getAttribute('aria-current'), 'page');
        assert.equal(await pinned.count(), 1);
        await board.getByRole('button', { name: /^待汇总/ }).click();
        assert.equal(await body.count(), 50);
        await board.getByRole('button', { name: /^全部/ }).click();
        await board.getByLabel('搜索选手').fill('选手 06');
        assert.deepEqual(await body.locator('.sim-col-name').allInnerTexts(), Array.from({ length: 10 }, (_, i) => '选手 06' + i));
        await board.getByText('共 10 人', { exact: true }).waitFor();
        assert.equal(await board.getByRole('button', { name: '下一页' }).count(), 0);
        await board.getByLabel('搜索选手').fill('不存在');
        await board.getByText('没有符合条件的选手').waitFor();
        assert.equal(await pinned.count(), 1);
        // The scoring rule is a collapsed disclosure.
        const rules = board.locator('.sim-rules');
        assert.equal(await rules.evaluate(node => node.open), false);
        await rules.locator('summary').click();
        await rules.getByText(/同分并列/).waitFor();
        const [first, second] = await rules.locator('p').evaluateAll(list => list.map(p => p.getBoundingClientRect()).map(r => [r.top, r.bottom]));
        assert.ok(first[1] <= second[0], 'the two rules do not cover each other');
    } finally { await page.close(); }
});

test('simulation scores: the organiser exports every row and syncs a module from the compact strip', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(6500);
    try {
        await page.addInitScript(() => {
            const now = Date.now();
            const modules = [{ id: 'a', title: '网店运营', kind: 'train', fullScore: 100, points: 60, startsAt: now - 7200000, endsAt: now - 3600000 },
                { id: 'b', title: '数据分析', kind: 'theory', fullScore: 100, points: 40, startsAt: now - 3600000, endsAt: now - 60000 }];
            const rows = Array.from({ length: 75 }, (_, i) => ({ rank: i + 1, name: 'stu' + (1000 + i), total: 90 - i,
                cells: [{ status: 'scored', raw: 90, points: 54 }, { status: 'scored', raw: 90, points: 36 }] }));
            window.__simulationApi = (method, url) => {
                if (method === 'POST' && url.endsWith('/a/scores')) return { checked: 12, scored: 12, batchLimit: 12 };
                if (url.endsWith('/scores')) return { title: '导出测试赛', manager: true, modules, rows, invitees: [], now };
                if (url.endsWith('?manage=1')) return { races: [{ id: 'r', title: '导出测试赛', publishedAt: 1, modules, players: [] }], serverNow: now };
                return { races: [], serverNow: now };
            };
            URL.createObjectURL = blob => { window.exported = blob; return 'blob:fixture'; };
            HTMLAnchorElement.prototype.click = function () {};
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        const modal = page.locator('.sim');
        await modal.locator('.sim-nav button').nth(2).click();
        await modal.getByRole('button', { name: '成绩与排名' }).click();
        const board = modal.locator('.sim-board');
        await board.locator('tbody tr').first().waitFor();
        assert.match(await board.locator('.sim-chips').innerText(), /已结束[\s\S]*2 个模块[\s\S]*已入榜 75 \/ 75[\s\S]*最高 90/);
        await board.getByLabel('搜索选手').fill('stu100');
        await board.getByRole('button', { name: /导出成绩/ }).click();
        const csv = await page.evaluate(() => window.exported.text());
        assert.equal(csv.trim().split('\r\n').length, 76);
        await board.locator('.sim-mod', { hasText: '网店运营' }).getByRole('button', { name: '同步产品成绩' }).click();
        await board.getByText(/网店运营 · 已查询 12 人，取得 12 份有效成绩。每批最多 12 人/).waitFor();
        assert.equal(await board.getByRole('region', { name: '成绩排名表' }).locator('thead th[aria-sort=descending]').count(), 1);
    } finally { await page.close(); }
});

test('simulation: organiser selects all search results and bulk adds pasted usernames', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(6500);
    try {
        await page.addInitScript(() => {
            const cards = ['网店运营', '数字营销推广'].map((title, i) => ({ id: i + 1, title, category: '电商', ssoSelection: { mode: 'auto' } }));
            const players = Array.from({ length: 120 }, (_, i) => ({ id: 100 + i, username: 'stu' + (100 + i), role: 'student' }));
            window.__simulationApi = (method, url, body) => {
                if (url.includes('/cards')) return { cards };
                if (url.includes('/players?')) {
                    const q = decodeURIComponent(url.split('q=')[1] || '');
                    return { players: players.filter(p => p.username.includes(q)) };
                }
                if (url.endsWith('/players/lookup')) {
                    window.lookup = body;
                    const found = { players: players.filter(p => body.usernames.includes(p.username)), missing: body.usernames.filter(n => !n.startsWith('stu')) };
                    return window.holdLookup ? new Promise(resolve => { window.releaseLookup = () => resolve(found); }) : found;
                }
                return { serverNow: Date.now(), races: [] };
            };
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '模拟比赛', exact: true }).click();
        const modal = page.locator('.sim');
        await modal.getByLabel('比赛名称').fill('批量邀请赛');
        for (const title of ['网店运营', '数字营销推广']) await modal.locator('.sim-products').getByText(title).click();
        await modal.getByText('下一步 · 邀请选手').click();
        await modal.getByLabel('搜索 MCGo 用户名').fill('stu11');
        await modal.locator('.sim-players button').first().waitFor();
        await modal.getByRole('button', { name: /全选当前搜索结果/ }).click();
        await modal.locator('.sim-pick-chosen').getByText('10', { exact: true }).waitFor();
        await modal.getByText('批量粘贴用户名', { exact: true }).click();
        await modal.getByLabel('批量粘贴用户名').fill('stu101\nstu102, stu110，ghost01  ghost01');
        await modal.getByRole('button', { name: '按用户名添加' }).click();
        await modal.getByText('已添加 2 人；未找到或不能邀请 1 个：ghost01').waitFor();
        assert.deepEqual(await page.evaluate(() => window.lookup.usernames), ['stu101', 'stu102', 'stu110', 'ghost01']);
        assert.equal(await modal.getByLabel('批量粘贴用户名').inputValue(), 'ghost01');
        await modal.getByText('发布并邀请 12 人').waitFor();
        await modal.getByRole('button', { name: '清空' }).click();
        await modal.getByText('发布并邀请 0 人').waitFor();

        // A pick made while the lookup is in flight survives when the lookup result is merged.
        await page.evaluate(() => { window.holdLookup = true; });
        await modal.getByLabel('批量粘贴用户名').fill('stu120 stu121');
        await modal.getByRole('button', { name: '按用户名添加' }).click();
        await page.waitForFunction(() => typeof window.releaseLookup === 'function');
        await modal.locator('.sim-players').getByRole('button', { name: /stu110/ }).click();
        await modal.getByText('发布并邀请 1 人').waitFor();
        await page.evaluate(() => { window.holdLookup = false; window.releaseLookup(); });
        await modal.getByText('发布并邀请 3 人').waitFor();
        assert.equal(await modal.locator('.sim-tags').getByRole('button', { name: '移除 stu110' }).count(), 1);

        // Over the 100-player limit: the skipped players are named and kept in the paste box.
        await modal.getByLabel('搜索 MCGo 用户名').fill('stu1');
        await modal.getByRole('button', { name: /全选当前搜索结果/ }).click();
        await modal.getByText('发布并邀请 100 人').waitFor();
        await modal.locator('.sim-tags').getByRole('button', { name: '移除 stu110' }).click();
        await modal.getByLabel('批量粘贴用户名').fill('stu200 stu201 ghost02');
        await modal.getByRole('button', { name: '按用户名添加' }).click();
        await modal.getByText('已添加 1 人；1 人超出 100 人上限未添加：stu201；未找到或不能邀请 1 个：ghost02').waitFor();
        assert.equal(await modal.getByLabel('批量粘贴用户名').inputValue(), 'stu201\nghost02');
        await modal.getByText('发布并邀请 100 人').waitFor();
    } finally { await page.close(); }
});

test('simulation judging: bottom right invitation opens the score sheet and submits a valid zero', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            window.__confirmAnswer = true;
            const task = { id: 'panel', title: '营销策划答辩', race: '电子商务综合模拟赛', entered: 2, opensAt: Date.now()-1000 };
            window.__simulationApi = (method, url, body) => {
                if (!url.endsWith('/judging')) return { serverNow: Date.now(), races: [], judging: window.ballot ? [] : [task] };
                if (method === 'POST') { window.ballot = body; return { success: true }; }
                return { ...task, instructions: '结合方案创意、数据分析及现场答辩表现综合评分。', fullScore: 100, points: 40,
                    players: [{ id: 11, username: '小林' }, { id: 13, username: '小夏' }] };
            };
        });
        await page.goto(origin + '/?mode=app&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        const notice = page.locator('.sim-invite');
        await notice.waitFor();
        const box = await notice.boundingBox();
        assert.ok(box.x > 640 && box.y > 360);
        await notice.getByText(/立即评分/).click();
        await page.getByLabel('小林 的评分').fill('91.5');
        await page.getByLabel('小夏 的评分').fill('101');
        const submit = page.getByRole('button', { name: '提交评分' });
        assert.equal(await submit.isDisabled(), true);
        await page.getByLabel('小夏 的评分').fill('0');
        await submit.click();
        await page.getByText('评分已提交').waitFor();
        assert.deepEqual(await page.evaluate(() => window.ballot.scores), [{id:11,score:91.5},{id:13,score:0}]);
    } finally { await page.close(); }
});

test('simulation: two 50-point products with a Beijing start earlier today can continue', async () => {
    const page = await browser.newPage({ viewport: { width: 1213, height: 788 }, timezoneId: 'Europe/London' });
    page.setDefaultTimeout(5000);
    try {
        await page.clock.setFixedTime(new Date('2026-12-16T11:37:00Z'));
        await page.addInitScript(() => {
            const cards = ['网店运营', '数字营销推广'].map((title, i) => ({ id: i+1, title, category: '电商', ssoSelection: { mode: 'auto' } }));
            window.__simulationApi = (_method, url) => {
                if (url.includes('/cards')) return { cards };
                if (url.includes('/players?')) return { players: [{id:3, username:'测试选手',role:'student'}] };
                return { serverNow:Date.now(), races:[] };
            };
        });
        await page.goto(origin + '/?mode=maintenance&simulationTest=1');
        await page.addStyleTag({ path: path.resolve('src/components/competition-events/simulation.css') });
        await page.getByRole('button', { name:'系统工具', exact:true }).press('ArrowDown');
        await page.getByRole('button', { name:'模拟比赛', exact:true }).click();
        const modal = page.locator('.sim');
        const next = modal.getByRole('button', {name:/下一步/});
        for (const title of ['网店运营','数字营销推广']) await modal.locator('.sim-products').getByText(title).click();
        await modal.getByText(/请填写顶部的比赛名称/).waitFor();
        await modal.getByLabel('比赛名称').fill('数字营销模拟赛');
        assert.equal(await next.isEnabled(), true);
        for (const module of await modal.locator('article').all()) {
            await module.getByLabel('产品满分').fill('50');
            await module.getByLabel('计入总分').fill('50');
            await module.getByLabel('竞赛要求', { exact: true }).fill('无');
        }
        assert.equal(await next.isEnabled(), true);
        const second = modal.locator('article').nth(1);
        const start = second.getByLabel('开始时间', {exact:true});
        const end = second.getByLabel('结束时间', {exact:true});
        const firstStart = modal.locator('article').first().getByLabel('开始时间', {exact:true});
        const original = await firstStart.inputValue();
        const shortcut = name => second.getByRole('button', {name,exact:true}).click();
        await shortcut('开始时间设为现在');
        assert.equal(await start.inputValue(), '2026-12-16T19:37');
        await shortcut('结束时间设为现在');
        assert.equal(await end.inputValue(), '2026-12-16T19:37');
        assert.equal(await next.isEnabled(), false);
        await shortcut('结束时间增加1小时');
        assert.equal(await end.inputValue(), '2026-12-16T20:37');
        assert.equal(await next.isEnabled(), true);
        await shortcut('结束时间增加1小时');
        assert.equal(await end.inputValue(), '2026-12-16T21:37');
        await start.fill('2026-12-16T23:30');
        await shortcut('开始时间增加1小时');
        assert.equal(await start.inputValue(), '2026-12-17T00:30');
        assert.equal(await firstStart.inputValue(), original);
        await start.fill('');
        await shortcut('开始时间增加1小时');
        assert.equal(await start.inputValue(), '2026-12-16T20:37');
        await end.fill('2026-12-15T22:00');
        await modal.getByText(/模块 2 · 结束时间须晚于开始时间/).waitFor();
        assert.equal(await next.isEnabled(), false);
        await end.fill('2026-12-17T22:00');
        assert.equal(await next.isEnabled(), true);
        await start.fill('2026-12-16T06:56');
        assert.equal(await next.isEnabled(), true, '06:56 Beijing start with tomorrow end');
        await next.click();
        await modal.getByText(/准备完成后立即开放/).waitFor();
        await modal.getByRole('button', {name:/测试选手/}).click();
        await page.evaluate(() => { window.__confirmAnswer = false; });
        await modal.getByText('发布并邀请 1 人').click();
        assert.equal(await page.evaluate(() => window.__confirmations.at(-1).title), '确认立即开放模块');
        await modal.getByText(/总分 100/).waitFor();
    } finally { await page.close(); }
});

test('agent directory paginates and moves selected entries into a named group', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
        page.setDefaultTimeout(8000);
        await page.goto(origin + '/?mode=agent-modules&directory=1');
        const group = name => page.locator('section.agent-task-module').filter({ has: page.getByRole('heading', { name, exact: true }) });
        const other = group('Other智能体');
        await other.getByRole('button', { name: '下一页' }).click();
        await other.getByText('广场任务24', { exact: true }).waitFor();
        await other.getByText('移动智能体', { exact: true }).click();
        await other.getByRole('checkbox').first().check();
        await other.getByRole('button', { name: '下一页' }).click();
        await other.getByRole('checkbox').first().check();
        await other.getByText('新建分组', { exact: true }).click();
        await other.getByLabel('分组名称').fill('物流实务');
        await other.getByText('创建分组', { exact: true }).click();
        await other.getByText('移动所选 (2)').click();
        await group('物流实务').getByText('广场任务24', { exact: true }).waitFor();
        assert.equal(await group('物流实务').getByRole('article').count(), 2);
        await group('物流实务').getByText('重命名').click();
        await group('物流实务').getByLabel('分组名称').fill('物流应用');
        await group('物流实务').getByText('保存名称').click();
        await group('物流应用').getByText('广场任务0', { exact: true }).waitFor();
        assert.equal(await other.getByRole('article').count(), 23);
    } finally { await page.close(); }
});

test('Other agents refresh from the official list only after a confirmation', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
        page.setDefaultTimeout(8000);
        await page.goto(origin + '/?mode=agent-modules&directory=1');
        const other = page.locator('section.agent-task-module').filter({ has: page.getByRole('heading', { name: 'Other智能体', exact: true }) });
        const button = other.getByRole('button', { name: '刷新官方智能体' });
        await button.waitFor();
        assert.equal(await page.getByRole('button', { name: '刷新官方智能体' }).count(), 1);
        const calls = () => page.evaluate(() => window.__calls.filter(c => c.url === '/paas-v2/groups/refresh').map(c => c.body));
        await button.click();
        const told = text => page.waitForFunction(t => window.__notifications.some(n => JSON.stringify(n).includes(t)), text);
        await told('已是最新，官方共 25 个智能体。有 1 个已不在官方列表，卡片会保留。');
        await button.waitFor();
        assert.deepEqual(await calls(), [{}]);
        await page.evaluate(() => { window.__official = ['财税新智能体', '直播新智能体']; window.__confirmAnswer = false; });
        await button.click();
        await page.waitForFunction(() => window.__confirmations?.at(-1)?.title === '发现 2 个新智能体');
        await button.waitFor();
        assert.deepEqual(await calls(), [{}, {}]);
        await page.evaluate(() => { window.__confirmAnswer = true; });
        await button.click();
        await other.getByText('财税新智能体', { exact: true }).waitFor();
        await other.getByText('共 27 个任务').waitFor();
        await told('已加入 2 个官方智能体');
        assert.deepEqual((await calls()).at(-1), { apply: true });
        await page.evaluate(() => { window.__officialError = '尚未配置大渔平台账号'; });
        await button.click();
        await told('尚未配置大渔平台账号');
        // A missing account opens its form; a wrong password stays there to be corrected.
        const form = other.getByRole('form', { name: '大渔账号' });
        const save = form.getByRole('button', { name: '验证并保存' });
        await form.getByLabel('账号', { exact: true }).fill('dayu-user');
        assert.equal(await save.isDisabled(), true);
        const password = form.getByLabel('密码', { exact: true });
        assert.equal(await password.getAttribute('type'), 'password');
        await password.fill('wrong');
        await save.click();
        await form.getByRole('alert').getByText('大渔平台登录失败：用户名或密码错误').waitFor();
        assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth));
        await password.fill('right');
        await save.click();
        await told('大渔账号已验证并保存');
        await form.waitFor({ state: 'detached' });
        await other.getByRole('button', { name: '大渔账号' }).click();
        await form.getByText(/当前已保存：dayu-user/).waitFor();
        assert.equal(await password.inputValue(), '');
        await form.getByRole('button', { name: '清除' }).click();
        await page.waitForFunction(() => !!window.__releaseDelete);
        await page.evaluate(() => window.__releaseDelete({}));
        await told('大渔账号已清除');
        assert.ok(await page.evaluate(() => window.__calls.some(c => c.method === 'DELETE' && c.url === '/paas-v2/dayu-account')));
    } finally { await page.close(); }
});

test('edit mode drags a filtered agent into an empty group and Escape cancels the next move', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
        page.setDefaultTimeout(8000);
        await page.goto(origin + '/?mode=agent-modules&directory=1&dragCards=1');
        const source = page.locator('[data-agent-group="display:1"]');
        const target = page.locator('[data-agent-group="display:2"]');
        const card = page.locator('[data-agent-task-id="700"]');
        await card.waitFor();
        assert.equal(await card.getAttribute('data-drag-enabled'), null);
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.locator('.nav-tools__menu').getByRole('button', { name: '编辑', exact: true }).click();
        const search = source.getByPlaceholder('搜索名称或 ID');
        await search.fill('安徽');
        await target.evaluate(node => node.scrollIntoView({ block: 'start' }));
        const moves = () => page.evaluate(() => window.__calls.filter(c => c.url === '/paas-v2/groups/move').map(c => c.body));
        const from = await card.locator('[data-agent-drag-area]').boundingBox();
        const to = await target.getByText('将智能体卡片拖到这里').boundingBox();
        await page.mouse.move(from.x + 5, from.y + 5);
        await page.mouse.down();
        await page.mouse.move(to.x + 5, to.y + 5, { steps: 8 });
        assert.equal(await target.getAttribute('data-drop-active'), 'true');
        const preview = page.locator('.agent-drag-preview');
        assert.equal(await preview.locator('h3').textContent(), '安徽赛题0');
        assert.equal(await preview.locator('button').count(), await card.locator('button').count());
        assert.equal(await preview.getAttribute('inert'), '');
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.deepEqual(await moves(), []);
        await page.evaluate(() => { window.__deferAgentMove = true; });
        await card.locator('[data-agent-drag-area]').dragTo(target.getByText('将智能体卡片拖到这里'));
        await target.locator('[data-agent-task-id="700"]').waitFor();
        assert.deepEqual(await moves(), [{ cards: [700], groupId: 2 }]);
        assert.equal(await search.inputValue(), '安徽');
        assert.equal(await source.locator('article').count(), 1);
        assert.equal(await page.locator('.agent-drag-preview').count(), 0);
        // The target already shows the card even though the server has not replied.
        await page.evaluate(() => window.__completeAgentMove(false));
        await source.locator('[data-agent-task-id="700"]').waitFor();
        assert.equal(await search.inputValue(), '安徽');
        await page.evaluate(() => { window.__deferAgentMove = false; });
        await card.locator('[data-agent-drag-area]').dragTo(target.getByText('将智能体卡片拖到这里'));
        await target.locator('[data-agent-task-id="700"]').waitFor();
        await page.waitForFunction(() => window.__placements?.[700] === 2);
    } finally { await page.close(); }
});

test('a mouse on a touch-capable desktop opens creation to the right of Edit', async () => {
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 1440, height: 900 } });
    try {
        await page.goto(origin + '/?mode=maintenance');
        await page.addStyleTag({ content: `
            .dashboard-navbar { position: fixed; inset: 0 0 auto; }
            .nav-tools { position: fixed; top: 10px; right: 280px; width: 128px; }
            .nav-tools__menu { position: absolute; top: 100%; width: 100%; }
        ` });
        assert.equal(await page.evaluate(() => matchMedia('(hover: none)').matches), true);
        const tools = page.locator('.nav-tools');
        await tools.locator('.nav-tools__trigger').hover();
        await tools.getByRole('button', { name: '编辑', exact: true }).hover();
        await tools.getByRole('button', { name: '创建智能体', exact: true }).waitFor();
        assert.equal(await tools.getAttribute('data-flyout'), 'right');
        await tools.evaluate(node => { node.style.right = '10px'; });
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForFunction(() => document.querySelector('.nav-tools').dataset.flyout === 'left', null, { timeout: 3000 });
        await tools.evaluate(node => { node.style.right = '280px'; });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForFunction(() => document.querySelector('.nav-tools').dataset.flyout === 'right');
    } finally { await page.close(); }
});

test('agent drag reorders filtered cards in place, retains hidden slots and rolls back on failure', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 920 } });
    try {
        page.setDefaultTimeout(7000);
        await page.goto(origin + '/?mode=agent-modules&directory=1&dragCards=1');
        await page.addStyleTag({ content: `
            [data-agent-group] article { height: 150px; width: 240px; overflow: hidden; }
            [data-agent-group] article button { display: none; }
            [data-agent-group] .grid:has(> article) { display: grid; grid-template-columns: repeat(4, 240px); gap: 12px; }
            .agent-drag-preview { position: fixed; pointer-events: none; top: 0; left: 0; }
        ` });
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.locator('.nav-tools__menu').getByRole('button', { name: '编辑', exact: true }).click();
        const group = page.locator('[data-agent-group="display:1"]');
        const search = group.getByPlaceholder('搜索名称或 ID');
        await search.fill('安徽');
        await group.evaluate(el => el.scrollIntoView({ block: 'start' }));
        const card = id => group.locator('[data-agent-task-id="' + id + '"]');
        const order = () => group.locator('article').evaluateAll(nodes => nodes.map(node => Number(node.dataset.agentTaskId)));
        assert.equal(await group.locator('[data-agent-grip]').count(), 0);
        await card(701).dragTo(card(700), { targetPosition: { x: 15, y: 60 } });
        await page.waitForFunction(() => window.__agentOrder?.[0] === 701);
        assert.deepEqual(await order(), [701, 700]);
        assert.deepEqual(await page.evaluate(() => window.__agentOrder.slice(2)), Array.from({ length: 23 }, (_, i) => 702 + i));
        await page.evaluate(() => { window.__failSort = true; });
        await card(701).dragTo(card(700), { targetPosition: { x: 215, y: 60 } });
        await page.waitForFunction(() => window.__notifications.some(n => n.message === '保存失败'));
        assert.deepEqual(await order(), [701, 700]);
        assert.equal(await search.inputValue(), '安徽');
    } finally { await page.close(); }
});

test('test mode launches the selected card identity through SSO without forwarding typed credentials', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    try {
        await page.goto(origin + '/?mode=maintenance');
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '测试模式', exact: true }).click();
        await page.evaluate(() => {
            const api = window.__testApi;
            window.__testApi = (method, url, ...args) => url === '/sso/test-identities/71'
                ? Promise.resolve({ identities: [{ accountName: 'my-account', loginRole: 'student', studentIndex: null }] })
                : api(method, url, ...args);
        });
        await page.getByRole('button', { name: '外部链接', exact: true }).click();
        await page.getByLabel('平台账号（选填）').fill('unbound');
        await page.getByLabel('外部平台链接').fill('https://fixture.example/java');
        await page.getByText(/该账号未绑定/).waitFor();
        assert.equal(await page.getByRole('button', { name: /单点登录 ·/ }).count(), 0);
        await page.getByLabel('平台账号（选填）').fill('my-account');
        const [tab] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: /单点登录 · 学生 my-account/ }).click()]);
        await tab.waitForURL(origin + '/provider');
        await tab.close();
        const calls = await page.evaluate(() => window.__calls.filter(c => c.url === '/sso/execute/stream'));
        assert.equal(calls.length, 1);
        assert.equal(calls[0].body.competitionId, 71);
        assert.deepEqual(calls[0].body.context, { loginRole: 'student', studentIndex: null });
    } finally { await page.close(); }
});

test('standalone test mode selects .NET and launches a bound identity without a card', async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    try {
        await page.goto(origin + '/?mode=maintenance');
        await page.getByRole('button', { name: '系统工具', exact: true }).press('ArrowDown');
        await page.getByRole('button', { name: '测试模式', exact: true }).click();
        await page.evaluate(() => {
            const api = window.__testApi;
            window.__testApi = (method, url, ...args) => url === '/sso/test-platforms'
                ? Promise.resolve({ platforms: [{ method: 'net', url: 'https://fixture.example/standalone',
                    identities: [{ loginRole: 'student', accountName: 'student-test' }] }] })
                : api(method, url, ...args);
        });
        await page.getByRole('button', { name: '外部链接', exact: true }).click();
        await page.getByLabel('外部平台链接').fill('https://fixture.example/standalone');
        await page.getByText(/未匹配到 Java/).waitFor();
        const dialog = page.getByRole('dialog', { name: '测试模式' });
        assert.equal(await dialog.getByRole('link').count(), 0);
        await dialog.getByRole('button', { name: '重新检查平台授权' }).click();
        await dialog.getByText(/未匹配到 Java/).waitFor();
        assert.equal(await page.evaluate(() => window.__calls.some(c => c.url === '/sso/execute/stream')), false);
        await page.getByLabel('接入模式').selectOption('net');
        await page.getByLabel('平台账号（选填）').fill('student-test');
        const [tab] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: /单点登录 · 学生 student-test/ }).click()]);
        await tab.waitForURL(origin + '/provider');
        await tab.close();
        const calls = await page.evaluate(() => window.__calls.filter(c => c.url === '/sso/execute/stream'));
        assert.deepEqual(calls.map(c => c.body), [{ method: 'net', testPlatform: {
            url: 'https://fixture.example/standalone', loginRole: 'student', accountName: 'student-test'
        } }]);
    } finally { await page.close(); }
});
