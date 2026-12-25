import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductionHarness } from './helpers/productionHarness.mjs';

test('directory entries remain separate, group moves preserve bindings and require a super administrator', async () => {
    const h = await createProductionHarness();
    const path = '/api/paas-v2/groups';
    const post = (body, headers) => h.api(path, { body, headers });
    const move = (body, headers) => h.api(path + '/move', { body, headers });
    const list = async () => (await h.api(path)).data;
    try {
        const flag = '1912345678901234567';
        await h.run("INSERT INTO agent_directory(plug_flag,title) VALUES (?, '新任务'), ('existing', '重复项')", flag);
        const id = (await h.run("INSERT INTO competitions(title,url,sso_method,paas_v2_software_unique,paas_v2_plug_flag) VALUES ('原任务','https://example.invalid','paasV2','software','existing')")).meta.last_row_id;
        const admin = { id: 2, role: 'admin', username: 'group-test' };
        await h.seedUser(admin);
        const headers = { Authorization: 'Bearer ' + await h.issueToken(admin) };
        assert.equal((await h.api(path, { headers })).status, 403);
        assert.equal((await post({ title: '无权新建' }, headers)).status, 403);
        assert.equal((await move({ groupId: 1, cards: [id] }, headers)).status, 403);
        assert.deepEqual((await list()).entries.map(e => e.flag), [flag]);
        const group = (await post({ title: ' 新分组 ' })).data;
        assert.equal(group.title, '新分组');
        assert.equal((await post({ title: group.title })).status, 409);
        assert.equal((await post({ id: 1, title: '替换默认' })).status, 400);
        assert.equal((await post({ id: group.id, title: '移动后' })).status, 200);
        assert.equal((await move({ groupId: 999, flags: [flag] })).status, 404);
        assert.equal((await move({ groupId: group.id, flags: [flag], cards: [id] })).data.moved, 2);
        assert.equal((await list()).entries[0].groupId, group.id);
        const cards = (await h.api('/api/competitions')).data;
        assert.equal(cards.length, 1);
        assert.equal(cards[0].agentGroupTitle, '移动后');
        assert.equal(cards[0].paasV2SoftwareUnique, 'software');
        assert.equal(cards[0].paasV2PlugFlag, 'existing');
        const [platform] = await h.rows('SELECT id,software_unique FROM paas_v2_platforms ORDER BY id LIMIT 1');
        const placement = { groupId: null, platformId: platform.id, cards: [id] };
        assert.equal((await move(placement, headers)).status, 403);
        assert.equal((await move({ ...placement, platformId: 99999 })).status, 404);
        assert.equal((await move(placement)).data.moved, 1);
        const displayed = (await h.api('/api/competitions')).data[0];
        assert.equal(displayed.agentDisplayPlatform, platform.software_unique);
        assert.equal(displayed.paasV2SoftwareUnique, 'software');
        assert.equal(displayed.agentGroupId, null);
        assert.equal((await move({ groupId: group.id, cards: [id] })).data.moved, 1);
        assert.equal((await h.api('/api/competitions')).data[0].agentDisplayPlatform, null);
        assert.equal((await move({ groupId: null, flags: [flag], cards: [id] })).data.moved, 2);
        assert.equal((await list()).entries[0].groupId, 1);
        assert.equal((await h.api('/api/competitions')).data[0].agentGroupId, null);
    } finally { await h.dispose(); }
});

test('Dayu promotion preserves identifiers, grouping and explicit access without granting users any cards', async () => {
    const h = await createProductionHarness();
    try {
        const url = 'https://dayu.itmc.org.cn/prod-api/agent/open/enterIndex';
        const configId = await h.seedConfig({ method: 'paasV2', jumpBaseUrl: url });
        await h.seedCompetition({ configId, method: 'paasV2', url });
        const flag = '1912345678901234567';
        await h.run("INSERT INTO agent_directory(plug_flag,title) VALUES (?, '广场测试')", flag);
        const sql = await readFile('migrations/0076_dayu_directory_cards.sql', 'utf8');
        for (const statement of sql.split(';').filter(s => s.trim())) await h.run(statement);
        assert.equal((await h.rows('SELECT * FROM agent_directory')).length, 0);
        const all = (await h.api('/api/competitions')).data;
        const card = all.find(item => item.paasV2PlugFlag === flag);
        assert.equal(card.agentGroupTitle, 'Other智能体');
        assert.equal(card.paasV2SoftwareUnique, null);
        assert.equal(card.url, url);
        const user = { id: 2, username: 'fixture-student', role: 'student' };
        await h.seedUser(user);
        const headers = { Authorization: 'Bearer ' + await h.issueToken(user) };
        const visible = async () => (await h.api('/api/competitions', { headers })).data;
        assert.equal((await visible()).length, 0);
        for (const path of ['/api/sso/execute', '/api/paas-v2/reset', '/api/paas-v2/result']) {
            assert.equal((await h.api(path, { headers, body: { competitionId: card.id } })).status, 403);
        }
        await h.run('INSERT INTO user_access_policies(user_id,configured) VALUES(2,1)');
        await h.run('INSERT INTO user_permissions(user_id,competition_id) VALUES(2,?)', card.id);
        assert.deepEqual((await visible()).map(row => row.id), [card.id]);
        const group = (await h.api('/api/paas-v2/groups', { body: { title: '新分组' } })).data;
        for (const groupId of [group.id, null]) {
            await h.api('/api/paas-v2/groups/move', { body: { groupId, cards: [card.id] } });
            assert.equal((await visible())[0].agentGroupId, groupId || 1);
        }
        assert.equal(h.platform.state.requests.length, 0);
    } finally { await h.dispose(); }
});

test('agent order is shared, scoped to the display group and restricted to super admins', async () => {
    const h = await createProductionHarness();
    try {
        const ids = [];
        for (const title of ['甲', '乙', '丙']) {
            const item = await h.run("INSERT INTO competitions(title,url,sso_method,agent_group_id,paas_v2_plug_flag) VALUES (?, 'https://example.invalid', 'paasV2', 1, ?)", title, title);
            ids.push(item.meta.last_row_id);
        }
        const sort = (cards, headers) => h.api('/api/paas-v2/groups/order', { body: { groupId: 1, cards }, headers });
        const user = { id: 2, username: 'fixture-order', role: 'student' };
        await h.seedUser(user);
        const headers = { Authorization: 'Bearer ' + await h.issueToken(user) };
        await h.run('INSERT INTO user_access_policies(user_id,configured) VALUES(2,1)');
        for (const id of ids.slice(0, 2)) await h.run('INSERT INTO user_permissions(user_id,competition_id) VALUES(2,?)', id);
        assert.equal((await sort(ids, headers)).status, 403);
        assert.equal((await sort([ids[0], ids[0]])).status, 400);
        const result = await sort([ids[1], ids[2], ids[0]]);
        assert.equal(result.status, 200, result.text);
        assert.equal(result.data.sorted, 3);
        const visible = (await h.api('/api/competitions', { headers })).data;
        assert.deepEqual(visible.sort((a,b) => a.agentSortOrder - b.agentSortOrder).map(c => c.id), [ids[1], ids[0]]);
        await h.run('UPDATE competitions SET agent_group_id = NULL WHERE id = ?', ids[2]);
        assert.equal((await sort(ids)).status, 409);
        assert.deepEqual((await h.rows('SELECT id FROM competitions ORDER BY agent_sort_order')).map(c => c.id), [ids[1], ids[2], ids[0]]);
    } finally { await h.dispose(); }
});

test('custom agent boxes carry a code and theme, and deleting one returns its agents', async () => {
    const h = await createProductionHarness();
    const path = '/api/paas-v2/groups';
    const post = body => h.api(path, { body });
    const list = async () => (await h.api(path)).data;
    try {
        assert.equal((await post({ title: '无效主题', theme: 'neon' })).status, 400);
        assert.equal((await post({ title: '代码过长', code: 'X'.repeat(21) })).status, 400);
        const box = (await post({ title: '安徽赛题', code: ' AH01 ', theme: 'Rose' })).data;
        assert.deepEqual({ title: box.title, code: box.code, theme: box.theme }, { title: '安徽赛题', code: 'AH01', theme: 'rose' });
        const plain = (await post({ title: '空白框' })).data;
        assert.deepEqual({ code: plain.code, theme: plain.theme }, { code: '', theme: 'violet' });
        // A rename from the dashboard keeps the box's code and colour.
        assert.equal((await post({ id: box.id, title: '安徽赛题2' })).status, 200);
        let listed = (await list()).groups.find(group => group.id === box.id);
        assert.deepEqual({ title: listed.title, code: listed.code, theme: listed.theme, taskCount: listed.taskCount },
            { title: '安徽赛题2', code: 'AH01', theme: 'rose', taskCount: 0 });
        assert.equal((await list()).groups.find(group => group.id === 1).theme, 'blue');

        const insert = unique => h.run(`INSERT INTO competitions(title,url,sso_method,paas_v2_software_unique,paas_v2_plug_flag,agent_group_id)
            VALUES (?, 'https://example.invalid', 'paasV2', ?, ?, ?)`, 'task-' + unique, unique, 'flag-' + unique, box.id);
        const withPlatform = (await insert('software')).meta.last_row_id;
        const withoutPlatform = (await insert('')).meta.last_row_id;
        await h.run("INSERT INTO agent_directory(plug_flag,title,group_id) VALUES ('entry-flag', '广场任务', ?)", box.id);
        listed = (await list()).groups.find(group => group.id === box.id);
        assert.equal(listed.taskCount, 3, 'two cards and one unbound directory entry');
        const card = (await h.api('/api/competitions')).data.find(row => row.id === withPlatform);
        assert.deepEqual({ theme: card.agentGroupTheme, code: card.agentGroupCode }, { theme: 'rose', code: 'AH01' });

        assert.equal((await h.api(path + '/1', { method: 'DELETE' })).status, 400);
        assert.equal((await h.api(path + '/99999', { method: 'DELETE' })).status, 404);
        const removed = await h.api(path + '/' + box.id, { method: 'DELETE' });
        assert.equal(removed.status, 200, removed.text);
        assert.equal(removed.data.moved, 3);
        const after = await list();
        assert.equal(after.groups.some(group => group.id === box.id), false);
        assert.equal(after.entries.find(entry => entry.flag === 'entry-flag').groupId, 1);
        const cards = (await h.api('/api/competitions')).data;
        assert.equal(cards.find(row => row.id === withPlatform).agentGroupId, null, 'a card with a platform returns to it');
        assert.equal(cards.find(row => row.id === withoutPlatform).agentGroupId, 1, 'a card without one returns to Other');
    } finally { await h.dispose(); }
});

test('Other agents refresh from the official square: report first, then add only the new ones', async () => {
    const username = 'square-user', password = 'square-secret';
    const h = await createProductionHarness({ bindings: { DAYU_COVER_USERNAME: username, DAYU_COVER_PASSWORD: password } });
    const url = 'https://dayu.itmc.org.cn/prod-api/agent/open/enterIndex';
    // Real ids arrive as JSON numbers beyond the safe integer range.
    const row = (id, name) => `{"id":${id},"name":${JSON.stringify(name)},"introduce":"简介","cover":"https://images.example.invalid/${name}.png"}`;
    let pages = [[row('2133842682087940098', '最新'), row('2122494213731377153', '次新')], [row('1912345678901234567', '已有'), row('1912345678901234569', '平台任务')]];
    let login = () => Response.json({ code: 200, data: { access_token: 'fixture-token' } });
    h.platform.fetch = async request => {
        const target = new URL(request.url);
        assert.equal(target.hostname, 'dayu.itmc.org.cn');
        const body = await request.json();
        if (target.pathname.endsWith('/auth/login')) {
            assert.deepEqual(body, { username, password });
            return login();
        }
        assert.equal(request.headers.get('authorization'), 'Bearer fixture-token');
        return new Response(`{"code":200,"data":{"totalElements":${pages.flat().length},"content":[${pages[body.page] || ''}]}}`);
    };
    const refresh = (body = {}, headers) => h.api('/api/paas-v2/groups/refresh', { body, headers });
    try {
        const configId = await h.seedConfig({ method: 'paasV2', jumpBaseUrl: url });
        const seed = (title, flag) => h.run(`INSERT INTO competitions(title,url,sso_method,sso_config_id,paas_v2_plug_flag,agent_group_id)
            VALUES (?,?,'paasV2',?,?,1)`, title, url, configId, flag);
        await seed('改过名的旧卡片', '1912345678901234567');
        await seed('官方已下架', '1900000000000000001');
        const [platform] = await h.rows('SELECT id FROM paas_v2_platforms ORDER BY id LIMIT 1');
        await h.run('INSERT INTO paas_v2_catalogs(platform_id, tasks_json) VALUES (?, ?)', platform.id,
            JSON.stringify([{ plugFlag: '1912345678901234569', title: '平台任务' },
                { plugFlag: '2122494213731377153', title: '次新', missingFromSource: true }]));
        const admin = { id: 2, role: 'admin', username: 'refresh-admin' };
        await h.seedUser(admin);
        const headers = { Authorization: 'Bearer ' + await h.issueToken(admin) };
        assert.equal((await refresh({}, headers)).status, 403);

        const report = { total: 4, fresh: 2, titles: ['最新', '次新'], listed: 1, missing: 1 };
        assert.deepEqual((await refresh()).data, { ...report, added: 0 });
        const cards = () => h.rows("SELECT * FROM competitions WHERE sso_method = 'paasV2' ORDER BY id");
        assert.equal((await cards()).length, 2);
        const applied = await Promise.all([refresh({ apply: true }), refresh({ apply: true })]);
        assert.equal(applied.reduce((sum, r) => sum + r.data.added, 0), 2, 'two clicks never duplicate a card');
        const all = await cards();
        assert.deepEqual(all.map(c => c.title), ['改过名的旧卡片', '官方已下架', '次新', '最新']);
        const added = all.at(-1);
        assert.deepEqual([added.paas_v2_plug_flag, added.url, added.sso_config_id, added.agent_group_id, added.paas_v2_software_unique, added.description, added.paas_v2_cover],
            ['2133842682087940098', url, configId, 1, null, '简介', 'https://images.example.invalid/最新.png']);
        assert.equal((await h.api('/api/competitions', { headers })).data.length, 0, 'nobody is granted the new cards');
        assert.equal((await refresh()).data.fresh, 0);

        pages = [[]];
        const empty = await refresh({ apply: true });
        assert.equal(empty.status, 502);
        assert.match(empty.data.error, /空列表/);
        login = () => Response.json({ code: 500, msg: '用户名或密码错误' });
        const refused = await refresh();
        assert.equal(refused.status, 502);
        assert.equal(refused.data.error, '大渔平台登录失败：用户名或密码错误');
        assert.equal(refused.text.includes(password), false);
        assert.equal((await cards()).length, 4);
    } finally { await h.dispose(); }
});

test('refreshing Other agents without a configured account never contacts the platform', async () => {
    const h = await createProductionHarness({ bindings: { DAYU_COVER_USERNAME: '', DAYU_COVER_PASSWORD: '' } });
    try {
        h.platform.fetch = () => assert.fail('no request expected');
        const result = await h.api('/api/paas-v2/groups/refresh', { body: {} });
        assert.equal(result.status, 409);
        assert.match(result.data.error, /尚未配置大渔平台账号/);
    } finally { await h.dispose(); }
});

test('a Dayu account saved online is verified, encrypted, preferred and never returned', async () => {
    const h = await createProductionHarness({ bindings: { DAYU_COVER_USERNAME: 'deployed', DAYU_COVER_PASSWORD: 'deployed-secret' } });
    const path = '/api/paas-v2/dayu-account';
    const call = (method, body, headers) => h.api(path, { method, body, headers });
    const logins = [];
    h.platform.fetch = async request => {
        const body = await request.json();
        if (!request.url.endsWith('/auth/login')) return Response.json({ data: { content: [{ id: '1', name: '任务' }] } });
        logins.push(body.username);
        return Response.json(body.password.endsWith('-secret') ? { data: { access_token: 'fixture' } } : { code: 500, msg: '用户名或密码错误' });
    };
    const refresh = () => h.api('/api/paas-v2/groups/refresh', { body: {} });
    try {
        const admin = { id: 2, role: 'admin', username: 'account-admin' };
        await h.seedUser(admin);
        const headers = { Authorization: 'Bearer ' + await h.issueToken(admin) };
        const saved = { username: ' online ', password: 'online-secret' };
        assert.equal((await call('GET', undefined, headers)).status, 403);
        assert.equal((await call('PUT', saved, headers)).status, 403);
        assert.equal((await call('DELETE', undefined, headers)).status, 403);
        assert.equal((await call('PUT', { username: 'online' })).status, 400);
        assert.deepEqual((await call('GET')).data, { username: '' });

        assert.deepEqual((await call('PUT', saved)).data, { username: 'online' });
        const refused = await call('PUT', { username: 'typo', password: 'wrong' });
        assert.equal(refused.status, 502);
        assert.equal(refused.data.code, 'dayu_account');
        const read = await call('GET');
        assert.deepEqual(read.data, { username: 'online' }, 'a refused account does not replace the saved one');
        const stored = () => h.rows("SELECT config_value FROM system_configs WHERE config_key = 'dayu_account'");
        assert.equal((await stored())[0].config_value.includes('online-secret'), false);
        assert.equal(JSON.stringify(h.logs).includes('online-secret'), false);

        logins.length = 0;
        assert.equal((await refresh()).status, 200);
        assert.deepEqual((await call('DELETE')).data, { username: '' });
        assert.equal((await refresh()).status, 200);
        assert.deepEqual(logins, ['online', 'deployed']);
        await h.run("INSERT INTO system_configs(config_key, config_value) VALUES ('dayu_account', ?)", JSON.stringify({ username: 'x', __encryptedSecrets: 'v1.a.b.c' }));
        const broken = await refresh();
        assert.equal(broken.status, 409);
        assert.match(broken.data.error, /重新填写/);
        assert.deepEqual((await call('GET')).data, { username: '', unreadable: true });
        assert.equal((await call('DELETE')).status, 200);
        assert.equal((await refresh()).status, 200, 'clearing an unreadable account returns to the deployed one');
    } finally { await h.dispose(); }
});
