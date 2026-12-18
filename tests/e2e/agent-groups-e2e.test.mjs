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
        assert.equal((await move({ groupId: null, flags: [flag], cards: [id] })).data.moved, 2);
        assert.equal((await list()).entries[0].groupId, 1);
        assert.equal((await h.api('/api/competitions')).data[0].agentGroupId, null);
    } finally { await h.dispose(); }
});
