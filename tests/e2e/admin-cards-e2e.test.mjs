import assert from 'node:assert/strict';
import test from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';

test('an administrator makes and manages only their own cards and reuses only granted free logins', async () => {
    const h = await createProductionHarness();
    try {
        const sign = async (id, role) => {
            const user = { id, username: `cards-${role}-${id}`, role };
            await h.seedUser(user);
            return { Authorization: `Bearer ${await h.issueToken(user)}` };
        };
        const [admin, other, teacher] = [await sign(20, 'admin'), await sign(21, 'admin'), await sign(22, 'teacher')];
        const configId = await h.seedConfig({ method: 'java', allowHttp: true });
        const granted = await h.seedCompetition({ configId, method: 'java' });
        const hidden = await h.seedCompetition({ configId, method: 'java', url: 'http://localhost:9289/DS50109' });
        await h.run(`UPDATE competitions SET class_delete_mapping = '{"enabled":true}', manual_credential_enabled = 1 WHERE id = ?`, granted);
        await h.run('INSERT INTO user_access_policies (user_id, configured) VALUES (20, 1)');
        await h.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (20, ?)', granted);
        const create = (body, headers = admin) => h.api('/api/competitions', { headers, body });
        const list = async headers => (await h.api('/api/competitions', { headers })).data;

        const plain = await create({ title: ' 校内赛 ', category: '校赛', url: 'https://example.invalid/a', ssoMethod: 'java', adminEntryEnabled: true });
        assert.equal(plain.status, 200, plain.text);
        const plainId = plain.data.id;
        const [stored] = await h.rows('SELECT * FROM competitions WHERE id = ?', plainId);
        assert.deepEqual([stored.title, stored.category, stored.created_by, stored.sso_method, stored.admin_entry_enabled], ['校内赛', '校赛', 20, null, 0]);
        assert.deepEqual((await list(admin)).map(card => [card.id, card.ownCard]), [[plainId, 1], [granted, 0]]);
        assert.deepEqual(await list(other), []);
        assert.ok((await list()).some(card => card.id === plainId), 'the super administrator sees it');

        assert.equal((await create({ title: 'x', url: 'javascript:alert(1)' })).status, 400);
        assert.equal((await create({ title: 'x', url: 'https://example.invalid', customIcon: 'data:text/html;base64,AA==' })).status, 400);
        assert.equal((await create({ title: '', url: 'https://example.invalid' })).status, 400);
        assert.equal((await create({ title: 'x', sourceId: hidden })).status, 403);
        assert.equal((await create({ title: 'x', sourceId: plainId })).status, 400);
        assert.equal((await create({ title: 'x', url: 'https://example.invalid' }, teacher)).status, 403);

        const copy = await create({ title: '免密校赛', category: '校赛', sourceId: granted, url: 'https://elsewhere.invalid' });
        assert.equal(copy.status, 200, copy.text);
        const [reused] = await h.rows('SELECT * FROM competitions WHERE id = ?', copy.data.id);
        assert.deepEqual([reused.url, reused.sso_method, reused.sso_config_id, reused.source_competition_id], ['http://localhost:9289/DS50108', 'java', configId, granted]);
        assert.deepEqual([reused.class_delete_mapping, reused.manual_credential_enabled], [null, 0], 'class deletion stays with the original card');

        const send = (method, id, headers, body) => h.api(`/api/competitions/${id}`, { method, headers, body });
        assert.equal((await send('PUT', granted, admin, { title: 'x' })).status, 403);
        assert.equal((await send('PUT', plainId, other, { title: 'x', url: 'https://example.invalid' })).status, 403);
        assert.equal((await send('DELETE', granted, admin)).status, 403);
        assert.equal((await send('PUT', plainId, admin, { title: '校内赛二', url: 'https://example.invalid/b' })).status, 200);
        assert.equal((await send('PUT', copy.data.id, admin, { title: '改名', url: 'https://elsewhere.invalid' })).status, 200);
        assert.deepEqual((await h.rows('SELECT title, url FROM competitions WHERE created_by = 20 ORDER BY id')), [
            { title: '校内赛二', url: 'https://example.invalid/b' }, { title: '改名', url: 'http://localhost:9289/DS50108' }]);

        // A plain link to a platform address opens no free login, whether launched or used for an event.
        const [{ url: hiddenUrl }] = await h.rows('SELECT url FROM competitions WHERE id = ?', hidden);
        const bait = (await create({ title: '平台地址', url: hiddenUrl })).data.id;
        const eventCards = (await h.api('/api/competition-events/cards', { headers: admin })).data.cards;
        assert.deepEqual(eventCards.map(card => card.id).sort(), [granted, copy.data.id].sort());
        assert.notEqual((await h.api('/api/sso/execute', { headers: admin, body: { competitionId: bait, method: 'java', configId } })).status, 200);
        assert.equal(h.platform.state.requests.length, 0);
        assert.equal((await send('DELETE', bait, admin)).status, 200);

        // The copy follows its original to another address, and closes if the two differ.
        const [original] = (await list()).filter(card => card.id === granted);
        const moved = 'http://localhost:9289/DS50110';
        const edited = await h.api(`/api/competitions/${granted}`, { method: 'PUT', body: { ...original, url: moved, classDeleteMapping: null, manualCredentialEnabled: false } });
        assert.equal(edited.status, 200, edited.text);
        assert.equal((await h.rows('SELECT url FROM competitions WHERE id = ?', copy.data.id))[0].url, moved);

        // Their users lose the copy together with the administrator's right to the original.
        await h.run('INSERT INTO user_access_policies (user_id, configured) VALUES (22, 1)');
        await h.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (22, ?)', copy.data.id);
        const enter = () => h.api(`/api/competitions/${copy.data.id}/complete`, { headers: teacher, body: {} });
        assert.equal((await enter()).status, 200);
        await h.run('UPDATE competitions SET url = ? WHERE id = ?', hiddenUrl, granted);
        assert.equal((await enter()).status, 403);
        await h.run('UPDATE competitions SET url = ? WHERE id = ?', moved, granted);
        assert.equal((await send('PUT', copy.data.id, admin, { title: '改名' })).status, 200);
        await h.run('DELETE FROM user_permissions WHERE user_id = 20 AND competition_id = ?', granted);
        assert.equal((await enter()).status, 403);
        await h.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (20, ?)', granted);
        assert.equal((await enter()).status, 200);
        await h.run('DELETE FROM competitions WHERE id = ?', granted);
        assert.equal((await enter()).status, 403);

        assert.equal((await send('DELETE', copy.data.id, admin)).status, 200);
        assert.equal((await h.rows('SELECT * FROM user_permissions WHERE competition_id = ?', copy.data.id)).length, 0);
    } finally { await h.dispose(); }
});
