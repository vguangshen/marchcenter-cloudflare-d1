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
