import assert from 'node:assert/strict';
import { constants, createHash, generateKeyPairSync, privateDecrypt, randomUUID } from 'node:crypto';
import test, { after, before, beforeEach } from 'node:test';
import { createProductionHarness, officialConfig } from './helpers/productionHarness.mjs';
import { buildCiphertext } from '../../server/utils/officialCompat/ticketCodec.js';

const API = '/api/competition-events';
const SSO = '/api/sso/execute';
const PLATFORM_URL = 'http://localhost:9289/DS50108';
const CLASS_NAME = '模拟竞赛专用班级';
const accounts = {
    admin: { id: 11, username: 'event-admin', role: 'admin' },
    otherAdmin: { id: 12, username: 'event-other-admin', role: 'admin' },
    teacher: { id: 13, username: 'event-teacher', role: 'teacher' },
    otherTeacher: { id: 14, username: 'event-other-teacher', role: 'teacher' },
    disabledTeacher: { id: 15, username: 'event-disabled-teacher', role: 'teacher' },
    student: { id: 16, username: 'event-student', role: 'student' },
    peerTeacher: { id: 17, username: 'event-peer-teacher', role: 'teacher' }
};
// Administrators only invite teachers they created: the event teachers belong
// to the first administrator's group and the peer teacher to the second's.
const TEACHER_GROUPS = [[13, 11], [14, 11], [15, 11], [17, 12]];
const headers = { anonymous: { Authorization: '' } };
let harness;

before(async () => {
    harness = await createProductionHarness();
    for (const [key, account] of Object.entries(accounts)) {
        await harness.seedUser(account);
        headers[key] = { Authorization: `Bearer ${await harness.issueToken(account)}` };
    }
    await harness.run('UPDATE users SET is_disabled = 1 WHERE id = ?', accounts.disabledTeacher.id);
    for (const [teacherId, adminId] of TEACHER_GROUPS) {
        const teacher = Object.values(accounts).find(item => item.id === teacherId);
        await harness.run('INSERT INTO classes (name, teacher_user_id, created_by) VALUES (?, ?, ?)', teacher.username, teacherId, adminId);
        await harness.run('UPDATE users SET class_id = (SELECT id FROM classes WHERE teacher_user_id = ?) WHERE id = ?', teacherId, teacherId);
    }
});
beforeEach(async () => { await harness.reset(); });
after(async () => { await harness?.dispose(); });

function call(actor, path, body, options) {
    return harness.api(path, { headers: headers[actor], body, ...options });
}

// Administrators only use cards a super administrator granted them, so every
// card in these scenarios is granted to both event-managing administrators.
async function grantManagers(competitionId) {
    for (const account of [accounts.admin, accounts.otherAdmin]) {
        await harness.run(`INSERT INTO user_access_policies (user_id, configured) VALUES (?, 1)
            ON CONFLICT(user_id) DO UPDATE SET configured = 1`, account.id);
        await harness.run('INSERT OR IGNORE INTO user_permissions (user_id, competition_id) VALUES (?, ?)', account.id, competitionId);
    }
    return competitionId;
}

async function seedCard(options) {
    return grantManagers(await harness.seedCompetition(options));
}

async function cardFor(method = 'java', { url = PLATFORM_URL, classType = 1 } = {}) {
    const configId = await harness.seedConfig(officialConfig(method, { classType, officialBaseUrl: url }));
    return seedCard({ configId, method, url, classType });
}

test('an administrator only opens competitions on cards a super administrator granted', async () => {
    await harness.run('DELETE FROM user_permissions WHERE user_id = ?', accounts.admin.id);
    const configId = await harness.seedConfig(officialConfig('java', { officialBaseUrl: PLATFORM_URL }));
    const card = await harness.seedCompetition({ configId, method: 'java', url: PLATFORM_URL });

    const before = await call('admin', `${API}/cards`);
    assert.equal(before.status, 200, before.text);
    assert.deepEqual(before.data.cards, []);
    const denied = await call('admin', API, eventInput(card));
    assert.equal(denied.status, 403, denied.text);
    assert.deepEqual(harness.platform.state.requests, [], 'an ungranted card must not reach the platform');

    const granted = await harness.api(`/api/users/${accounts.admin.id}/permissions`, {
        method: 'PATCH', body: { permissions: [card], timeRules: {} }
    });
    assert.equal(granted.status, 200, granted.text);
    assert.deepEqual((await call('admin', `${API}/cards`)).data.cards.map(item => item.id), [card]);
    await openEvent('admin', card);
});

// Platform account names carry Chinese titles as pinyin initials; legacy races kept the Chinese.
const PINYIN = { 校内模拟赛: 'xnmns', 技能榜: 'jnb', 智能体联赛: 'zntls' };
function expectedName(event, username, role = 'XS', title = '校内模拟赛', { legacy = false } = {}) {
    return [role, username, legacy ? title : PINYIN[title], event.id.replaceAll('-', '').slice(0, 12)].join('-');
}

function eventInput(competitionId, teacherIds = [accounts.teacher.id], title = '校内模拟赛') {
    return { competitionId, teacherIds, title, className: CLASS_NAME, durationHours: 1, requestId: randomUUID() };
}

async function openEvent(actor, competitionId, teacherIds = [accounts.teacher.id], title = '校内模拟赛') {
    const response = await call(actor, API, eventInput(competitionId, teacherIds, title));
    assert.equal(response.status, 201, response.text);
    assert.equal(response.data.event.status, 'open', response.text);
    return response.data.event;
}

async function events(actor, pathname) {
    const response = await call(actor, `${API}${pathname}`);
    assert.equal(response.status, 200, response.text);
    return response.data.events;
}

function launch(actor, competitionId, competitionEventId, extras = {}) {
    return call(actor, SSO, { competitionId, competitionEventId, ...extras });
}

async function cardSelections(actor) {
    const response = await call(actor, `${API}/cards`);
    assert.equal(response.status, 200, response.text);
    return new Map(response.data.cards.map(card => [card.id, card.ssoSelection]));
}

async function netProfile(name, soapUsername, options = {}) {
    const id = await harness.seedConfig(officialConfig('net', { soapUsername, ...options }), { name });
    return { id, name, method: 'net' };
}

test('competition events are limited to management roles and inactive or non-teacher recipients are rejected atomically', async () => {
    const card = await cardFor();
    const direct = await seedCard({ configId: null, method: 'direct', url: PLATFORM_URL });
    const agent = await seedCard({ configId: null, method: 'paasV2', url: PLATFORM_URL });
    const input = eventInput(card);
    assert.equal((await call('anonymous', API, input)).status, 401);
    for (const actor of ['teacher', 'student']) {
        assert.equal((await call(actor, API, input)).status, 403);
        for (const path of ['/manage', '/cards', '/teachers']) {
            assert.equal((await call(actor, `${API}${path}`)).status, 403);
        }
    }
    assert.equal((await call('student', `${API}/mine`)).status, 403);
    assert.equal((await call('admin', `${API}/mine`)).status, 403);

    const available = await call('admin', `${API}/cards`);
    assert.equal(available.status, 200, available.text);
    assert.deepEqual(available.data.cards.map(item => item.id), [card]);
    const directory = await call('admin', `${API}/teachers`);
    assert.equal(directory.status, 200, directory.text);
    assert.deepEqual(new Set(directory.data.teachers.map(item => item.id)), new Set([accounts.teacher.id, accounts.otherTeacher.id]));

    for (const invalidId of [accounts.disabledTeacher.id, accounts.student.id, accounts.admin.id]) {
        const failed = await call('admin', API, { ...input, teacherIds: [accounts.teacher.id, invalidId] });
        assert.equal(failed.status, 400, failed.text);
    }
    assert.equal((await call('admin', API, { ...input, teacherIds: [accounts.teacher.id, accounts.teacher.id] })).status, 400);
    assert.equal((await call('admin', API, { ...input, className: '  ' })).status, 400);
    for (const excludedCard of [direct, agent]) {
        assert.equal((await call('admin', API, { ...input, competitionId: excludedCard })).status, 400);
    }
    assert.deepEqual(await events('admin', '/manage'), []);
    assert.deepEqual(harness.platform.state.requests, [], 'invalid requests must not contact the platform');

    const managed = await openEvent('admin', card, [accounts.teacher.id, accounts.otherTeacher.id]);
    const anotherCard = await cardFor('java', { url: `${PLATFORM_URL}-other` });
    const superCard = await cardFor('java', { url: `${PLATFORM_URL}-super` });
    // The second administrator cannot invite the first administrator's teachers.
    const foreignInvite = await call('otherAdmin', API, eventInput(anotherCard, [accounts.otherTeacher.id], '另一场比赛'));
    assert.equal(foreignInvite.status, 400, foreignInvite.text);
    assert.deepEqual((await call('otherAdmin', `${API}/teachers`)).data.teachers.map(item => item.id), [accounts.peerTeacher.id]);
    const another = await openEvent('otherAdmin', anotherCard, [accounts.peerTeacher.id], '另一场比赛');
    const superEvent = await openEvent('superAdmin', superCard, [accounts.teacher.id], '超级管理员发起');
    assert.equal(managed.teacherCount, 2);
    assert.equal(managed.className, CLASS_NAME);
    assert.equal(managed.platformClassName, expectedName(managed, accounts.admin.username, 'BJ'));
    assert.equal(managed.teacherAccountName, expectedName(managed, accounts.admin.username, 'JS'));
    assert.equal(managed.canEnterTeacher, true);
    assert.equal(managed.canRetry, false);
    assert.deepEqual(new Set(managed.teacherNames), new Set([accounts.teacher.username, accounts.otherTeacher.username]));
    assert.deepEqual((await events('admin', '/manage')).map(item => item.id), [managed.id]);
    assert.deepEqual((await events('otherAdmin', '/manage')).map(item => item.id), [another.id]);
    const superVisible = await events('superAdmin', '/manage');
    assert.deepEqual(new Set(superVisible.map(item => item.id)), new Set([managed.id, another.id, superEvent.id]));
    assert.equal(superVisible.find(item => item.id === managed.id).canEnterTeacher, false);
    assert.equal(superVisible.find(item => item.id === superEvent.id).canEnterTeacher, true);
    assert.equal((await call('otherAdmin', `${API}/${managed.id}/close`, {})).status, 404);
    assert.notEqual(managed.platformClassName, another.platformClassName);
    assert.notEqual(managed.teacherAccountName, another.teacherAccountName);
    assert.deepEqual(await harness.rows('SELECT * FROM user_platform_account_status'), []);
});

test('only selected teachers see, acknowledge and enter an event, using its configured card', async () => {
    const card = await cardFor();
    const otherCard = await cardFor('java', { url: 'http://localhost:9289/another-entry' });
    const event = await openEvent('admin', card);
    const otherEvent = await openEvent('admin', otherCard, [accounts.otherTeacher.id]);
    const [notice] = await events('teacher', '/mine');
    assert.equal(notice.id, event.id);
    assert.equal(notice.title, event.title);
    assert.equal(notice.className, event.className);
    assert.equal(notice.competitionId, card);
    assert.equal(notice.seenAt, null);
    assert.equal(notice.enteredAt, null);
    assert.equal('teacherNames' in notice, false);
    assert.equal('teacherAccountName' in notice, false);
    assert.doesNotMatch(JSON.stringify(notice), /localhost|teacherAccountName|PASSWORD_E2E|PLATFORM_TOKEN_/);
    assert.deepEqual((await events('otherTeacher', '/mine')).map(item => item.id), [otherEvent.id]);
    assert.equal((await call('otherTeacher', `${API}/${event.id}/seen`, {})).status, 404);
    assert.equal((await launch('otherTeacher', card, event.id)).status, 404);
    assert.equal((await launch('student', card, event.id)).status, 404);
    assert.equal((await launch('teacher', otherCard, event.id)).status, 404);
    assert.equal((await launch('teacher', card, otherEvent.id)).status, 404);

    const list = await call('teacher', '/api/competitions');
    assert.equal(list.status, 200, list.text);
    assert.ok(!list.data.some(item => item.id === card), 'the invitation does not grant ordinary workbench access');
    const ordinary = await call('teacher', SSO, { competitionId: card, context: { loginRole: 'student' } });
    assert.equal(ordinary.status, 403, ordinary.text);

    const seen = await call('teacher', `${API}/${event.id}/seen`, {});
    assert.equal(seen.status, 200, seen.text);
    const [afterSeen] = await events('teacher', '/mine');
    assert.ok(afterSeen.seenAt);
    assert.equal(afterSeen.enteredAt, null);
    assert.equal((await call('teacher', `${API}/${event.id}/seen`, {})).status, 200);
    assert.equal((await events('teacher', '/mine'))[0].seenAt, afterSeen.seenAt);

    const entered = await launch('teacher', card, event.id);
    assert.equal(entered.status, 200, entered.text);
    assert.equal(new URL(entered.data.redirectUrl).pathname, '/DS50108/open/enterIndex');
    const [afterEntry] = await events('teacher', '/mine');
    assert.equal(afterEntry.seenAt, afterSeen.seenAt);
    assert.ok(Date.parse(afterEntry.enteredAt) >= Date.parse(afterEntry.createdAt));
    assert.equal((await events('otherTeacher', '/mine'))[0].enteredAt, null);
    assert.deepEqual(await harness.rows('SELECT * FROM user_platform_account_status'), []);
});

test('a bound card uses the same system profile as its ordinary free-login entry', async () => {
    const original = await netProfile('卡片原有配置', 'original-contest-credential');
    const current = await netProfile('当前系统免密配置', 'current-contest-credential');
    const card = await seedCard({ configId: original.id, method: 'net', url: PLATFORM_URL, classType: 3 });

    const selection = (await cardSelections('admin')).get(card);
    assert.deepEqual(selection, { mode: 'auto', profile: current });
    assert.doesNotMatch(JSON.stringify(selection), /contest-credential|SOAP_PASSWORD_E2E|localhost/);
    const forged = await call('admin', API, { ...eventInput(card), ssoConfigId: original.id });
    assert.ok([400, 409].includes(forged.status), forged.text);
    assert.deepEqual(harness.platform.state.requests, []);

    const event = await openEvent('admin', card);
    assert.deepEqual(event.ssoConfiguration, current);
    assert.ok(harness.platform.state.requests.length > 0);
    assert.ok(harness.platform.state.requests.every(request => /<Uname>current-contest-credential<\/Uname>/.test(request.body)));
    assert.equal((await launch('admin', card, event.id)).status, 200);
    assert.equal((await launch('teacher', card, event.id)).status, 200);

    // Like the card's own entry, the event follows later system configuration changes.
    const replacement = await netProfile('更新后的系统免密配置', 'replacement-contest-credential');
    assert.deepEqual((await events('admin', '/manage'))[0].ssoConfiguration, replacement);
    assert.equal((await events('admin', '/manage'))[0].status, 'open');
    assert.equal((await launch('teacher', card, event.id)).status, 200);
});

test('a method-only card uses the newest system profile of that method through preparation retry', async () => {
    await netProfile('原免密配置', 'original-contest-credential');
    const card = await seedCard({ configId: null, method: 'net', url: PLATFORM_URL, classType: 3 });
    const selected = await netProfile('当前免密配置', 'selected-contest-credential');
    const canary = await netProfile('仅诊断配置', 'canary-contest-credential', { canaryOnly: true });
    assert.deepEqual((await cardSelections('admin')).get(card), { mode: 'auto', profile: selected });
    const rejected = await call('admin', API, { ...eventInput(card), ssoConfigId: canary.id });
    assert.ok([400, 409].includes(rejected.status), rejected.text);
    assert.deepEqual(harness.platform.state.requests, []);

    harness.platform.queueSoap('AddTeacher', { code: 10010, succ: false, message: 'test preparation failure', data: [] });
    const initialFailure = await call('admin', API, eventInput(card));
    assert.equal(initialFailure.status, 502, initialFailure.text);
    const [failed] = await events('admin', '/manage');
    assert.equal(failed.status, 'failed');
    assert.deepEqual(failed.ssoConfiguration, selected);
    assert.ok(harness.platform.state.requests.every(request => /<Uname>selected-contest-credential<\/Uname>/.test(request.body)));

    const latest = await netProfile('后来加入的同类配置', 'latest-contest-credential');
    const before = harness.platform.state.requests.length;
    const retry = await call('admin', `${API}/${failed.id}/prepare`, {});
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.data.event.status, 'open');
    assert.equal(retry.data.event.platformClassName, failed.platformClassName);
    assert.deepEqual(retry.data.event.ssoConfiguration, latest);
    const retryRequests = harness.platform.state.requests.slice(before);
    assert.ok(retryRequests.length > 0);
    assert.ok(retryRequests.every(request => /<Uname>latest-contest-credential<\/Uname>/.test(request.body)));
    assert.equal((await launch('teacher', card, failed.id)).status, 200);
});

test('a failed competition created before profile pinning retries through its card entry configuration', async () => {
    const bound = await netProfile('原卡片免密配置', 'legacy-contest-credential');
    await netProfile('后来添加的同类配置', 'current-contest-credential');
    const card = await seedCard({ configId: bound.id, method: 'net', url: PLATFORM_URL, classType: 3 });
    const eventId = randomUUID();
    const now = Date.now();
    // The original schema fingerprint recorded the card and only filled fallback fields for cards without a method.
    const legacyBinding = createHash('sha256')
        .update(JSON.stringify([PLATFORM_URL, 'net', bound.id, 3, null, null])).digest('hex');
    await harness.run(`INSERT INTO competition_events (id, competition_id, card_binding, title, class_name,
        duration_hours, created_by, created_at, expires_at, preparation_failed_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        eventId, card, legacyBinding, '先前创建失败的竞赛', CLASS_NAME, accounts.admin.id, now, now + 3_600_000, now);
    await harness.run('INSERT INTO competition_event_teachers (event_id, teacher_id) VALUES (?, ?)', eventId, accounts.teacher.id);
    assert.equal((await events('admin', '/manage'))[0].canRetry, true);
    assert.deepEqual(await events('teacher', '/mine'), []);

    const retry = await call('admin', `${API}/${eventId}/prepare`, {});
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.data.event.status, 'open');
    assert.equal(retry.data.event.id, eventId);
    const legacySuffix = eventId.replaceAll('-', '').slice(0, 22);
    assert.equal(retry.data.event.platformClassName, `evc${legacySuffix}`);
    assert.equal(retry.data.event.teacherAccountName, `evt${legacySuffix}`);
    assert.ok(harness.platform.state.requests.length > 0);
    assert.ok(harness.platform.state.requests.every(request => /<Uname>current-contest-credential<\/Uname>/.test(request.body)));
    const legacyStudent = createHash('sha256').update(JSON.stringify([eventId, accounts.teacher.id])).digest('hex').slice(0, 22);
    assert.ok(harness.platform.state.students.has(`evs${legacyStudent}`));
    assert.equal((await launch('teacher', card, eventId)).status, 200);
});

test('unbound cards use exact project associations and cannot send platform credentials to an unapproved sibling URL', async () => {
    const net = await netProfile('已关联的 .NET 配置', 'approved-contest-credential');
    await seedCard({ configId: net.id, method: 'net', url: PLATFORM_URL });
    const sameProject = await seedCard({ configId: null, method: null, url: PLATFORM_URL });
    const siblingUrl = `${PLATFORM_URL}/not-approved`;
    const sibling = await seedCard({ configId: null, method: null, url: siblingUrl });

    let selections = await cardSelections('admin');
    assert.deepEqual(selections.get(sameProject), { mode: 'auto', profile: net });
    assert.equal(selections.has(sibling), false);
    const rejected = await call('admin', API, { ...eventInput(sibling), ssoConfigId: net.id });
    assert.ok([400, 403, 409].includes(rejected.status), rejected.text);
    assert.deepEqual(harness.platform.state.requests, []);
    assert.deepEqual(await events('admin', '/manage'), []);

    const java = {
        id: await harness.seedConfig(officialConfig('java'), { name: '已关联的 Java 配置' }),
        name: '已关联的 Java 配置',
        method: 'java'
    };
    await seedCard({ configId: java.id, method: 'java', url: PLATFORM_URL });
    selections = await cardSelections('admin');
    assert.equal(selections.get(sameProject).mode, 'manual');
    assert.deepEqual(new Set(selections.get(sameProject).profiles.map(profile => profile.id)), new Set([net.id, java.id]));
    const recognized = await call('admin', API, { ...eventInput(sameProject), ssoConfigId: java.id });
    assert.equal(recognized.status, 201, recognized.text);
    assert.deepEqual(recognized.data.event.ssoConfiguration, java);
    const launchResponse = await launch('teacher', sameProject, recognized.data.event.id);
    assert.equal(launchResponse.status, 200, launchResponse.text);
    assert.equal(new URL(launchResponse.data.redirectUrl).pathname, '/DS50108/open/enterIndex');
    assert.ok(harness.platform.state.requests.every(request => request.path.startsWith('/DS50108/open/')));

    const superSelection = (await cardSelections('superAdmin')).get(sibling);
    assert.equal(superSelection.mode, 'manual');
    assert.ok(superSelection.profiles.some(profile => profile.id === net.id));
    const firstSiblingRequest = harness.platform.state.requests.length;
    const reviewed = await call('superAdmin', API, { ...eventInput(sibling, [accounts.otherTeacher.id]), ssoConfigId: net.id });
    assert.equal(reviewed.status, 201, reviewed.text);
    assert.deepEqual(reviewed.data.event.ssoConfiguration, net);
    const siblingRequests = harness.platform.state.requests.slice(firstSiblingRequest);
    assert.ok(siblingRequests.length > 0);
    assert.ok(siblingRequests.every(request => request.path.startsWith('/DS50108/not-approved/')));
});

test('closing, expiring or removing teacher eligibility revokes event entry', async () => {
    const card = await cardFor();
    const closed = await openEvent('admin', card);
    const close = await call('superAdmin', `${API}/${closed.id}/close`, {});
    assert.equal(close.status, 200, close.text);
    assert.equal(close.data.event.status, 'closed');
    const expired = await openEvent('admin', card);
    const now = Date.now();
    await harness.run('UPDATE competition_events SET created_at = ?, expires_at = ? WHERE id = ?', now - 5000, now - 1000, expired.id);
    const remains = await openEvent('admin', card);

    assert.deepEqual((await events('teacher', '/mine')).map(item => item.id), [remains.id]);
    for (const inactive of [closed, expired]) {
        assert.equal((await launch('teacher', card, inactive.id)).status, 404);
        assert.equal((await launch('admin', card, inactive.id)).status, 404);
        assert.equal((await call('teacher', `${API}/${inactive.id}/seen`, {})).status, 404);
    }
    const inactive = (await events('admin', '/manage')).find(item => item.id === expired.id);
    assert.equal(inactive.status, 'expired');
    await harness.run('UPDATE competitions SET unlock_time = ? WHERE id = ?', new Date(now + 60000).toISOString(), card);
    const outsideWindow = await launch('teacher', card, remains.id);
    assert.equal(outsideWindow.status, 403, outsideWindow.text);
    await harness.run('UPDATE competitions SET unlock_time = NULL WHERE id = ?', card);

    await harness.run('UPDATE users SET role = ? WHERE id = ?', 'student', accounts.teacher.id);
    try {
        const revoked = await launch('teacher', card, remains.id);
        assert.equal(revoked.status, 404, revoked.text);
    } finally {
        await harness.run('UPDATE users SET role = ? WHERE id = ?', 'teacher', accounts.teacher.id);
    }
});

test('the publisher enters the dedicated Java teacher account and each invited teacher enters its own student in that class', async () => {
    const card = await cardFor('java', { classType: 3 });
    const event = await openEvent('admin', card, [accounts.teacher.id, accounts.otherTeacher.id]);
    const provisioning = harness.platform.state.requests.slice();
    const preparedStudents = provisioning.filter(item => item.operationName === 'getUserName');
    assert.ok(preparedStudents.length, 'Java must attach a participant to establish the remote class before publish');
    const classNames = new Set(preparedStudents.map(item => item.body.className));
    assert.deepEqual(classNames, new Set([event.platformClassName]));
    assert.deepEqual(new Set(preparedStudents.map(item => item.body.teacherUserName)), new Set([event.teacherAccountName]));
    assert.deepEqual(new Set(preparedStudents.map(item => item.body.classMode)), new Set(['3']));
    assert.ok(provisioning.some(item => item.operationName === 'getLoginTeacherName' && item.body.u === event.teacherAccountName));
    assert.notEqual(event.teacherAccountName, `mc${accounts.admin.username}`);

    for (const actor of ['otherAdmin', 'superAdmin', 'student']) {
        assert.ok([403, 404].includes((await launch(actor, card, event.id)).status));
    }
    const ordinarySuperEntry = await call('superAdmin', SSO, {
        competitionId: card,
        context: { loginRole: 'teacher', loginName: event.teacherAccountName }
    });
    assert.equal(ordinarySuperEntry.status, 403, ordinarySuperEntry.text);
    assert.equal(harness.platform.state.requests.length, provisioning.length);
    const teacherEntry = await launch('admin', card, event.id, {
        context: { loginRole: 'student', accountName: 'forged-account', className: 'forged-class' }
    });
    assert.equal(teacherEntry.status, 200, teacherEntry.text);
    const teacherUrl = new URL(teacherEntry.data.redirectUrl);
    assert.equal(teacherUrl.pathname, '/DS50108/open/teacherIndex');
    assert.equal(teacherUrl.searchParams.get('className'), event.platformClassName);
    assert.equal(teacherUrl.searchParams.get('classMode'), '3');
    assert.equal((await events('teacher', '/mine'))[0].enteredAt, null);

    const response = await call('teacher', `${SSO}/stream`, {
        competitionId: card, competitionEventId: event.id,
        context: { loginRole: 'teacher', studentIndex: 2, loginName: 'forged-account', className: 'forged-class' }
    });
    assert.equal(response.status, 200, response.text);
    const result = response.text.match(/^event: result\r?\ndata: (.+)$/m)?.[1];
    assert.ok(result, response.text);
    const studentEntry = JSON.parse(result).data;
    assert.equal(studentEntry.success, true);
    assert.equal(new URL(studentEntry.redirectUrl).pathname, '/DS50108/open/enterIndex');
    const otherEntry = await launch('otherTeacher', card, event.id);
    assert.equal(otherEntry.status, 200, otherEntry.text);
    const launches = harness.platform.state.requests.slice(provisioning.length);
    assert.deepEqual(launches.filter(item => item.operationName === 'getLoginTeacherName').map(item => item.body.u),
        [event.teacherAccountName]);
    const studentTickets = launches.filter(item => ['trainingExamPaper', 'trainingExamPaperV2'].includes(item.operationName));
    assert.equal(studentTickets.length, 2);
    // Flag 1, the ordinary entry's setting, would erase the answers of a returning contestant.
    assert.deepEqual(studentTickets.map(ticket => ticket.body.flag), ['2', '2']);
    assert.deepEqual(studentTickets.map(ticket => ticket.body.u), [
        expectedName(event, accounts.teacher.username), expectedName(event, accounts.otherTeacher.username)
    ]);
    const synchronized = [...preparedStudents, ...launches.filter(item => item.operationName === 'getUserName')];
    assert.deepEqual(new Set(studentTickets.map(item => item.body.u)), new Set(synchronized.map(item => item.body.u)));
    assert.ok(synchronized.every(item => item.body.className === event.platformClassName
        && item.body.teacherUserName === event.teacherAccountName && item.body.classMode === '3'));
    assert.doesNotMatch(JSON.stringify(launches), /forged-account|forged-class/);
    assert.ok((await events('teacher', '/mine'))[0].enteredAt);
    assert.ok((await events('otherTeacher', '/mine'))[0].enteredAt);
    assert.deepEqual(await harness.rows('SELECT * FROM user_platform_account_status'), []);
});

test('replacing the card entry disables existing invitations', async () => {
    const card = await cardFor();
    const event = await openEvent('admin', card);
    const requestCount = harness.platform.state.requests.length;
    await harness.run('UPDATE competitions SET url = ? WHERE id = ?', 'http://localhost:9289/replaced-entry', card);
    assert.deepEqual(await events('teacher', '/mine'), []);
    assert.equal((await launch('teacher', card, event.id)).status, 404);
    const [managed] = await events('admin', '/manage');
    assert.equal(managed.status, 'inactive');
    assert.doesNotMatch(JSON.stringify(managed), /replaced-entry|card_binding/);
    assert.equal(harness.platform.state.requests.length, requestCount);
});

test('a SOAP contest creates a dedicated group and binds its teacher and roster to the same group', async () => {
    const card = await cardFor('net', { classType: 3 });
    const event = await openEvent('admin', card, [accounts.teacher.id, accounts.otherTeacher.id]);
    const requests = harness.platform.state.requests.slice();
    const groupID = harness.platform.state.groups.get(event.platformClassName);
    assert.ok(groupID);
    assert.equal(harness.platform.state.groups.size, 1);
    assert.equal(requests.filter(item => item.operationName === 'AddMegagameGroup').length, 1);
    const teacherCreate = requests.find(item => item.operationName === 'AddTeacher');
    assert.ok(teacherCreate.body.includes(`>${groupID}<`));
    assert.ok(harness.platform.state.teachers.has(event.teacherAccountName));
    const studentCreates = requests.filter(item => item.operationName === 'AddStudent');
    assert.ok(studentCreates.length);
    assert.ok(studentCreates.every(item => item.body.includes(`>${groupID}<`)));
    const studentPassword = /<StudentBaseClass><StudentID>[^<]+<\/StudentID><Password>([^<]+)<\/Password>/g;
    const passwords = studentCreates.flatMap(item => [...item.body.matchAll(studentPassword)].map(match => match[1]));
    assert.equal(new Set(passwords).size, 2);
    assert.ok(passwords.every(password => !password.startsWith('train_123')));
    assert.deepEqual(harness.platform.state.students, new Set([
        expectedName(event, accounts.teacher.username), expectedName(event, accounts.otherTeacher.username)
    ]));
    const teacherEntry = await launch('admin', card, event.id);
    const studentEntry = await launch('teacher', card, event.id);
    assert.equal(teacherEntry.status, 200, teacherEntry.text);
    assert.equal(studentEntry.status, 200, studentEntry.text);
    assert.ok(new URL(teacherEntry.data.redirectUrl).searchParams.has('needTheoryScore'));
    assert.ok(!new URL(studentEntry.data.redirectUrl).searchParams.has('needTheoryScore'));
    for (const entry of [teacherEntry, studentEntry]) {
        assert.equal(new URL(entry.data.redirectUrl).searchParams.get('returnUrl'), 'http://marchcenter.local/');
    }
    assert.notEqual(teacherEntry.data.redirectUrl, studentEntry.data.redirectUrl);
    assert.deepEqual(await harness.rows('SELECT * FROM user_platform_account_status'), []);
});

test('an unconfirmed provider account blocks invitations and retry reuses the same event and class', async () => {
    const card = await cardFor('net', { classType: 3 });
    const input = eventInput(card);
    // Some vendor responses report success without confirming the requested account.
    harness.platform.queueSoap('AddTeacher', { code: 10000, succ: true, message: 'no account confirmed', data: [] });
    const rejected = await call('admin', API, input);
    assert.equal(rejected.status, 502, rejected.text);
    // The platform's own (masked) words reach the manager; the operation name does not.
    assert.match(rejected.data.error, /创建教师账号.*平台返回码 10000.*no account confirmed/);
    assert.doesNotMatch(rejected.data.error, /AddTeacher/);
    assert.equal(rejected.data.cause, 'platform_rejected');
    assert.equal(rejected.data.side, 'platform');
    assert.equal(rejected.data.platformDetail, undefined);

    const [failed] = await events('admin', '/manage');
    assert.ok(failed, 'failed provisioning must be recorded for recovery');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.canRetry, true);
    assert.equal(failed.canEnterTeacher, false);
    assert.equal(harness.platform.state.groups.size, 1);
    const groupID = harness.platform.state.groups.get(failed.platformClassName);
    assert.ok(groupID);
    assert.deepEqual(await events('teacher', '/mine'), []);
    for (const actor of ['admin', 'teacher']) {
        assert.ok([403, 404, 409].includes((await launch(actor, card, failed.id)).status));
    }
    assert.ok([403, 404].includes((await call('otherAdmin', `${API}/${failed.id}/prepare`, {})).status));

    await harness.run('UPDATE users SET username = ? WHERE id = ?', 'renamed-teacher', accounts.teacher.id);
    let retry;
    try {
        retry = await call('superAdmin', `${API}/${failed.id}/prepare`, {});
        assert.equal((await launch('teacher', card, failed.id)).status, 200);
    } finally {
        await harness.run('UPDATE users SET username = ? WHERE id = ?', accounts.teacher.username, accounts.teacher.id);
    }
    assert.ok([200, 201].includes(retry.status), retry.text);
    assert.deepEqual(harness.platform.state.students, new Set([expectedName(failed, accounts.teacher.username)]));
    const [recovered] = await events('admin', '/manage');
    assert.equal(recovered.id, failed.id);
    assert.equal(recovered.status, 'open');
    assert.equal(recovered.platformClassName, failed.platformClassName);
    assert.equal(recovered.teacherAccountName, failed.teacherAccountName);
    assert.equal(harness.platform.state.groups.get(recovered.platformClassName), groupID);
    assert.equal(harness.platform.state.groups.size, 1);
    const [notice] = await events('teacher', '/mine');
    assert.equal(notice.id, recovered.id);

    const requestCount = harness.platform.state.requests.length;
    const repeated = await call('admin', API, input);
    assert.ok([200, 201].includes(repeated.status), repeated.text);
    assert.equal(repeated.data.event.id, recovered.id);
    assert.equal((await call('admin', API, { ...input, className: '被修改的班级' })).status, 409);
    assert.equal(harness.platform.state.requests.length, requestCount, 'replayed publish must not reprovision');
    assert.equal((await events('admin', '/manage')).length, 1);
});

test('a shared platform reserves each named account for one active competition', async () => {
    const card = await cardFor();
    const sibling = await cardFor();
    const responses = await Promise.all([
        // The same teacher can only be invited by its own administrator and the super administrator.
        call('admin', API, eventInput(card)), call('superAdmin', API, eventInput(sibling))
    ]);
    assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
    const conflict = responses.find(response => response.status === 409);
    assert.match(conflict.text, /同一平台的另一场竞赛/);
    const winner = responses.find(response => response.status === 201).data.event;
    assert.equal((await events('teacher', '/mine')).length, 1);
    assert.equal((await call('superAdmin', `${API}/${winner.id}/close`, {})).status, 200);
    const next = await openEvent('admin', card);
    assert.notEqual(next.id, winner.id);
    assert.deepEqual(harness.platform.state.students, new Set([winner, next].map(e => expectedName(e, accounts.teacher.username))));
});

test('the Java student account spells a Chinese username in pinyin initials with a short hash', async () => {
    const card = await cardFor();
    const username = 'Teacher 唐';
    await harness.run('UPDATE users SET username = ? WHERE id = ?', username, accounts.teacher.id);
    try {
        const event = await openEvent('admin', card);
        const response = await launch('teacher', card, event.id);
        assert.equal(response.status, 200, response.text);
        // 唐 → t; the hash keeps two Chinese usernames with the same initials apart.
        const owner = 'Teacher_t' + createHash('sha256').update(username).digest('hex').slice(0, 4);
        assert.deepEqual(harness.platform.state.students, new Set([expectedName(event, owner)]));
        const ticket = harness.platform.state.requests.find(item => item.operationName === 'trainingExamPaper');
        assert.equal(ticket.body.u, expectedName(event, owner));
    } finally {
        await harness.run('UPDATE users SET username = ? WHERE id = ?', accounts.teacher.username, accounts.teacher.id);
    }
});

test('SOAP does not treat an existing platform account as a member of a new group', async () => {
    const card = await cardFor('net');
    harness.platform.queueSoap('IsStuExisted', { code: 10000, succ: true, data: ['existing'] });
    const response = await call('admin', API, eventInput(card));
    assert.equal(response.status, 502, response.text);
    assert.match(response.data.error, /已有同名学生账号/);
    assert.equal(response.data.cause, 'platform_rejected');
    assert.equal(response.data.side, 'platform');
    assert.equal(harness.platform.state.groups.size, 0);
    assert.deepEqual(await events('teacher', '/mine'), []);
});

// The mock platform answers HTTP 500 when a queued answer throws.
test('a platform server error during preparation names the step and side and keeps the event retryable', async () => {
    const card = await cardFor('net');
    harness.platform.queueSoap('AddTeacher', new Error('fixture platform unavailable'));
    const response = await call('admin', API, eventInput(card));
    assert.equal(response.status, 502, response.text);
    assert.match(response.data.error, /^「创建教师账号」未完成：竞赛平台服务器出错了（HTTP 500）.*不是你的网络问题/);
    assert.equal(response.data.cause, 'platform_error');
    assert.equal(response.data.side, 'platform');
    assert.equal(response.data.platformDetail, undefined);
    const [failed] = await events('admin', '/manage');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.canRetry, true);
});

test('ordinary card access cannot impersonate a contest teacher or student account', async () => {
    const card = await cardFor();
    const event = await openEvent('admin', card);
    const contestStudent = harness.platform.state.requests.find(item => item.operationName === 'getUserName').body.u;
    const reserved = await call('superAdmin', SSO, {
        competitionId: card, dryRun: true, context: { loginRole: 'student', loginName: contestStudent.toUpperCase() }
    });
    assert.equal(reserved.status, 403, reserved.text);
    await harness.run('INSERT INTO user_access_policies (user_id, configured) VALUES (?, 1)', accounts.otherTeacher.id);
    await harness.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (?, ?)', accounts.otherTeacher.id, card);
    const requestCount = harness.platform.state.requests.length;

    const forged = {
        className: event.platformClassName, teacherUserName: event.teacherAccountName,
        accountName: contestStudent, studentList: [contestStudent]
    };
    const teacherEntry = await call('otherTeacher', SSO, {
        competitionId: card, context: { ...forged, loginRole: 'teacher', loginName: event.teacherAccountName }
    });
    const studentEntry = await call('otherTeacher', SSO, {
        competitionId: card, context: { ...forged, loginRole: 'student', loginName: contestStudent }
    });
    assert.equal(teacherEntry.status, 200, teacherEntry.text);
    assert.equal(studentEntry.status, 200, studentEntry.text);
    const ordinaryClass = `mc${accounts.otherTeacher.username}`;
    const ordinaryStudent = `mcs${accounts.otherTeacher.username}1`;
    assert.equal(new URL(teacherEntry.data.redirectUrl).searchParams.get('className'), ordinaryClass);
    const requests = harness.platform.state.requests.slice(requestCount);
    assert.deepEqual(requests.filter(item => item.operationName === 'getLoginTeacherName').map(item => item.body.u), [ordinaryClass]);
    assert.deepEqual(requests.filter(item => item.operationName === 'trainingExamPaper').map(item => [item.body.u, item.body.flag]), [[ordinaryStudent, '1']]);
    const serialized = JSON.stringify(requests.map(item => item.body));
    for (const name of [event.platformClassName, event.teacherAccountName, contestStudent]) assert.ok(!serialized.includes(name));
});

test('managers track notice progress per teacher and nobody else can read it', async () => {
    const card = await cardFor();
    const event = await openEvent('admin', card, [accounts.teacher.id, accounts.otherTeacher.id]);
    const progress = async () => {
        const response = await call('admin', `${API}/${event.id}/participants`);
        assert.equal(response.status, 200, response.text);
        return response.data.participants.map(row => [row.username, row.status, Boolean(row.seenAt), Boolean(row.enteredAt)]);
    };
    assert.deepEqual(await progress(), [['event-other-teacher', 'unread', false, false], ['event-teacher', 'unread', false, false]]);
    assert.equal((await call('otherAdmin', `${API}/${event.id}/participants`)).status, 404, 'another group cannot read the roster');
    assert.equal((await call('teacher', `${API}/${event.id}/participants`)).status, 403);

    assert.equal((await call('teacher', `${API}/${event.id}/seen`, {})).status, 200);
    const entered = await launch('otherTeacher', card, event.id);
    assert.equal(entered.status, 200, entered.text);
    // Opening the entry also counts as reading the notice.
    assert.deepEqual(await progress(), [['event-other-teacher', 'issued', true, true], ['event-teacher', 'seen', true, false]]);
});

test('a class can be built ahead of a scheduled start and only opens entry at that time', async () => {
    const card = await cardFor();
    const startsAt = Date.now() + 3_600_000;
    const endsAt = startsAt + 2 * 3_600_000;
    const input = { ...eventInput(card, [accounts.teacher.id], '预约模拟赛'), className: '预约竞赛班级', startsAt, endsAt };
    delete input.durationHours;

    const late = await call('admin', API, { ...input, requestId: randomUUID(), startsAt: Date.now() - 60_000 });
    assert.equal(late.status, 400, 'a scheduled start must be in the future');
    const tooLong = await call('admin', API, { ...input, requestId: randomUUID(), endsAt: startsAt + 169 * 3_600_000 });
    assert.equal(tooLong.status, 400, 'a scheduled contest lasts at most seven days');

    const created = await call('admin', API, input);
    assert.equal(created.status, 201, created.text);
    const event = created.data.event;
    assert.equal(event.status, 'scheduled');
    assert.equal(event.startedAt, new Date(startsAt).toISOString());
    assert.equal(event.expiresAt, new Date(endsAt).toISOString());
    const [row] = await harness.rows('SELECT opened_at FROM competition_events WHERE id = ?', event.id);
    assert.ok(row.opened_at != null, 'the class and accounts are prepared ahead of time');

    const [notice] = (await events('teacher', '/mine')).filter(item => item.id === event.id);
    assert.equal(notice?.status, 'scheduled', 'invited teachers see the upcoming contest');
    assert.notEqual((await launch('teacher', card, event.id)).status, 200, 'no entry before the start');
    assert.deepEqual((await events('admin', '/manage?status=scheduled')).map(item => item.id), [event.id]);
    assert.deepEqual(await events('admin', '/manage?status=open'), []);

    const started = Date.now() - 1000;
    await harness.run('UPDATE competition_events SET scheduled_start_at = ?, opened_at = ? WHERE id = ?', started, started, event.id);
    const [opened] = (await events('teacher', '/mine')).filter(item => item.id === event.id);
    assert.equal(opened?.status, 'open');
    const entered = await launch('teacher', card, event.id);
    assert.equal(entered.status, 200, entered.text);
});

test('competition history pages past the first twenty records and filters by class and date', async () => {
    const card = await cardFor();
    const event = await openEvent('admin', card);
    const [template] = await harness.rows('SELECT * FROM competition_events WHERE id = ?', event.id);
    const columns = Object.keys(template);
    for (let index = 0; index < 22; index++) {
        const copy = {
            ...template, id: randomUUID(), request_id: randomUUID(), platform_identity_at: null,
            class_name: `历史班级 ${index}`, created_at: template.created_at - (index + 1) * 1000,
            closed_at: template.created_at, closed_by: accounts.admin.id
        };
        await harness.run(`INSERT INTO competition_events (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
            ...columns.map(column => copy[column]));
    }
    const page = async query => {
        const response = await call('admin', `${API}/manage?${query}`);
        assert.equal(response.status, 200, response.text);
        return response.data;
    };
    const first = await page(`className=${encodeURIComponent('历史班级')}`);
    assert.equal(first.events.length, 20);
    assert.ok(first.nextCursor);
    const second = await page(`className=${encodeURIComponent('历史班级')}&cursor=${first.nextCursor}`);
    assert.equal(second.events.length, 2);
    assert.equal(second.nextCursor, null);
    assert.equal(new Set([...first.events, ...second.events].map(item => item.id)).size, 22, 'pages never repeat or skip a record');

    const all = await page('');
    assert.equal(all.events[0].id, event.id, 'the newest record leads');
    assert.deepEqual((await page('status=open')).events.map(item => item.id), [event.id]);
    assert.equal((await page('status=closed')).events.length, 20);
    assert.deepEqual((await page('from=2000-01-01&to=2000-01-02')).events, []);
    assert.equal((await call('admin', `${API}/manage?from=2026-02-30`)).status, 400);
    assert.equal((await call('admin', `${API}/manage?cursor=bogus`)).status, 400);
    assert.deepEqual((await call('otherAdmin', `${API}/manage`)).data.events, [], 'another administrator sees none of it');
});

test('simulation: super administrator publishes independent timed modules to accepted accounts only', async () => {
    const root = API + '/simulations';
    const net = await cardFor('net');
    const java = await cardFor('java');
    const id = randomUUID();
    const startsAt = Date.now() + 3600000;
    const body = { id, title: '双模块联赛', players: [11, 13, 16], modules: [net, java].map((competitionId, index) => ({
        competitionId, title: '模块' + index, instructions: '开赛后发布', ...(index ? {} : { notes: '请先检查设备' }), startsAt, endsAt: startsAt + 3600000
    })) };
    for (const actor of ['teacher', 'admin', 'student']) {
        assert.equal((await call(actor, root, body)).status, 403);
        assert.equal((await call(actor, root + '?manage=1')).status, 403);
        assert.equal((await call(actor, root + '/players')).status, 403);
    }
    assert.equal((await call('root', root, { ...body, modules: [body.modules[0], body.modules[0]] })).status, 400);
    assert.equal((await call('root', root, { ...body, players: [15] })).status, 400);
    assert.equal((await call('root', root, { ...body, modules: [body.modules[0], { ...body.modules[1], notes: '长'.repeat(3001) }] })).status, 400);
    const created = await call('root', root, body);
    assert.equal(created.status, 201, created.text);
    const manage = async () => (await call('root', root + '?manage=1')).data.races.find(x => x.id === id);
    const [first, second] = (await manage()).modules;
    assert.match(first.platformClassName, /^BJ-/);
    assert.equal(first.teacherAccountName, first.platformClassName.replace(/^BJ-/, 'JS-'));
    assert.notEqual(first.platformClassName, second.platformClassName);
    assert.equal((await call('admin', root + '/' + first.id + '/prepare', {})).status, 403);
    harness.platform.queueSoap('AddTeacher', { code: 10000, succ: true, message: 'no account confirmed', data: [] });
    const prepareFirst = root + '/' + first.id + '/prepare';
    assert.equal((await call('root', prepareFirst, {})).status, 502);
    assert.equal((await manage()).publishedAt, null);
    for (const m of [first, second]) {
        assert.deepEqual((await call('student', root)).data.races, []);
        const result = await call('root', root + '/' + m.id + '/prepare', {});
        assert.equal(result.status, 200, result.text);
    }
    const count = harness.platform.state.requests.length;
    assert.equal((await call('root', prepareFirst, {})).status, 200);
    assert.equal(harness.platform.state.requests.length, count);
    // Opening the arena is what joins the race; an account without an invitation sees nothing.
    const enter = async actor => (await call(actor, root + '?arena=' + id)).data.races;
    assert.deepEqual(await enter('peerTeacher'), []);
    assert.equal((await call('peerTeacher', root + '/' + id + '/accept', {})).status, 404);
    const invite = (await call('student', root)).data.races[0];
    assert.equal(invite.modules[0].instructions, '');
    assert.equal(invite.modules[0].teacherAccountName, undefined);
    assert.equal(invite.modules[0].platformClassName, undefined);
    assert.ok(harness.platform.state.groups.has(first.platformClassName));
    assert.ok(harness.platform.state.teachers.has(first.teacherAccountName));
    assert.equal(invite.players, undefined);
    assert.equal(invite.acceptedAt, null);
    const [arena] = await enter('student');
    const joined = arena.acceptedAt;
    assert.ok(joined > 0);
    // The notes may be read while waiting; what the module asks for may not.
    assert.deepEqual(arena.modules.map(m => [m.instructions, m.notes]), [['', '请先检查设备'], ['', '']]);
    assert.equal((await enter('student'))[0].acceptedAt, joined);
    assert.equal((await launch('student', net, 'sim:' + first.id)).status, 409);
    await harness.run('UPDATE simulation_modules SET starts_at = ? WHERE id = ?', Date.now() - 1000, first.id);
    assert.equal((await launch('admin', net, 'sim:' + first.id)).status, 403);
    assert.equal((await launch('student', java, 'sim:' + first.id)).status, 409);
    assert.equal((await launch('student', java, 'sim:' + second.id)).status, 409);
    await harness.run('INSERT INTO user_competition_time_rules (user_id, competition_id, lock_time) VALUES (?, ?, ?)',
        accounts.student.id, net, '2020-01-01T00:00:00Z');
    assert.equal((await launch('student', net, 'sim:' + first.id)).status, 403);
    await harness.run('DELETE FROM user_competition_time_rules WHERE user_id = ?', accounts.student.id);
    const entry = await launch('student', net, 'sim:' + first.id);
    assert.equal(entry.status, 200, entry.text);
    // The product returns to the arena's own page on this site.
    assert.equal(new URL(entry.data.redirectUrl).searchParams.get('returnUrl'), 'http://marchcenter.local/race/' + id);
    assert.equal((await manage()).players.find(p => p.username === accounts.student.username).entered, 1);
    await harness.run('UPDATE simulation_modules SET starts_at = ? WHERE id = ?', Date.now() - 1000, second.id);
    await enter('admin');
    const other = await launch('admin', java, 'sim:' + second.id);
    assert.equal(other.status, 200, other.text);
    assert.equal(new URL(other.data.redirectUrl).pathname, '/DS50108/open/enterIndex');
    // Coming back must keep the answers (flag 2) and resend the same module times.
    assert.equal((await launch('admin', java, 'sim:' + second.id)).status, 200);
    const [times] = await harness.rows('SELECT starts_at, ends_at FROM simulation_modules WHERE id = ?', second.id);
    const tickets = harness.platform.state.requests.filter(item => item.operationName === 'trainingExamPaper');
    assert.deepEqual(tickets.map(({ body: { flag, st, ed } }) => [flag, st, ed]),
        Array(2).fill(['2', String(times.starts_at), String(times.ends_at)]));
    assert.equal(new URL(other.data.redirectUrl).searchParams.get('returnUrl'), 'http://marchcenter.local/race/' + id);
    await harness.run('UPDATE simulation_modules SET ends_at = ? WHERE id = ?', Date.now() - 10, first.id);
    assert.equal((await launch('student', net, 'sim:' + first.id)).status, 409);
    assert.equal((await call('root', root + '/' + id + '/close', {})).status, 200);
    assert.equal((await launch('admin', java, 'sim:' + second.id)).status, 409);
    assert.equal((await launch('student', net, 'sim:' + first.id)).status, 409);
    assert.deepEqual((await call('student', root)).data.races, []);
});

test('simulation: an unpublished race returns to the editor and only its changed modules are prepared anew', async () => {
    const root = API + '/simulations';
    const net = await cardFor('net');
    const java = await cardFor('java');
    const third = await cardFor('net');
    const id = randomUUID();
    const path = root + '/' + id;
    const startsAt = (Math.floor(Date.now() / 60000) + 60) * 60000;
    const module = (competitionId, title) => ({ competitionId, title, instructions: '要求' + title, notes: '注意' + title, startsAt, endsAt: startsAt + 3600000, points: 40 });
    const body = { id, title: '可编辑联赛', players: [11, 13], modules: [{ ...module(net, '甲'), look: { icon: '05' } }, module(java, '乙')] };
    assert.equal((await call('root', root, body)).status, 201);
    const manage = async () => (await call('root', root + '?manage=1')).data.races.find(race => race.id === id);
    const save = (changes, actor = 'root') => call(actor, path, { ...body, ...changes }, { method: 'PUT' });
    const prepare = async module => { const result = await call('root', root + '/' + module.id + '/prepare', {}); assert.equal(result.status, 200, result.text); };
    assert.equal((await call('admin', path + '/draft')).status, 403);
    assert.equal((await save({}, 'admin')).status, 403);
    assert.equal((await call('root', root + '/' + randomUUID() + '/draft')).status, 404);

    const draft = (await call('root', path + '/draft')).data;
    assert.equal(draft.title, '可编辑联赛');
    assert.deepEqual(draft.players.map(player => player.id).sort(), [11, 13]);
    assert.deepEqual(draft.modules.map(m => [m.competitionId, m.title, m.instructions, m.notes, m.startsAt, m.points, m.look]),
        [[net, '甲', '要求甲', '注意甲', startsAt, 40, { icon: '05' }], [java, '乙', '要求乙', '注意乙', startsAt, 40, null]]);

    // A card changed after the race was arranged blocks it; saving again takes the card as it is now.
    const [first, second] = (await manage()).modules;
    await prepare(first);
    await harness.run('UPDATE simulation_modules SET card_binding = ? WHERE id = ?', 'outdated', second.id);
    assert.equal((await call('root', root + '/' + second.id + '/prepare', {})).status, 409);
    // Order and texts do not touch the platform class of the prepared module.
    assert.equal((await save({ modules: [body.modules[1], { ...body.modules[0], title: '甲改', points: 60 }] })).status, 200);
    let race = await manage();
    assert.deepEqual(race.modules.map(m => [m.title, m.points, !!m.readyAt]), [['乙', 40, false], ['甲改', 60, true]]);
    assert.equal(race.modules[1].id, first.id);
    assert.notEqual(race.modules[0].id, second.id);
    assert.equal(race.publishedAt, null);

    // Times, players and the race title belong to the platform class.
    for (const changes of [{ modules: [{ ...body.modules[0], endsAt: startsAt + 7200000 }, body.modules[1]] }, { players: [11, 16] }, { title: '改名联赛' }]) {
        assert.equal((await save({})).status, 200);
        await prepare((await manage()).modules[0]);
        assert.equal((await save(changes)).status, 200);
        race = await manage();
        assert.deepEqual(race.modules.map(m => !!m.readyAt), [false, false], JSON.stringify(changes));
    }
    assert.equal(race.title, '改名联赛');
    assert.equal(race.players.length, 2);
    assert.equal((await save({ modules: [body.modules[0]] })).status, 400);
    assert.equal((await manage()).modules.length, 2, 'a refused change keeps the race');

    // Dropping the only module that is not ready publishes the rest.
    assert.equal((await save({ modules: [...body.modules, module(third, '丙')] })).status, 200);
    for (const m of (await manage()).modules.slice(0, 2)) await prepare(m);
    assert.equal((await manage()).publishedAt, null);
    assert.equal((await save({})).status, 200);
    assert.ok((await manage()).publishedAt > 0);
    assert.equal((await call('teacher', root)).data.races.some(item => item.id === id), true);
    // Once the invitations are out the race is fixed.
    assert.equal((await call('root', path + '/draft')).status, 409);
    assert.equal((await save({ title: '太晚' })).status, 409);
    assert.equal((await call('root', path + '/close', {})).status, 200);
});

test('simulation: a module card look is validated, stored and sent only with its own race homepage', async () => {
    const root = API + '/simulations';
    const products = [await cardFor('net'), await cardFor('java')];
    const id = randomUUID();
    const startsAt = Date.now() + 3600000;
    const race = looks => ({ id, title: '外观赛', players: [16], modules: products.map((competitionId, index) => ({
        competitionId, title: '模块' + index, startsAt, endsAt: startsAt + 3600000, look: looks[index]
    })) });
    const uploaded = 'data:image/png;base64,iVBORw0KGgo=';
    for (const bad of [{ icon: '19' }, { icon: 'https://example.invalid/a.png' }, { icon: 'data:image/svg+xml;base64,PHN2Zz4=' },
        { icon: 'data:image/png;base64,' + 'A'.repeat(50000) }, { tone: 'red' }, { tone: '#fff;x' }, { style: 'neon' }, { icon: 'sys:../x' }, { icon: 'data:image/avif;base64,AAAA' }, 'solid', []]) {
        assert.equal((await call('root', root, race([bad]))).status, 400, JSON.stringify(bad).slice(0, 80));
    }
    const created = await call('root', root, race([{ icon: uploaded, tone: '#AABBCC', style: 'badge', extra: 1 }, { icon: 'sys:rocket', style: 'guochao' }]));
    assert.equal(created.status, 201, created.text);
    await harness.run('UPDATE simulation_modules SET ready_at = 1 WHERE race_id = ?', id);
    await harness.run('UPDATE simulation_races SET published_at = 1 WHERE id = ?', id);
    const looks = async (actor, query) => (await call(actor, root + query)).data.races.find(r => r.id === id).modules.map(m => m.look);
    assert.deepEqual(await looks('student', '?arena=' + id), [{ icon: uploaded, tone: '#aabbcc', style: 'badge' }, { icon: 'sys:rocket', style: 'guochao' }]);
    assert.deepEqual(await looks('student', '?arena=other'), [undefined, undefined]);
    assert.deepEqual(await looks('student', ''), [undefined, undefined]);
    assert.deepEqual(await looks('root', '?manage=1'), [undefined, undefined]);
    assert.equal((await call('root', root + '/' + id + '/close', {})).status, 200);
});

test('simulation: super administrator bulk looks up pasted usernames with the search filters', async () => {
    const lookup = API + '/simulations/players/lookup';
    const usernames = ['EVENT-STUDENT', 'event-teacher', 'event-disabled-teacher', 'e2e-admin', 'nobody-here', 'event-teacher '];
    for (const actor of ['teacher', 'admin', 'student']) assert.equal((await call(actor, lookup, { usernames })).status, 403);
    assert.equal((await call('root', lookup, { usernames: [] })).status, 400);
    assert.equal((await call('root', lookup, { usernames: Array.from({ length: 101 }, (_, i) => 'u' + i) })).status, 400);
    assert.equal((await call('root', lookup, { usernames: [7] })).status, 400);
    const result = await call('root', lookup, { usernames });
    assert.equal(result.status, 200, result.text);
    // Exact, case-insensitive names; disabled accounts and the organiser are reported as not found.
    assert.deepEqual(result.data.players.map(p => [p.id, p.username, p.role]),
        [[accounts.student.id, 'event-student', 'student'], [accounts.teacher.id, 'event-teacher', 'teacher']]);
    assert.deepEqual(result.data.missing, ['event-disabled-teacher', 'e2e-admin', 'nobody-here']);
});

test('simulation scores: scheduled settlement matches platform accounts and ranks weighted Java and SOAP scores', async () => {
    const root = API + '/simulations';
    const id = randomUUID();
    const net = await cardFor('net');
    const java = await cardFor('java');
    const startsAt = Date.now() + 60000;
    const create = await call('root', root, { id, title: '技能榜', players: [11, 13, 16],
        modules: [net, java].map((competitionId, i) => ({ competitionId, title: '模块' + i, startsAt,
            endsAt: startsAt + 60000, fullScore: i ? 50 : 100, points: i ? 40 : 60 })) });
    assert.equal(create.status, 201, create.text);
    const modules = (await call('root', root + '?manage=1')).data.races[0].modules;
    for (const m of modules) assert.equal((await call('root', root + '/' + m.id + '/prepare', {})).status, 200);
    const board = root + '/' + id + '/scores';
    const refresh = root + '/' + modules[0].id + '/scores';
    assert.equal((await call('peerTeacher', board)).status, 404);
    assert.equal((await call('root', refresh, {})).status, 409);
    await harness.run('UPDATE simulation_modules SET starts_at = ? WHERE race_id = ?', Date.now() - 60000, id);
    for (const user of ['admin', 'teacher', 'student']) {
        await call(user, root + '/' + id + '/accept', {});
        for (const m of modules) assert.equal((await launch(user, m.competitionId, 'sim:' + m.id)).status, 200);
    }
    assert.equal((await call('admin', refresh, {})).status, 403);
    const name = uid => expectedName(modules[0], Object.values(accounts).find(a => a.id === uid).username, 'XS', '技能榜');
    assert.ok(harness.platform.state.students.has(name(16)));
    // .NET and Java race accounts carry the title 技能榜 as jnb: no class, teacher, student
    // or request sent to either platform holds Chinese.
    for (const m of modules) {
        assert.ok(harness.platform.state.students.has(expectedName(m, accounts.student.username, 'XS', '技能榜')), m.id);
    }
    const platformNames = [...harness.platform.state.groups.keys(), ...harness.platform.state.teachers, ...harness.platform.state.students];
    assert.ok(platformNames.length > 3 && platformNames.every(n => /^[\x21-\x7e]+$/.test(n)), platformNames.join());
    assert.ok(harness.platform.state.requests.every(r => !/[\u3400-\u9fff]/.test(r.text ?? '')));
    const soapEntry = await launch('student', net, 'sim:' + modules[0].id);
    const data = new URL(soapEntry.data.redirectUrl).searchParams.get('data');
    // The .NET fast-path ticket is DES over {studentID, password: '', nickName: ''}: rebuilding it from
    // the pinyin name proves the product is entered with exactly that account.
    assert.equal(data, buildCiphertext({ studentID: expectedName(modules[0], accounts.student.username, 'XS', '技能榜'), password: '', nickName: '' }));
    const ok = value => ({ code: 10000, succ: true, message: 'ok', data: JSON.stringify(value) });
    const soap = ok([{ StudentID: name(16), Score: 0 }, { StudentID: 'other', Score: 99 },
        { StudentID: name(13), Score: 80 }, { StudentID: name(11).toUpperCase(), Score: 80 }]);
    harness.platform.queueSoap('GetStuTrainScore', soap);
    assert.equal((await call('root', refresh, {})).data.scored, 3);
    assert.equal((await call('root', board)).data.rows[0].rank, null);
    await harness.run('UPDATE simulation_modules SET ends_at = ? WHERE race_id = ?', Date.now() - 1000, id);
    harness.platform.queueSoap('GetStuTrainScore', soap);
    harness.platform.queueJava('getTrainingScore', [40, 40, 25].map(score => ok({ score: String(score), finish: '1' })));
    const worker = await harness.miniflare.getWorker();
    await worker.scheduled({ cron: '*/10 * * * *', scheduledTime: new Date() });
    const result = await call('root', board);
    assert.equal(result.status, 200, result.text);
    assert.deepEqual(result.data.rows.map(r => [r.rank, r.total]), [[1, 80], [1, 80], [3, 20]], result.text);
    const mine = await call('student', board);
    assert.equal(mine.data.rows.find(r => r.self).total, 20);
    assert.ok(!mine.text.includes(accounts.admin.username));
    assert.equal((await call('student', root)).data.history[0].id, id);
    // The organiser may keep the results from the players, and publish them again.
    const hide = (hidden, actor = 'root') => call(actor, root + '/' + id + '/score-visibility', { hidden });
    assert.equal((await hide(true, 'student')).status, 403);
    assert.equal((await hide('yes')).status, 400);
    assert.equal((await hide(true)).status, 200);
    assert.equal((await call('student', board)).status, 403);
    assert.ok((await call('student', root)).data.history.every(r => r.id !== id));
    assert.equal((await call('root', board)).status, 200);
    assert.equal((await call('root', root + '?manage=1')).data.races.find(r => r.id === id).scoresHidden, true);
    assert.equal((await hide(false)).status, 200);
    assert.equal((await call('student', board)).status, 200);
    await harness.run('UPDATE simulation_entries SET checked_at=NULL WHERE module_id=?', modules[0].id);
    harness.platform.queueSoap('GetStuTrainScore', { code: 10010, succ: false, message: 'unavailable' });
    assert.equal((await call('root', refresh, {})).data.scored, 0);
    const after = (await call('root', board)).data.rows;
    assert.ok(after.every(r => r.rank === null && r.cells[0].status === 'error' && r.cells[0].raw !== null));
    await harness.run('UPDATE simulation_entries SET checked_at=NULL WHERE module_id=?', modules[0].id);
    await harness.run('UPDATE competitions SET url = ? WHERE id = ?', 'http://localhost:9289/changed', net);
    const requests = harness.platform.state.requests.length;
    await worker.scheduled({ cron: '*/10 * * * *', scheduledTime: new Date() });
    assert.equal(harness.platform.state.requests.length, requests);
    const blocked = (await call('root', board)).data.rows;
    assert.ok(blocked.every(r => r.cells[0].status === 'binding' && r.cells[0].checkedAt && r.cells[1].status === 'scored'));
});

test('simulation judging: private invitations, locked ballots, score averaging and rank', async () => {
    const root = API + '/simulations';
    const id = randomUUID();
    const startsAt = Date.now() + 60000;
    const cards = [await cardFor('net'), await cardFor('java')];
    const create = await call('root', root, { id, title: '评委赛', players: [16],
        modules: cards.map((competitionId, i) => ({ competitionId, title: '模块' + i, startsAt,
            endsAt: startsAt + 60000, fullScore: 100, points: 50 })) });
    assert.equal(create.status, 201, create.text);
    const modules = (await call('root', root + '?manage=1')).data.races[0].modules;
    for (const m of modules) await call('root', root + '/' + m.id + '/prepare', {});
    const assign = (judges, actor = 'root') => call(actor, root + '/' + modules[0].id + '/judges', { judges });
    assert.equal((await assign([13], 'admin')).status, 403);
    for (const invalid of [[16],[15],[13,13],[99999]]) assert.equal((await assign(invalid)).status, 400);
    const invited = await assign([13,11]);
    assert.equal(invited.status, 200, invited.text);
    const inbox = async actor => (await call(actor, root)).data.judging;
    const path = async actor => root + '/' + (await inbox(actor))[0].id + '/judging';
    const teacher = await path('teacher');
    assert.equal((await inbox('teacher'))[0].displayName, 'PW-event-teacher-评委赛');
    assert.deepEqual(await inbox('student'), []);
    assert.equal((await call('student', teacher)).status, 404);
    assert.equal((await call('teacher', teacher)).status, 409);
    await call('student', root + '/' + id + '/accept', {});
    await harness.run('UPDATE simulation_modules SET starts_at=? WHERE race_id=?', Date.now()-60000, id);
    for (const m of modules) assert.equal((await launch('student', m.competitionId, 'sim:' + m.id)).status, 200);
    await harness.run('UPDATE simulation_modules SET ends_at=? WHERE race_id=?', Date.now()-1000, id);
    await harness.run("UPDATE simulation_entries SET score_milli=80000,score_status='scored',scored_at=? WHERE module_id=?", Date.now(), modules[1].id);
    assert.equal((await call('teacher', teacher)).data.players[0].username, accounts.student.username);
    const ballot = score => ({ scores: [{ id: 16, score }] });
    for (const invalid of [null, -1, 101, 1.1234, '80']) assert.equal((await call('teacher', teacher, ballot(invalid))).status, 400);
    assert.equal((await call('teacher', teacher, ballot(0))).status, 200);
    assert.equal((await call('teacher', teacher, ballot(80))).status, 409);
    assert.deepEqual(await inbox('teacher'), []);
    const board = async () => (await call('student', root + '/' + id + '/scores')).data;
    assert.equal((await board()).rows[0].rank, null);
    assert.equal((await board()).modules[0].judges, undefined);
    assert.equal((await assign([])).status, 409);
    const old = await path('admin');
    assert.equal((await assign([13,17])).status, 200);
    assert.equal((await call('admin', old, ballot(50))).status, 404);
    assert.equal((await call('peerTeacher', await path('peerTeacher'), ballot(90))).status, 200);
    assert.equal((await board()).rows[0].total, 62.5);
    assert.equal((await board()).rows[0].rank, 1);
    assert.equal((await call('root', root + '/' + modules[0].id + '/scores', {})).status, 409);
});

test('simulation: confirmed immediate modules use server time and preserve the end, future modules stay locked', async () => {
    const root = API + '/simulations';
    const id = randomUUID();
    const now = Date.now();
    const body = { id, title: '立即开赛', players: [16], modules: [
        { competitionId: await cardFor('net'), title: '首场', startsAt: now - 3600000, endsAt: now + 3600000 },
        { competitionId: await cardFor('java'), title: '次场', startsAt: now + 3600000, endsAt: now + 7200000 }
    ] };
    assert.equal((await call('root', root, body)).status, 400);
    body.modules[0].startNow = true;
    body.modules[0].endsAt = now - 1;
    assert.equal((await call('root', root, body)).status, 400);
    body.modules[0].endsAt = now + 3600000;
    const created = await call('root', root, body);
    assert.equal(created.status, 201, created.text);
    const [first, second] = (await call('root', root + '?manage=1')).data.races.find(r => r.id === id).modules;
    // The Worker is another process, and its clock can differ from this one by some milliseconds.
    assert.ok(Math.abs(first.startsAt - now) < 5000);
    assert.equal(first.endsAt, body.modules[0].endsAt);
    assert.equal(second.startsAt, body.modules[1].startsAt);
    for (const m of [first, second]) assert.equal((await call('root', root + '/' + m.id + '/prepare', {})).status, 200);
    assert.equal((await call('student', root + '/' + id + '/accept', {})).status, 200);
    assert.equal((await launch('student', first.competitionId, 'sim:' + first.id)).status, 200);
    assert.equal((await launch('student', second.competitionId, 'sim:' + second.id)).status, 409);
});

test('simulation: a MCGo agent task runs as a race module with its own race identity and score', async () => {
    const root = API + '/simulations';
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
    const pem = publicKey.export({ type: 'spki', format: 'pem' });
    const apiBaseUrl = 'https://localhost:9289/agent-race';
    const jumpBaseUrl = apiBaseUrl + '/enter';
    const configId = await harness.seedConfig({ method: 'paasV2', apiBaseUrl, jumpBaseUrl, externalPublicKey: pem,
        publicKey: pem, productId: 'E2E', softwareUnique: 'agent-fixture' }, { name: '智能体平台' });
    const agentCard = await seedCard({ configId, method: 'paasV2', url: jumpBaseUrl });
    await harness.run('UPDATE competitions SET paas_v2_plug_flag = ?, paas_v2_software_unique = ? WHERE id = ?',
        'race-task', 'agent-fixture', agentCard);
    const net = await cardFor('net');
    const catalog = async (actor, query = '') => (await call(actor, API + '/cards' + query)).data.cards;
    assert.ok(!(await catalog('root')).some(card => card.id === agentCard), 'an ordinary event never offers an agent');
    assert.ok(!(await catalog('admin', '?simulation=1')).some(card => card.id === agentCard));
    const listed = (await catalog('root', '?simulation=1')).find(card => card.id === agentCard);
    assert.equal(listed.kind, 'agent');
    assert.ok(Number.isFinite(listed.agentGroupSort) && listed.agentGroupTitle, 'agents carry their group for the folded picker');
    assert.deepEqual(listed.ssoSelection, { mode: 'auto', profile: { id: configId, name: '智能体平台', method: 'paasV2' } });
    assert.equal((await call('admin', API, eventInput(agentCard))).status, 400);

    const id = randomUUID();
    const startsAt = Date.now() + 60000;
    const body = { id, title: '智能体联赛', players: [11, 16], modules: [
        { competitionId: agentCard, title: '智能体任务', startsAt, endsAt: startsAt + 3600000, fullScore: 50, points: 40, scoreKind: 'theory' },
        { competitionId: net, title: '网店运营', startsAt, endsAt: startsAt + 3600000 }
    ] };
    assert.equal((await call('root', root, body)).status, 400, 'an agent task has no theory score');
    body.modules[0].scoreKind = 'train';
    const created = await call('root', root, body);
    assert.equal(created.status, 201, created.text);
    const [agentModule, netModule] = (await call('root', root + '?manage=1')).data.races.find(r => r.id === id).modules;
    assert.equal(agentModule.agent, 1);
    assert.equal(agentModule.platformClassName, null);
    assert.equal(agentModule.teacherAccountName, null);
    assert.match(netModule.platformClassName, /^BJ-/);
    const prepared = await call('root', root + '/' + agentModule.id + '/prepare', {});
    assert.equal(prepared.status, 200, prepared.text);
    assert.deepEqual(harness.platform.state.requests, [], 'an agent task creates no class or account');
    assert.equal((await call('root', root + '/' + netModule.id + '/prepare', {})).status, 200);

    await harness.run('UPDATE simulation_modules SET starts_at = ? WHERE race_id = ?', Date.now() - 1000, id);
    const success = data => ({ code: '10000', data });
    harness.platform.queueJava('GetTokenInfo', Array.from({ length: 6 }, (_, i) => success('agent-token-' + i)));
    const decrypt = data => {
        const raw = Buffer.from(data, 'base64');
        const blocks = [];
        for (let offset = 0; offset < raw.length; offset += 128) {
            blocks.push(privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, raw.subarray(offset, offset + 128)));
        }
        return JSON.parse(Buffer.concat(blocks).toString('utf8'));
    };
    const raceNames = {};
    // A race created before the short names still carries its Chinese ones; they are never sent.
    await harness.run('UPDATE simulation_modules SET platform_names = ? WHERE id = ?', JSON.stringify({
        className: expectedName(agentModule, 'e2e-admin', 'BJ', '智能体联赛', { legacy: true }),
        teacherUserName: expectedName(agentModule, 'e2e-admin', 'JS', '智能体联赛', { legacy: true }) }), agentModule.id);
    for (const actor of ['admin', 'student']) {
        assert.equal((await call(actor, root + '/' + id + '/accept', {})).status, 200);
        const entry = await launch(actor, agentCard, 'sim:' + agentModule.id);
        assert.equal(entry.status, 200, entry.text);
        assert.equal(entry.data.redirectUrl, null);
        assert.equal(entry.data.postForm.action, jumpBaseUrl);
        const jump = decrypt(entry.data.postForm.fields.data);
        const returnUrl = new URL(jump.returnUrl);
        assert.equal(returnUrl.href, 'http://marchcenter.local/race/' + id);
        assert.equal(returnUrl.searchParams.has('agentTaskId'), false);
        assert.equal(jump.taskId, 'race-task');
        // 大渔 accounts stay short and ASCII like an ordinary agent entry's mcs<user>1: a race
        // name carrying its Chinese title opened a blank page on the platform.
        assert.match(jump.productTeacherAccount, /^mcrt[0-9a-f]{10}$/);
        assert.match(jump.productUserId, /-MCmcr[0-9a-f]{10}_agent-fixture$/);
        raceNames[actor] = jump.productUserId.match(/-MC(mcr[0-9a-f]{10})_agent-fixture$/)[1] + '_1_agent-fixture';
    }
    assert.notEqual(raceNames.admin, raceNames.student);
    const tickets = harness.platform.state.requests.filter(r => r.operationName === 'GetTokenInfo')
        .map(r => decrypt(JSON.parse(JSON.parse(r.text).data).ticket));
    assert.deepEqual(tickets.map(t => t.userName), [raceNames.admin, raceNames.student]);
    for (const ticket of tickets) {
        for (const name of [ticket.userName, ticket.className, ticket.teacherName]) assert.match(name, /^[\x21-\x7e]{1,30}$/, name);
    }

    harness.platform.queueJava('GetTaskState', [success({ finish: 1 }), success({ finish: 2 })]);
    harness.platform.queueJava('GetTrainingScore', [success({ objScore: 70, subScore: 12.5 })]);
    const synced = await call('root', root + '/' + agentModule.id + '/scores', {});
    assert.equal(synced.status, 200, synced.text);
    assert.deepEqual([synced.data.checked, synced.data.scored, synced.data.batchLimit], [2, 1, 10]);
    // Every task query runs under a token issued for that player's race identity.
    const issued = new Map(harness.platform.state.requests.filter(r => r.operationName === 'GetTokenInfo')
        .map((r, i) => ['agent-token-' + i, decrypt(JSON.parse(JSON.parse(r.text).data).ticket).userName]));
    const states = harness.platform.state.requests.filter(r => r.operationName === 'GetTaskState');
    assert.deepEqual(states.map(r => issued.get(r.token)), [raceNames.admin, raceNames.student]);
    assert.ok(states.every(r => JSON.parse(JSON.parse(r.text).data).taskId === 'race-task'));
    const cells = async () => {
        const board = (await call('root', root + '/' + id + '/scores')).data;
        return name => board.rows.find(row => row.name === name).cells[0];
    };
    let cell = await cells();
    // 82.5 of 100 on a 50-point product, weighted to 40 points.
    assert.deepEqual([cell(accounts.admin.username).raw, cell(accounts.admin.username).points, cell(accounts.admin.username).status], [41.25, 33, 'live']);
    assert.equal(cell(accounts.student.username).status, 'pending');

    // A task finished after the cutoff is not counted: only the last live score becomes final.
    const asked = harness.platform.state.requests.length;
    await harness.run('UPDATE simulation_modules SET starts_at = 1, ends_at = ? WHERE id = ?', Date.now() - 61000, agentModule.id);
    await harness.run('UPDATE simulation_entries SET checked_at = 0 WHERE module_id = ?', agentModule.id);
    harness.platform.queueJava('GetTaskState', [success({ finish: 1 })]);
    harness.platform.queueJava('GetTrainingScore', [success({ objScore: 90, subScore: 10 })]);
    const settled = await call('root', root + '/' + agentModule.id + '/scores', {});
    assert.equal(settled.status, 200, settled.text);
    assert.equal(harness.platform.state.requests.length, asked, 'no agent task query after the cutoff');
    cell = await cells();
    assert.deepEqual([cell(accounts.admin.username).raw, cell(accounts.admin.username).status], [41.25, 'scored']);
    assert.equal(cell(accounts.student.username).status, 'pending');
    const { personal } = await harness.database.prepare('SELECT COUNT(*) AS personal FROM user_agent_task_results').first();
    assert.equal(personal, 0, 'a race never touches the player\'s own agent task');
});

test('simulation scores: every agent player is checked before the cutoff and a handed-in task may be graded after it', async () => {
    const root = API + '/simulations';
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
    const pem = publicKey.export({ type: 'spki', format: 'pem' });
    const apiBaseUrl = 'https://localhost:9289/agent-sweep';
    const configId = await harness.seedConfig({ method: 'paasV2', apiBaseUrl, jumpBaseUrl: apiBaseUrl + '/enter', externalPublicKey: pem,
        publicKey: pem, productId: 'E2E', softwareUnique: 'agent-fixture' });
    const card = await seedCard({ configId, method: 'paasV2', url: apiBaseUrl + '/enter' });
    await harness.run('UPDATE competitions SET paas_v2_plug_flag = ?, paas_v2_software_unique = ? WHERE id = ?', 'sweep-task', 'agent-fixture', card);
    const id = randomUUID();
    const now = Date.now();
    const module = competitionId => ({ competitionId, title: '收尾任务' + competitionId, startsAt: now + 60000, endsAt: now + 7200000 });
    assert.equal((await call('root', root, { id, title: '收尾联赛', players: [11, 16], modules: [module(card), module(await cardFor('net'))] })).status, 201);
    const moduleId = (await call('root', root + '?manage=1')).data.races.find(r => r.id === id).modules[0].id;
    await harness.run('UPDATE simulation_races SET published_at = ? WHERE id = ?', now, id);
    await harness.run('UPDATE simulation_modules SET ready_at = ?, starts_at = ? WHERE id = ?', now, now - 3600000, moduleId);
    // More players than one slice holds; the last to enter must be checked as well.
    const users = [accounts.admin.id, accounts.student.id];
    for (let i = 0; i < 10; i++) {
        const username = 'sweep-' + i;
        await harness.run("INSERT INTO users (username, password_hash, role) VALUES (?, 'x', 'student')", username);
        users.unshift((await harness.rows('SELECT id FROM users WHERE username = ?', username))[0].id);
    }
    try {
        for (const [i, user] of users.entries()) {
            await harness.run('INSERT INTO simulation_invites (race_id, user_id, accepted_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET accepted_at = excluded.accepted_at', id, user, now);
            await harness.run('INSERT INTO simulation_entries (module_id, user_id, entered_at) VALUES (?, ?, ?)', moduleId, user, now - 9000 + i);
        }
        const worker = await harness.miniflare.getWorker();
        const sweep = () => worker.scheduled({ cron: '* * * * *', scheduledTime: new Date() });
        const asked = () => harness.platform.state.requests.filter(r => r.operationName === 'GetTaskState').length;
        const entries = async () => new Map((await harness.rows('SELECT user_id, score_status, score_milli, scored_at FROM simulation_entries WHERE module_id = ?', moduleId))
            .map(e => [e.user_id, e]));
        const ends = at => harness.run('UPDATE simulation_modules SET ends_at = ? WHERE id = ?', at, moduleId);
        const success = data => ({ code: '10000', data });
        const queueAnswers = states => {
            harness.platform.queueJava('GetTokenInfo', states.map((_, i) => success('sweep-token-' + i)));
            harness.platform.queueJava('GetTaskState', states.map(finish => success({ finish })));
        };
        await ends(Date.now() + 600000);
        await sweep();
        assert.equal(asked(), 0, 'nothing is swept long before the cutoff');

        await ends(Date.now() + 240000);
        // Ten unfinished, one handed in and still being graded, one graded.
        queueAnswers([...Array(10).fill(2), 3, 1]);
        harness.platform.queueJava('GetTrainingScore', [success({ score: 80 })]);
        await sweep();
        assert.equal(asked(), 12, 'one sweep reaches every player');
        let marks = await entries();
        assert.equal(marks.get(users[0]).score_status, 'pending');
        // Players of a slice are asked side by side, so either of the last two may be the graded one.
        const [handedIn, graded] = marks.get(users[10]).score_status === 'scoring' ? [users[10], users[11]] : [users[11], users[10]];
        assert.equal(marks.get(handedIn).score_status, 'scoring');
        assert.deepEqual([marks.get(graded).score_status, marks.get(graded).score_milli], ['scored', 80000]);
        await sweep();
        assert.equal(asked(), 12, 'a player checked moments ago is left alone');

        // The last run before the cutoff looks again; a failed check keeps the hand-in.
        await ends(Date.now() + 60000);
        await harness.run("UPDATE simulation_entries SET checked_at = ? WHERE module_id = ? AND score_status <> 'scored'", Date.now() - 20000, moduleId);
        queueAnswers([1, ...Array(9).fill(2), 'broken']);
        harness.platform.queueJava('GetTrainingScore', [success({ score: 60 })]);
        await sweep();
        assert.equal(asked(), 23);
        marks = await entries();
        const late = users.slice(0, 10).find(user => marks.get(user).score_status === 'scored');
        assert.equal(marks.get(late).score_milli, 60000);
        assert.equal(marks.get(handedIn).score_status, 'scoring');

        // After the cutoff only the handed-in task is asked about; all others settle at once.
        const settle = async state => {
            await harness.run('UPDATE simulation_entries SET checked_at = 0 WHERE module_id = ?', moduleId);
            queueAnswers([state]);
            await worker.scheduled({ cron: '*/10 * * * *', scheduledTime: new Date() });
        };
        await ends(Date.now() - 1000);
        await worker.scheduled({ cron: '*/10 * * * *', scheduledTime: new Date() });
        await sweep();
        assert.equal((await entries()).get(late).score_milli, 60000);
        assert.equal(asked(), 23, 'nothing is asked or settled while a last check may still be running');
        const cutoff = Date.now() - 70000;
        await ends(cutoff);
        await harness.run('UPDATE simulation_entries SET scored_at = ? WHERE module_id = ? AND score_milli IS NOT NULL', cutoff - 5000, moduleId);
        // A late check that failed keeps the score seen before it.
        await harness.run("UPDATE simulation_entries SET score_status = 'error' WHERE module_id = ? AND user_id = ?", moduleId, late);
        await settle(3);
        assert.equal(asked(), 24);
        marks = await entries();
        assert.ok(marks.get(late).scored_at >= cutoff && marks.get(graded).scored_at >= cutoff);
        assert.equal(marks.get(users.slice(0, 10).find(user => user !== late)).score_status, 'pending');
        assert.equal(marks.get(handedIn).score_status, 'scoring');
        // The minute run keeps asking, so a grade does not wait for the ten-minute one.
        await harness.run("UPDATE simulation_entries SET checked_at = ? WHERE module_id = ? AND score_status = 'scoring'", Date.now() - 50000, moduleId);
        queueAnswers([1]);
        harness.platform.queueJava('GetTrainingScore', [success({ score: 95 })]);
        await sweep();
        assert.equal(asked(), 25);
        marks = await entries();
        assert.deepEqual([marks.get(handedIn).score_status, marks.get(handedIn).score_milli], ['scored', 95000]);
        assert.equal(marks.get(late).score_milli, 60000);
    } finally {
        await harness.run('DELETE FROM simulation_races WHERE id = ?', id);
        await harness.run("DELETE FROM users WHERE username LIKE 'sweep-%'");
    }
});

test('simulation: the race arena page loads by its own address and old product returns are redirected to it', async () => {
    const id = randomUUID();
    const page = await harness.miniflare.dispatchFetch('http://marchcenter.local/race/' + id + '?module=m1', { redirect: 'manual' });
    assert.equal(page.status, 200, 'a direct load or refresh of the arena serves the app');
    assert.match(page.headers.get('Content-Type') || '', /text\/html/);
    assert.match(page.headers.get('Cache-Control') || '', /no-store/);
    assert.match(await page.text(), /id="root"/);
    for (const entry of ['/', '/index.html']) {
        const legacy = await harness.miniflare.dispatchFetch('http://marchcenter.local' + entry + '?simulation=' + id, { redirect: 'manual' });
        assert.equal(legacy.status, 302, entry);
        assert.equal(legacy.headers.get('Location'), 'http://marchcenter.local/race/' + id);
        await legacy.arrayBuffer();
    }
    const bad = await harness.miniflare.dispatchFetch('http://marchcenter.local/?simulation=%2F%2Fevil.example', { redirect: 'manual' });
    assert.equal(bad.status, 200, 'anything but a race id is not redirected');
    await bad.arrayBuffer();
    const asset = await harness.miniflare.dispatchFetch('http://marchcenter.local/race/' + id + '/missing.js', { redirect: 'manual' });
    assert.equal(asset.status, 404);
    await asset.arrayBuffer();
});

