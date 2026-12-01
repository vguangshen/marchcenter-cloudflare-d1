import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createProductionHarness } from './helpers/productionHarness.mjs';

const API = '/api/support-chat';
const OFFLINE = /当前人工客服不在线/;
let harness;
const headers = {};

before(async () => {
    harness = await createProductionHarness();
    for (const [id, role] of [[80, 'student'], [81, 'student'], [82, 'super_admin']]) {
        const user = { id, username: `presence-${id}`, role };
        await harness.seedUser(user);
        headers[id] = { Authorization: `Bearer ${await harness.issueToken(user)}` };
    }
});
after(async () => { await harness?.dispose(); });

const setStaffSeen = value => harness.run("UPDATE users SET last_seen_at = ?, last_login_at = ? WHERE role = 'super_admin'", value, value);

async function staffMessages(conversationId, afterId = 0) {
    for (let attempt = 0; attempt < 50; attempt++) {
        const rows = await harness.rows("SELECT body FROM support_chat_messages WHERE conversation_id = ? AND id > ? AND author_role = 'staff' ORDER BY id", conversationId, afterId);
        if (rows.length) return rows.map(row => row.body);
        await delay(35);
    }
    return [];
}

test('asking for a human while no super administrator is online says so and invites more details', async () => {
    await setStaffSeen('2000-01-01 00:00:00');
    const result = await harness.api(`${API}/automation`, { method: 'PATCH', headers: headers[80], body: { humanRequested: true } });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.data.conversation.humanRequested, true);
    assert.equal(result.data.conversation.staffOnline, false);
    const bodies = await staffMessages(result.data.conversation.id);
    assert.equal(bodies.length, 1);
    assert.match(bodies[0], OFFLINE);
    assert.match(bodies[0], /补充/);
});

test('the automatic handoff notice follows the same presence rule', async () => {
    await setStaffSeen('2000-01-01 00:00:00');
    const offline = await harness.api(`${API}/messages`, { headers: headers[81], body: { body: '请转人工客服' } });
    assert.equal(offline.status, 201, offline.text);
    const [offlineNotice] = await staffMessages(offline.data.conversation.id, offline.data.message.id);
    assert.match(offlineNotice, OFFLINE);

    // Back online: a fresh handoff is a plain "please wait".
    await setStaffSeen(new Date().toISOString().slice(0, 19).replace('T', ' '));
    await harness.api(`${API}/automation`, { method: 'PATCH', headers: headers[81], body: { humanRequested: false } });
    const online = await harness.api(`${API}/messages`, { headers: headers[81], body: { body: '请转人工客服' } });
    const [onlineNotice] = await staffMessages(online.data.conversation.id, online.data.message.id);
    assert.match(onlineNotice, /已转接人工客服，请稍候/);
    assert.doesNotMatch(onlineNotice, OFFLINE);
    const thread = await harness.api(`${API}/conversations/${online.data.conversation.id}`, { headers: headers[81] });
    assert.equal(thread.data.conversation.staffOnline, true);
});
