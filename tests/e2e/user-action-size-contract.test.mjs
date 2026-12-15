import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { testBrowserOptions } from '../helpers/browser.mjs';
import { createProductionHarness } from './helpers/productionHarness.mjs';

async function openUserDirectory(t, actor, prepare) {
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));
    const harness = await createProductionHarness({ port, bindings: { CORS_ORIGINS: `http://127.0.0.1:${port}` } });
    t.after(() => harness.dispose());
    await harness.seedUser({ id: 2, username: 'teacher-a', role: 'teacher' });
    await harness.seedUser({ id: 3, username: 'student-a', role: 'student' });
    await harness.seedUser({ id: 4, username: 'student-b', role: 'student' });
    // The class belongs to the viewing administrator's group (administrators only see their own).
    await harness.run("INSERT INTO classes (id, name, teacher_user_id, created_by) VALUES (1, 'Class A', 2, ?)", actor?.id ?? 1);
    await harness.run("UPDATE users SET class_id = 1, last_ip = '2001:db8:1234:5678:abcd:1111:2222:3333' WHERE id IN (2, 3, 4)");

    const browser = await chromium.launch(testBrowserOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    if (actor) await harness.seedUser(actor);
    await prepare?.(harness);
    const token = actor ? await harness.issueToken(actor) : harness.token;
    await page.addInitScript(value => localStorage.setItem('authToken', value), token);
    await page.goto((await harness.miniflare.ready).href);
    await page.getByRole('button', { name: '系统工具', exact: true }).click();
    await page.getByRole('button', { name: '用户管理' }).click();
    return { harness, page };
}

test('class members expand under their teacher and account actions fit a narrow screen', async t => {
    const { page } = await openUserDirectory(t);

    const expand = page.getByRole('button', { name: /展开 teacher-a 的学生/ });
    await expand.waitFor();
    assert.equal((await expand.innerText()).trim(), '2 名学生');
    assert.equal(await page.getByText('Class A', { exact: true }).count(), 0);
    assert.equal(await page.getByText('student-a', { exact: true }).count(), 0);
    await expand.click();
    const members = page.getByRole('list', { name: 'teacher-a 的学生', exact: true });
    const manage = members.getByRole('button', { name: '管理 student-a' });
    await manage.click();
    const actions = members.getByRole('group', { name: 'student-a 的管理操作' });
    for (const width of [1280, 768, 320]) {
        await page.setViewportSize({ width, height: 800 });
        const boxes = [];
        for (const name of ['权限配置', '重置密码', '禁用用户']) {
            const box = await actions.getByRole('button', { name, exact: true }).boundingBox();
            assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.height >= 32, name);
            assert.ok(boxes.every(previous => previous.x + previous.width <= box.x || previous.y + previous.height <= box.y), name);
            boxes.push(box);
        }
    }
    await page.getByRole('button', { name: /收起 teacher-a 的学生/ }).click();
    await members.waitFor({ state: 'hidden' });
    await page.getByRole('searchbox').fill('student-a');
    await members.getByText('student-a', { exact: true }).waitFor();
    await page.getByText('匹配 1 个账号', { exact: true }).waitFor();
});

test('an administrator deletes one nested student only from the account management menu', async t => {
    const { harness, page } = await openUserDirectory(t, { id: 5, username: 'manager', role: 'admin' });
    await page.getByText('共 4 个账号', { exact: true }).waitFor();
    const ownRow = page.getByRole('listitem').filter({ has: page.getByText('manager', { exact: true }) });
    await ownRow.getByText('当前账号', { exact: true }).waitFor();
    assert.equal(await ownRow.getByRole('button', { name: /删除|权限配置|管理 manager/ }).count(), 0);

    await page.getByRole('button', { name: /展开 teacher-a 的学生，2 名学生/ }).click();
    const members = page.getByRole('list', { name: 'teacher-a 的学生', exact: true });
    await members.getByRole('button', { name: '管理 student-a', exact: true }).click();
    const actions = members.getByRole('group', { name: 'student-a 的管理操作' });
    await actions.getByRole('button', { name: '权限配置', exact: true }).click();
    const permissions = page.getByRole('dialog', { name: '模块权限与时间控制', exact: true });
    await permissions.waitFor();
    assert.equal(await permissions.getByRole('button', { name: '删除此账号', exact: true }).count(), 0);
    await permissions.getByRole('button', { name: '关闭权限设置窗口' }).click();
    await permissions.waitFor({ state: 'hidden' });
    const remove = actions.getByRole('button', { name: '删除此账号', exact: true });
    await remove.click();
    const confirmation = page.getByRole('alertdialog', { name: '删除账号', exact: true });
    assert.match(await confirmation.innerText(), /student-a/);
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    await confirmation.waitFor({ state: 'hidden' });
    assert.ok(await remove.isVisible());
    const storedIds = async () => (await harness.rows('SELECT id FROM users ORDER BY id')).map(user => user.id);
    assert.deepEqual(await storedIds(), [1, 2, 3, 4, 5]);

    await remove.click();
    await confirmation.getByRole('button', { name: '确认删除', exact: true }).click();
    await confirmation.waitFor({ state: 'hidden' });
    await page.getByText('共 3 个账号', { exact: true }).waitFor();
    await page.getByRole('button', { name: /收起 teacher-a 的学生，1 名学生/ }).waitFor();
    await members.getByText('student-a', { exact: true }).waitFor({ state: 'detached' });
    await members.getByText('student-b', { exact: true }).waitFor();
    assert.deepEqual(await storedIds(), [1, 2, 4, 5]);
});

test('bulk management selects a whole class across pages, applies changes and keeps failed grants for retry', async t => {
    const { harness, page } = await openUserDirectory(t, null, async db => {
        await db.run(`WITH RECURSIVE members(id) AS (SELECT 5 UNION ALL SELECT id+1 FROM members WHERE id < 205)
            INSERT INTO users (id, username, role, class_id, password_hash)
            SELECT id, printf('student-%03d', id), 'student', 1, 'fixture' FROM members`);
        await db.run(`INSERT INTO competitions (id, title, url, category) VALUES
            (111, '数据分析', 'https://example.invalid/1', '实训平台'),
            (112, '电子商务', 'https://example.invalid/2', '实训平台'),
            (113, '商务谈判', 'https://example.invalid/3', '竞赛平台')`);
    });
    page.setDefaultTimeout(10000);
    const button = (name, root = page) => root.getByRole('button', { name, exact: true });
    const checkbox = name => page.getByRole('checkbox', { name, exact: true });
    const take = async name => {
        if (process.env.MCGO_BULK_SCREENSHOTS) {
            await page.waitForTimeout(400);
            await page.screenshot({ path: `${process.env.MCGO_BULK_SCREENSHOTS}/${name}.png` });
        }
    };
    await page.setViewportSize({ width: 1440, height: 940 });
    await button('批量管理 teacher-a 的学生').click();
    await button('选中全部 203 个结果').waitFor();
    assert.equal(await checkbox('选择 teacher-a').count(), 0);
    await checkbox('全选本页').click();
    await button('下一页').click();
    await checkbox('选择 student-155').click();
    await page.getByText('已选 51 个账号', { exact: true }).waitFor();
    await button('选中全部 203 个结果').click();
    await page.getByText('已选 203 个账号', { exact: true }).waitFor();
    await page.getByRole('searchbox').fill('student-105');
    await button('选中全部 1 个结果').waitFor();
    await button('查看已选').click();
    await checkbox('选择 student-205').waitFor();
    await button('返回筛选').click();
    await page.getByRole('searchbox').fill('');
    await button('选中全部 203 个结果').waitFor();
    await take('desktop');
    for (const width of [320, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        const overflowing = await page.locator('.bulk-users').evaluate(element =>
            [...element.querySelectorAll('button,select,input:not(.sr-only)')].filter(el => {
                const box = el.getBoundingClientRect();
                return box.left < -1 || box.right > window.innerWidth + 1;
            }).map(el => el.outerHTML.slice(0, 100)));
        assert.deepEqual(overflowing, [], `width ${width}: ${overflowing}`);
        if (width === 390) {
            await page.locator('.bulk-users').evaluate(element => element.scrollIntoView({ block: 'start' }));
            await take('mobile');
        }
    }
    const grants = [];
    await page.route('**/api/users/batch/permissions', async route => {
        grants.push(route.request().postDataJSON().userIds);
        if (grants.length === 2) return route.fulfill({ status: 409, json: { error: '请重试本批' } });
        return route.continue();
    });
    await button('分配权限').click();
    const modal = page.getByRole('dialog', { name: '批量分配权限' });
    await button('全选 实训平台', modal).click();
    await take('permissions');
    await button('追加权限', modal).click();
    await modal.getByText(/请重试本批/).waitFor();
    assert.deepEqual(grants.map(ids => ids.length), [200, 3]);
    await button('追加权限', modal).click();
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual(grants[1], grants[2]);
    const counts = await harness.rows('SELECT competition_id, COUNT(*) AS total FROM user_permissions GROUP BY competition_id ORDER BY 1');
    assert.deepEqual(counts, [{ competition_id: 111, total: 203 }, { competition_id: 112, total: 203 }]);
    await button('清空').click();
    await checkbox('选择 student-205').click();
    await checkbox('选择 student-204').click();
    for (const name of ['禁用', '启用', '重置密码']) {
        await button(name).click();
        await button(`确认${name} (2)`).click();
        await page.getByRole('alertdialog').waitFor({ state: 'detached' });
        const rows = await harness.rows('SELECT is_disabled, password_change_recommended FROM users WHERE id IN (204,205)');
        assert.deepEqual(rows.map(row => row.is_disabled), name === '禁用' ? [1, 1] : [0, 0]);
        if (name === '重置密码') assert.ok(rows.every(row => row.password_change_recommended));
    }
    await checkbox('选择 student-205').click();
    await checkbox('选择 student-204').click();
    await button('删除').click();
    await button('取消', page.getByRole('alertdialog')).click();
    await button('切换身份').click();
    const roleDialog = page.getByRole('dialog', { name: '批量切换身份' });
    await roleDialog.getByRole('radio', { name: '教师' }).check();
    await button('核对名单', roleDialog).click();
    await take('roles');
    await button('确认切换为教师', roleDialog).click();
    await roleDialog.waitFor({ state: 'detached' });
    const teachers = await harness.rows("SELECT id FROM users WHERE role = 'teacher' ORDER BY id");
    assert.deepEqual(teachers.map(row => row.id), [2, 204, 205]);
    await checkbox('选择 student-203').click();
    await checkbox('选择 student-202').click();
    await button('删除').click();
    await button('确认删除 (2)').click();
    await button('选中全部 199 个结果').waitFor();
    await button('返回用户管理').click();
    await page.getByRole('button', { name: /展开 teacher-a 的学生，199 名学生/ }).waitFor();
});

test('an administrator can filter and adjust class access without changing hidden grants or roles', async t => {
    const actor = { id: 5, username: 'manager', role: 'admin' };
    const { harness, page } = await openUserDirectory(t, actor, async db => {
        await db.run(`INSERT INTO competitions (id, title, url, category) VALUES
            (111, '数据分析', 'https://example.invalid/1', '实训平台'),
            (112, '其他平台', 'https://example.invalid/2', '其他平台')`);
        await db.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (5,111), (3,112)');
        await db.run('INSERT INTO user_access_policies (user_id, configured) VALUES (5,1), (3,1)');
        await db.run(`INSERT INTO user_competition_time_rules (user_id,competition_id,unlock_time,lock_time)
            VALUES (5,111,'2026-01-05T02:30:15.000Z','2030-01-05T02:30:14.000Z')`);
    });
    page.setDefaultTimeout(12000);
    const button = (name, root = page) => root.getByRole('button', { name, exact: true });
    await button('批量操作').click();
    await button('选中全部 3 个结果').waitFor();
    assert.equal(await button('切换身份').count(), 0);
    await page.getByRole('combobox', { name: '筛选身份' }).selectOption('student');
    await button('选中全部 2 个结果').click();
    await button('分配权限').click();
    const modal = page.getByRole('dialog', { name: '批量分配权限' });
    await button('全选 实训平台', modal).click();
    assert.equal(await modal.getByText('其他平台').count(), 0);
    await button('覆盖', modal).click();
    await button('覆盖权限', modal).click();
    const review = page.getByRole('alertdialog', { name: '批量覆盖权限' });
    await button('返回检查', review).click();
    await review.waitFor({ state: 'detached' });
    const grants = () => harness.rows('SELECT user_id, competition_id FROM user_permissions WHERE user_id IN (3,4) ORDER BY 1,2');
    assert.deepEqual(await grants(), [{ user_id: 3, competition_id: 112 }]);
    await button('覆盖权限', modal).click();
    await button('确认覆盖', review).click();
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual(await grants(), [
        { user_id: 3, competition_id: 111 }, { user_id: 3, competition_id: 112 }, { user_id: 4, competition_id: 111 }
    ]);
    const times = await harness.rows('SELECT unlock_time,lock_time FROM user_competition_time_rules WHERE competition_id=111 ORDER BY user_id');
    assert.equal(times.length, 3);
    for (const row of times) {
        assert.equal(Date.parse(row.unlock_time), Date.parse(times[2].unlock_time));
        assert.equal(Date.parse(row.lock_time), Date.parse(times[2].lock_time));
    }
    await button('分配权限').click();
    await button('移除', modal).click();
    await button('全选模块', modal).click();
    await button('移除权限', modal).click();
    await button('确认移除', page.getByRole('alertdialog')).click();
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual(await grants(), [{ user_id: 3, competition_id: 112 }]);
});

test('system tools keeps the navbar geometry stable on press and across page switches', async t => {
    const { page } = await openUserDirectory(t);
    const snapshot = () => page.evaluate(() => [
        '.dashboard-navbar', '.dashboard-navbar-surface', '.dashboard-navbar-brand',
        '.dashboard-navbar-actions', '.nav-tools__trigger', '.nav-avatar'
    ].map(selector => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        return [x, y, width, height];
    }));

    for (const width of [1280, 320]) {
        await page.setViewportSize({ width, height: 800 });
        const exit = page.getByRole('button', { name: '退出设置', exact: true });
        const tools = page.getByRole('button', { name: '系统工具', exact: true });
        const expected = await snapshot();
        await exit.hover();
        await page.mouse.down();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.deepEqual(await snapshot(), expected, `during press at ${width}px`);
        await page.mouse.up();
        await tools.waitFor();
        assert.deepEqual(await snapshot(), expected, `on workbench at ${width}px`);

        await tools.click();
        await exit.waitFor();
        assert.deepEqual(await snapshot(), expected, `back in settings at ${width}px`);
    }
});

test('on a phone the home cards keep their computer size (280 x 230), centred', async t => {
    const listener = createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));
    const harness = await createProductionHarness({ port, bindings: { CORS_ORIGINS: `http://127.0.0.1:${port}` } });
    t.after(() => harness.dispose());
    await harness.run("INSERT INTO competitions (title, url, category) VALUES ('手机卡片一', 'https://example.invalid/a', 'A类竞赛'), ('手机卡片二', 'https://example.invalid/b', 'A类竞赛')");

    const browser = await chromium.launch(testBrowserOptions());
    t.after(() => browser.close());
    const sizes = {};
    for (const [name, viewport] of [['phone', { width: 390, height: 844 }], ['computer', { width: 1280, height: 800 }]]) {
        const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
        await page.addInitScript(value => localStorage.setItem('authToken', value), harness.token);
        await page.goto((await harness.miniflare.ready).href);
        const cards = page.locator('.competition-flow-card > .contest-card-shell');
        await cards.nth(1).waitFor();
        sizes[name] = await cards.evaluateAll(shells => shells.map(shell => {
            const card = shell.getBoundingClientRect();
            const row = shell.closest('.competition-flow-items').getBoundingClientRect();
            return { width: shell.offsetWidth, height: shell.offsetHeight, left: card.left - row.left, right: row.right - card.right };
        }));
        if (name === 'phone' && process.env.MCGO_PHONE_SCREENSHOT) await page.screenshot({ path: process.env.MCGO_PHONE_SCREENSHOT });
        await page.close();
    }
    for (const box of sizes.phone) {
        assert.deepEqual([box.width, box.height], [sizes.computer[0].width, sizes.computer[0].height], JSON.stringify(sizes));
        assert.ok(Math.abs(box.left - box.right) <= 1, `centred on the phone: ${JSON.stringify(box)}`);
    }
    assert.deepEqual([sizes.computer[0].width, sizes.computer[0].height], [280, 230]);
});
