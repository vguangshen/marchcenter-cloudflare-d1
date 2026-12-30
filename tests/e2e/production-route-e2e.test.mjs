import assert from 'node:assert/strict';
import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import test, { after, before, beforeEach } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
    createProductionHarness,
    E2E_SECRETS,
    officialConfig
} from './helpers/productionHarness.mjs';
import { normalizeAccountManagementConfig } from '../../server/utils/accountManagementApi.js';

let harness;

const NET_LOGIN_DES_KEY = Buffer.from('12345678itmcitmc87654321', 'utf8');

function decryptNetLoginField(value) {
    const decipher = createDecipheriv('des-ede3', NET_LOGIN_DES_KEY, Buffer.alloc(0));
    decipher.setAutoPadding(true);
    return Buffer.concat([
        decipher.update(String(value), 'base64'),
        decipher.final()
    ]).toString('utf8');
}

before(async () => { harness = await createProductionHarness(); });
after(async () => { await harness?.dispose(); });
beforeEach(async () => { await harness.reset(); });

async function routeConfig(config, options = {}) {
    const configId = await harness.seedConfig(config, options);
    const competitionId = await harness.seedCompetition({
        configId,
        method: config.method,
        url: options.cardUrl || 'http://localhost:9289/DS50108',
        classType: options.classType ?? config.classType ?? 1
    });
    return { configId, competitionId };
}

async function execute(competitionId, context = {}, dryRun = false) {
    return harness.api('/api/sso/execute', {
        body: { competitionId, context, dryRun }
    });
}

async function seedAccountService(options = {}) {
    const service = normalizeAccountManagementConfig({
        id: 'e2e-account-service',
        name: 'E2E 账号服务',
        enabled: true,
        endpointUrl: 'http://localhost:9001',
        authMode: 'hmac',
        signingSecret: 'e2e-hmac-signing-secret', ...options
    });
    await harness.run(
        `INSERT INTO system_configs (config_key, config_value, updated_at)
         VALUES ('account_management_api', ?, CURRENT_TIMESTAMP)
         ON CONFLICT(config_key) DO UPDATE SET config_value = excluded.config_value, updated_at = CURRENT_TIMESTAMP`,
        JSON.stringify({ version: 2, services: [service] })
    );
    return service.id;
}

const CLASS_DELETE_MAPPING = {
    enabled: true,
    apiId: 'e2e-account-service',
    databaseName: 'cloud_training',
    classTable: 'user_class',
    classNameColumn: 'uc_name',
    classIdColumn: 'id',
    userTable: 'user_info',
    userClassColumn: 'class_id'
};

async function bindClassDelete(competitionId, mapping = CLASS_DELETE_MAPPING) {
    await harness.run(
        'UPDATE competitions SET class_delete_mapping = ? WHERE id = ?',
        JSON.stringify(mapping), competitionId
    );
    await harness.run("UPDATE competitions SET account_table_name='user_info', account_username_column='login_name', account_api_id=?, account_db_name=? WHERE id=?", mapping.apiId, mapping.databaseName, competitionId);
}

function operationNames() {
    return harness.platform.state.requests.map(request => request.operationName);
}

function success(data, overrides = {}) {
    return { code: overrides.code ?? 10000, succ: overrides.succ ?? true, message: overrides.message ?? '成功', data };
}

async function statusRows() {
    return harness.rows('SELECT * FROM user_platform_account_status ORDER BY competition_id, login_role');
}

test('in-flight account connection tests preserve concurrent edits and deletions', async () => {
    const services = '/api/account-management/services';
    const target = await seedAccountService();
    const originalFetch = harness.platform.fetch;
    async function testDuring(mutate, healthy = true) {
        const started = Promise.withResolvers();
        const finish = Promise.withResolvers();
        harness.platform.fetch = async request => {
            if (new URL(request.url).pathname === '/api/v1/device/info') {
                started.resolve();
                await finish.promise;
                return Response.json({ success: true, deviceId: 'fixture', publicKey: { kty: 'RSA' } });
            }
            return Response.json({ success: healthy }, { status: healthy ? 200 : 503 });
        };
        const pending = harness.api(`${services}/${target}/test`, { body: {} });
        try {
            await Promise.race([started.promise, pending.then(result => {
                throw new Error(`connection test ended before device lookup: ${result.text}`);
            })]);
            await mutate();
        } finally { finish.resolve(); }
        return pending;
    }
    try {
        const created = await harness.api(services, { body: { name: 'second' } });
        assert.equal(created.status, 201);
        const second = created.data.config.id;
        const passed = await testDuring(async () => {
            assert.equal((await harness.api(`${services}/${second}`, { method: 'DELETE' })).status, 200);
            assert.equal((await harness.api(services, { body: { name: 'third' } })).status, 201);
        });
        assert.equal(passed.status, 200, passed.text);
        const list = (await harness.api(services)).data.services;
        assert.deepEqual(list.map(item => item.name), ['E2E 账号服务', 'third']);
        assert.equal(list[0].lastTestOk, true);

        const stale = await testDuring(async () => {
            const saved = await harness.api(`${services}/${target}`, {
                method: 'PUT', body: { endpointUrl: 'http://localhost:9010' }
            });
            assert.equal(saved.status, 200);
        });
        assert.equal(stale.status, 409, stale.text);
        assert.equal((await harness.api(services)).data.services[0].endpointUrl, 'http://localhost:9010');
        const failed = await testDuring(async () => {
            assert.equal((await harness.api(`${services}/${target}`, { method: 'DELETE' })).status, 200);
        }, false);
        assert.equal(failed.status, 404, failed.text);
        assert.deepEqual((await harness.api(services)).data.services.map(item => item.name), ['third']);
    } finally { harness.platform.fetch = originalFetch; }
});

test('configuration API saves, reads and redacts the sole official adapter template', async () => {
    const config = officialConfig('java');
    const saved = await harness.api('/api/sso-config', {
        body: { name: 'Official JAVA', baseUrl: '', configData: JSON.stringify(config) }
    });
    assert.equal(saved.status, 200);
    const listed = await harness.api('/api/sso-config');
    const parsed = JSON.parse(listed.data[0].configData);
    assert.equal('adapter' + 'Mode' in parsed, false);
    assert.equal('instance' + 'Variant' in parsed, false);
    assert.equal(parsed.officialBaseUrl, undefined);
    assert.equal(parsed.officialBaseUrlConfirmed, undefined);
    assert.equal(parsed.tokenNumber, E2E_SECRETS.tokenNumber);
    assert.equal(parsed.tokenPassword, undefined);
    assert.equal(parsed.configuredSecrets.tokenPassword, true);
    assert.doesNotMatch(listed.text, new RegExp(E2E_SECRETS.tokenPassword));

    const revealed = await harness.api(`/api/sso-config/${saved.data.id}/reveal-secrets`, { body: {} });
    assert.equal(revealed.status, 200);
    assert.equal(revealed.data.tokenPassword, E2E_SECRETS.tokenPassword);
    assert.equal(revealed.data.soapPassword, E2E_SECRETS.soapPassword);
    assert.equal(revealed.response.headers.get('cache-control'), 'no-store');
});

test('card save is the sole visible address and auto-binds the method config without mutating it', async () => {
    const template = officialConfig('java', { officialBaseUrl: undefined, officialBaseUrlConfirmed: undefined });
    const created = await harness.api('/api/sso-config', {
        body: { name: 'Card-address JAVA', baseUrl: '', configData: template }
    });
    assert.equal(created.status, 200);
    const cardUrl = 'http://localhost:9289/DS-CARD-ONLY';
    const card = await harness.api('/api/competitions', {
        body: {
            title: 'Card address roundtrip', subtitle: '', url: cardUrl, category: 'E2E',
            statusText: '开放', description: '', color: 'blue', customIcon: '',
            logoBackground: 'transparent', unlockTime: '', lockTime: '', customPrompt: '',
            ssoMethod: 'java', manualCredentialEnabled: false
        }
    });
    assert.equal(card.status, 200);
    const [stored] = await harness.rows('SELECT config_data FROM sso_configs WHERE id = ?', created.data.id);
    const parsed = JSON.parse(stored.config_data);
    assert.equal(parsed.officialBaseUrl, undefined);
    assert.equal(parsed.officialBaseUrlConfirmed, undefined);
    const listed = await harness.api('/api/competitions');
    assert.equal(listed.data[0].url, cardUrl);
    assert.equal(listed.data[0].ssoConfigId, created.data.id);
    assert.equal('adapter' + 'Mode' in listed.data[0], false);
});

test('card appearance update persists a white logo surface without breaking existing business fields', async () => {
    await harness.api('/api/sso-config', {
        body: { name: 'Appearance JAVA', baseUrl: '', configData: officialConfig('java') }
    });
    const original = {
        title: 'Appearance roundtrip', subtitle: '', url: 'http://localhost:9289/APPEARANCE',
        category: 'E2E', statusText: '长期开放', description: '', color: 'blue',
        customIcon: 'data:image/png;base64,aGVsbG8=', logoBackground: 'transparent',
        unlockTime: '', lockTime: '', customPrompt: '', ssoMethod: 'java', classType: 1,
        accountApiId: '', accountDbProvider: 'mysql', accountDbName: '', accountTableName: '',
        accountUsernameColumn: '', accountPasswordColumn: '', accountPasswordAlgorithm: '',
        manualCredentialEnabled: false, restoreOriginalPasswordBeforeSso: false,
        restoreOriginalPasswordCiphertext: '', hasRestoreOriginalPasswordCiphertext: false,
        classDeleteMapping: null
    };
    const created = await harness.api('/api/competitions', { body: original });
    assert.equal(created.status, 200);

    const updated = await harness.api(`/api/competitions/${created.data.id}`, {
        method: 'PUT',
        body: { ...original, logoBackground: 'white' }
    });
    assert.equal(updated.status, 200, updated.text);
    const [stored] = await harness.rows(
        'SELECT logo_background AS logoBackground, color FROM competitions WHERE id = ?',
        created.data.id
    );
    assert.deepEqual(stored, { logoBackground: 'white', color: 'blue' });

    // Card style: new cards default to glass; a known style is stored and
    // returned; a retired style becomes its successor; anything else falls
    // back to glass.
    const [initialStyle] = await harness.rows('SELECT card_style AS cardStyle FROM competitions WHERE id = ?', created.data.id);
    assert.equal(initialStyle.cardStyle, 'glass');
    const styled = await harness.api(`/api/competitions/${created.data.id}`, { method: 'PUT', body: { ...original, cardStyle: 'ticket' } });
    assert.equal(styled.status, 200, styled.text);
    assert.equal(styled.data.cardStyle, 'ticket');
    const listed = await harness.api('/api/competitions');
    assert.equal(listed.data.find(item => Number(item.id) === Number(created.data.id)).cardStyle, 'ticket');
    const cyber = await harness.api(`/api/competitions/${created.data.id}`, { method: 'PUT', body: { ...original, cardStyle: 'cyber' } });
    assert.equal(cyber.data.cardStyle, 'cyber');
    const retired = await harness.api(`/api/competitions/${created.data.id}`, { method: 'PUT', body: { ...original, cardStyle: 'neon' } });
    assert.equal(retired.data.cardStyle, 'cyber');
    const inherited = await harness.api(`/api/competitions/${created.data.id}`, { method: 'PUT', body: { ...original, cardStyle: 'constructor' } });
    assert.equal(inherited.data.cardStyle, 'glass');
    const unknown = await harness.api(`/api/competitions/${created.data.id}`, { method: 'PUT', body: { ...original, cardStyle: 'holographic' } });
    assert.equal(unknown.data.cardStyle, 'glass');
    const [fallback] = await harness.rows('SELECT card_style AS cardStyle FROM competitions WHERE id = ?', created.data.id);
    assert.equal(fallback.cardStyle, 'glass');
});

test('administrator original password ciphertext roundtrips from the database but is hidden from non-super-admin users', async () => {
    await harness.api('/api/sso-config', {
        body: { name: 'Ciphertext JAVA', baseUrl: '', configData: officialConfig('java') }
    });
    const ciphertext = 'JAVA_PLATFORM_ORIGINAL_CIPHERTEXT_9F8E7D';
    const created = await harness.api('/api/competitions', {
        body: {
            title: 'Ciphertext card', subtitle: '', url: 'http://localhost:9289/CIPHER',
            category: 'E2E', statusText: '开放', description: '', color: 'blue', customIcon: '',
            logoBackground: 'transparent', unlockTime: '', lockTime: '', customPrompt: '',
            ssoMethod: 'java', classType: 1, accountApiId: 'svc', accountDbProvider: 'mysql',
            accountDbName: 'cloud_training', accountTableName: 'user_info',
            accountUsernameColumn: 'login_name', accountPasswordColumn: 'password',
            accountPasswordAlgorithm: 'itmc-java-long-md5', manualCredentialEnabled: true,
            restoreOriginalPasswordBeforeSso: true, restoreOriginalPasswordCiphertext: ciphertext,
            classDeleteMapping: null
        }
    });
    assert.equal(created.status, 200, created.text);
    const [stored] = await harness.rows(
        'SELECT restore_original_password_ciphertext AS ciphertext FROM competitions WHERE id = ?',
        created.data.id
    );
    assert.equal(stored.ciphertext, ciphertext);

    const adminList = await harness.api('/api/competitions');
    const adminCard = adminList.data.find(item => Number(item.id) === Number(created.data.id));
    assert.equal(adminCard.restoreOriginalPasswordCiphertext, ciphertext);
    assert.equal(Boolean(adminCard.hasRestoreOriginalPasswordCiphertext), true);

    await harness.seedUser({ id: 2, username: 'limited-admin', role: 'admin' });
    const limitedToken = await harness.issueToken({ id: 2, username: 'limited-admin', role: 'admin' });
    const listAsLimitedAdmin = async () => (await harness.miniflare.dispatchFetch('http://marchcenter.local/api/competitions', {
        headers: { Authorization: `Bearer ${limitedToken}` }
    })).json();
    // An administrator sees no cards until a super administrator grants them.
    assert.deepEqual(await listAsLimitedAdmin(), []);
    const granted = await harness.api('/api/users/2/permissions', { method: 'PATCH', body: { permissions: [created.data.id], timeRules: {} } });
    assert.equal(granted.status, 200, granted.text);
    const limitedCards = await listAsLimitedAdmin();
    const limitedCard = limitedCards.find(item => Number(item.id) === Number(created.data.id));
    assert.equal('restoreOriginalPasswordCiphertext' in limitedCard, false);
    assert.equal(Boolean(limitedCard.hasRestoreOriginalPasswordCiphertext), true);
});

test('per-card Admin credentials are encrypted at rest and only revealed to the super administrator endpoint', async () => {
    await harness.api('/api/sso-config', {
        body: { name: 'Admin entry JAVA', baseUrl: '', configData: officialConfig('java') }
    });
    const password = 'ADMIN_ENTRY_PASSWORD_E2E';
    const cardPayload = {
            title: 'Admin entry card', subtitle: '', url: 'http://localhost:9289/ADMIN-ENTRY',
            category: 'E2E', statusText: '开放', description: '', color: 'blue', customIcon: '',
            logoBackground: 'transparent', unlockTime: '', lockTime: '', customPrompt: '',
            ssoMethod: 'java', classType: 1, manualCredentialEnabled: false,
            adminEntryEnabled: true, adminEntryUsername: 'Admin', adminEntryPassword: password
    };
    const created = await harness.api('/api/competitions', { body: cardPayload });
    assert.equal(created.status, 200, created.text);
    assert.doesNotMatch(created.text, new RegExp(password));

    const [stored] = await harness.rows(
        'SELECT admin_entry_credentials AS credentials FROM competitions WHERE id = ?',
        created.data.id
    );
    assert.match(stored.credentials, /^v1\./);
    assert.doesNotMatch(stored.credentials, new RegExp(password));

    const listed = await harness.api('/api/competitions');
    const card = listed.data.find(item => Number(item.id) === Number(created.data.id));
    assert.equal(card.adminEntryUsername, 'Admin');
    assert.equal(Boolean(card.hasAdminEntryPassword), true);
    assert.equal('adminEntryCredentials' in card, false);
    assert.doesNotMatch(listed.text, new RegExp(password));

    const revealed = await harness.api(`/api/sso/admin-credential/${created.data.id}`);
    assert.equal(revealed.status, 200, revealed.text);
    assert.equal(revealed.data.credential.label, 'Admin');
    assert.equal(revealed.data.credential.username, 'Admin');
    assert.equal(revealed.data.credential.password, password);
    assert.equal(revealed.response.headers.get('cache-control'), 'no-store');

    const preserved = await harness.api(`/api/competitions/${created.data.id}`, {
        method: 'PUT', body: { ...cardPayload, adminEntryPassword: '' }
    });
    assert.equal(preserved.status, 200, preserved.text);
    const revealedAgain = await harness.api(`/api/sso/admin-credential/${created.data.id}`);
    assert.equal(revealedAgain.data.credential.password, password);

    await harness.seedUser({ id: 2, username: 'limited-admin', role: 'admin' });
    const limitedToken = await harness.issueToken({ id: 2, username: 'limited-admin', role: 'admin' });
    const limitedResponse = await harness.miniflare.dispatchFetch(
        `http://marchcenter.local/api/sso/admin-credential/${created.data.id}`,
        { headers: { Authorization: `Bearer ${limitedToken}` } }
    );
    assert.equal(limitedResponse.status, 403);

    const prepared = await harness.api(`/api/sso/admin-entry/${created.data.id}/prepare`, { body: {} });
    assert.equal(prepared.status, 200, prepared.text);
    assert.equal(prepared.data.preparation.redirectUrl, `${cardPayload.url}/pages/admin/admin_index.html`);
    assert.equal(prepared.data.preparation.settleDelayMs, undefined);
    assert.doesNotMatch(prepared.text, new RegExp(password));

    const relayResponse = await harness.miniflare.dispatchFetch(
        `https://marchcenter.local${prepared.data.preparation.relayPath}`,
        { redirect: 'manual' }
    );
    assert.equal(relayResponse.status, 302, await relayResponse.text());
    const loginUrl = new URL(relayResponse.headers.get('location'));
    assert.equal(loginUrl.href, `${cardPayload.url}/checkLogin?username=Admin&password=${password}`);
    assert.equal((await harness.miniflare.dispatchFetch(
        `https://marchcenter.local${prepared.data.preparation.relayPath}`,
        { redirect: 'manual' }
    )).status, 410);
});

test('.NET Root entry redirects once to the platform-native encrypted GET login without revealing plaintext credentials', async () => {
    await harness.api('/api/sso-config', {
        body: { name: 'Root entry NET', baseUrl: '', configData: officialConfig('net') }
    });
    const username = 'ROOT_ENTRY_USER_E2E';
    const password = 'ROOT_ENTRY_PASSWORD_E2E';
    const cardUrl = 'http://localhost:9289/ROOT-ENTRY';
    const created = await harness.api('/api/competitions', {
        body: {
            title: 'Root entry card', subtitle: '', url: cardUrl,
            category: 'E2E', statusText: '开放', description: '', color: 'blue', customIcon: '',
            logoBackground: 'transparent', unlockTime: '', lockTime: '', customPrompt: '',
            ssoMethod: 'net', classType: 1, manualCredentialEnabled: false,
            adminEntryEnabled: true, adminEntryUsername: username, adminEntryPassword: password
        }
    });
    assert.equal(created.status, 200, created.text);

    const prepared = await harness.api(`/api/sso/admin-entry/${created.data.id}/prepare`, { body: {} });
    assert.equal(prepared.status, 200, prepared.text);
    assert.equal(prepared.response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(prepared.text, new RegExp(username));
    assert.doesNotMatch(prepared.text, new RegExp(password));
    assert.match(prepared.data.preparation.relayPath, /^\/api\/sso\/admin-entry\/relay\/[a-f0-9]{64}$/);
    assert.equal(prepared.data.preparation.relayProtocol, undefined);
    assert.equal(prepared.data.preparation.logoutUrl, undefined);
    assert.equal(prepared.data.preparation.redirectUrl, `${cardUrl}/Main/TeacherMain.aspx?GroupType=1`);
    assert.equal(prepared.data.preparation.settleDelayMs, undefined);

    const relayResponse = await harness.miniflare.dispatchFetch(
        `https://marchcenter.local${prepared.data.preparation.relayPath}`,
        { redirect: 'manual' }
    );
    assert.equal(relayResponse.status, 302, await relayResponse.text());
    assert.equal(relayResponse.headers.get('cache-control'), 'no-store, max-age=0');
    assert.equal(relayResponse.headers.get('referrer-policy'), 'no-referrer');
    const loginUrl = new URL(relayResponse.headers.get('location'));
    assert.equal(loginUrl.origin, new URL(cardUrl).origin);
    assert.equal(loginUrl.pathname, '/ROOT-ENTRY/Login.aspx');
    assert.equal(loginUrl.searchParams.get('op'), 'Login');
    assert.equal(loginUrl.searchParams.get('s'), 'out');
    assert.equal(decryptNetLoginField(loginUrl.searchParams.get('UserName')), username);
    assert.equal(decryptNetLoginField(loginUrl.searchParams.get('Password')), password);
    assert.equal(decryptNetLoginField(loginUrl.searchParams.get('VerifyCode')), '');
    assert.equal(loginUrl.searchParams.get('LoginIP'), '');
    assert.equal(loginUrl.searchParams.get('LoginCity'), '');

    const replayed = await harness.miniflare.dispatchFetch(
        `https://marchcenter.local${prepared.data.preparation.relayPath}`,
        { redirect: 'manual' }
    );
    assert.equal(replayed.status, 410);

    const revealed = await harness.api(`/api/sso/admin-credential/${created.data.id}`);
    assert.equal(revealed.data.credential.label, 'Root');

    await harness.seedUser({ id: 2, username: 'limited-admin', role: 'admin' });
    const limitedToken = await harness.issueToken({ id: 2, username: 'limited-admin', role: 'admin' });
    const limitedResponse = await harness.miniflare.dispatchFetch(
        `http://marchcenter.local/api/sso/admin-entry/${created.data.id}/prepare`,
        {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${limitedToken}`,
                'Content-Type': 'application/json'
            },
            body: '{}'
        }
    );
    assert.equal(limitedResponse.status, 403);
});

test('each method has one config and cards bind it automatically', async () => {
    const template = officialConfig('java', { officialBaseUrl: undefined, officialBaseUrlConfirmed: undefined });
    const first = await harness.api('/api/sso-config', {
        body: { name: 'JAVA 一号系统', baseUrl: '', configData: template }
    });
    const duplicate = await harness.api('/api/sso-config', {
        body: { name: 'JAVA 二号系统', baseUrl: '', configData: template }
    });
    assert.equal(duplicate.status, 409);
    assert.match(duplicate.data.error, /每种接入方式只保留一份配置/);
    const cardUrl = 'http://localhost:9289/JAVA-INSTANCE-TWO';
    const card = await harness.api('/api/competitions', {
        body: {
            title: 'Explicit instance', subtitle: '', url: cardUrl, category: 'E2E', statusText: '开放',
            description: '', color: 'blue', customIcon: '', logoBackground: 'transparent',
            unlockTime: '', lockTime: '', customPrompt: '',
            ssoMethod: 'java', classType: 1, manualCredentialEnabled: false
        }
    });
    assert.equal(card.status, 200);
    const rows = await harness.rows('SELECT id, config_data FROM sso_configs ORDER BY id');
    assert.equal(rows.length, 1);
    assert.equal(JSON.parse(rows[0].config_data).officialBaseUrl, undefined);
    const storedCard = (await harness.rows(
        'SELECT sso_config_id AS ssoConfigId FROM competitions WHERE id = ?', card.data.id
    ))[0];
    assert.equal(storedCard.ssoConfigId, first.data.id);
});

test('configuration API accepts address-less templates and rejects unsupported methods', async () => {
    const addressless = await harness.api('/api/sso-config', {
        body: {
            name: 'addressless official template', baseUrl: '', configData: { method: 'java' }
        }
    });
    assert.equal(addressless.status, 200);
    const unsupported = await harness.api('/api/sso-config', {
        body: { name: 'unsupported', baseUrl: '', configData: { method: 'unknown' } }
    });
    assert.equal(unsupported.status, 400);
    assert.match(unsupported.data.error, /不支持/);
    assert.equal((await harness.rows('SELECT * FROM sso_configs')).length, 1);
});

test('card save rejects full interface, query and trailing-slash addresses', async t => {
    const cases = [
        ['WSDL', 'http://localhost:9289/DS/NormWebService.asmx'],
        ['trailing slash', 'http://localhost:9289/DS/'],
        ['query', 'http://localhost:9289/DS?WSDL'],
        ['/open', 'http://localhost:9289/DS/open']
    ];
    for (const [label, url] of cases) {
        await t.test(label, async () => {
            const created = await harness.api('/api/sso-config', {
                body: { name: 'JAVA', baseUrl: '', configData: { method: 'java' } }
            });
            assert.equal(created.status, 200);
            const response = await harness.api('/api/competitions', {
                body: {
                    title: label, subtitle: '', url, category: 'E2E', statusText: '开放',
                    description: '', color: 'blue', customIcon: '', logoBackground: 'transparent',
                    unlockTime: '', lockTime: '', customPrompt: '', ssoMethod: 'java',
                    manualCredentialEnabled: false
                }
            });
            assert.equal(response.status, 400);
            assert.match(response.data.error, /officialBaseUrl|尾斜杠|WSDL|完整接口路径/i);
        });
    }
    assert.equal((await harness.rows('SELECT * FROM competitions')).length, 0);
});

test('official dry-run is zero-network and zero-write including auth presence state', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    const beforeUser = await harness.rows('SELECT last_seen_at, last_ip, user_agent FROM users WHERE id = 1');
    const response = await execute(competitionId, { loginRole: 'student' }, true);
    assert.equal(response.status, 200);
    assert.equal(response.data.success, true);
    assert.equal(harness.platform.state.requests.length, 0);
    assert.deepEqual(await statusRows(), []);
    assert.deepEqual(await harness.rows('SELECT * FROM user_workflow_status'), []);
    assert.deepEqual(await harness.rows('SELECT last_seen_at, last_ip, user_agent FROM users WHERE id = 1'), beforeUser);
});

test('official direct route returns the confirmed URL unchanged without remote calls', async () => {
    const staleSettingsAddress = 'http://localhost:9289/direct-entry';
    const cardUrl = 'http://localhost:9289/card-url?from=card';
    const { competitionId } = await routeConfig(officialConfig('direct', { officialBaseUrl: staleSettingsAddress }), {
        cardUrl
    });
    const response = await execute(competitionId);
    assert.equal(response.status, 200);
    assert.equal(response.data.redirectUrl, cardUrl);
    assert.equal(harness.platform.state.requests.length, 0);
    assert.equal((await statusRows()).length, 1);
});

test('official JAVA student train route performs token, sync and ticket in exact order', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    const response = await execute(competitionId, { loginRole: 'student' });
    assert.equal(response.status, 200);
    assert.deepEqual(operationNames(), ['tokenInfo', 'getUserName', 'trainingExamPaper']);
    assert.equal(operationNames().filter(name => name === 'tokenInfo').length, 1);
    assert.equal(response.data.redirectUrl,
        'http://localhost:9289/DS50108/open/enterIndex?u=student+ticket+%2B%25%26');
    assert.doesNotMatch(response.data.redirectUrl, /\/open\/open\//);
    assert.equal((await statusRows()).length, 1);
});

test('official JAVA second student entry resyncs the account and refreshes its ticket', async () => {
    // Like the teacher, the student account is synced on every entry, so one
    // deleted on the platform after it was marked ready is recreated.
    const { competitionId } = await routeConfig(officialConfig('java'));
    await execute(competitionId);
    harness.platform.state.requests.length = 0;
    const second = await execute(competitionId);
    assert.equal(second.data.accountWasReady, true);
    assert.deepEqual(operationNames(), ['tokenInfo', 'getUserName', 'trainingExamPaper']);
    assert.equal((await statusRows()).length, 1);
});

test('concurrent login attempts recheck readiness after acquiring the account lock', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    const originalFetch = harness.platform.fetch;
    harness.platform.fetch = async request => {
        if (new URL(request.url).pathname.endsWith('/getUserName')) await delay(150);
        return originalFetch(request);
    };
    try {
        const results = await Promise.all([execute(competitionId), execute(competitionId)]);
        assert.deepEqual(results.map(result => result.status), [200, 200]);
        assert.deepEqual(results.map(result => result.data.accountWasReady).sort(), [false, true]);
        // Each student entry syncs its account; the readiness recheck still
        // decides which request reports the first creation.
        assert.equal(operationNames().filter(name => name === 'getUserName').length, 2);
    } finally { harness.platform.fetch = originalFetch; }
});

test('the SSE launch reports the Worker deadline and a retry can enter normally', async () => {
    const local = await createProductionHarness({ bindings: { SSO_LAUNCH_TIMEOUT_MS: '300' } });
    try {
        const configId = await local.seedConfig(officialConfig('java'));
        const competitionId = await local.seedCompetition({ configId, method: 'java' });
        const originalFetch = local.platform.fetch;
        local.platform.fetch = async request => {
            if (new URL(request.url).pathname.endsWith('/trainingExamPaper')) await delay(900);
            return originalFetch(request);
        };
        const launch = () => local.api('/api/sso/execute/stream', { body: { competitionId } });
        const timedOut = await launch();
        assert.match(timedOut.text, /event: error\ndata: .*"status":504,"code":"sso_timeout"/);
        assert.doesNotMatch(timedOut.text, /event: result/);
        assert.deepEqual(await local.rows('SELECT * FROM user_platform_account_status'), []);
        local.platform.fetch = originalFetch;
        const retry = await launch();
        assert.match(retry.text, /event: result/);
        assert.equal((await local.rows('SELECT * FROM user_platform_account_status')).length, 1);
    } finally { await local.dispose(); }
});

test('JAVA login repair immediately resyncs teacher, primary student and additional students', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await harness.run(
        `INSERT INTO user_competition_student_accounts
            (user_id, competition_id, student_index, account_name, status)
         VALUES (1, ?, 2, 'mse2e-admin2', 'ready')`,
        competitionId
    );

    const repair = await harness.api(`/api/sso/account-readiness/${competitionId}/repair`, { body: {} });
    assert.equal(repair.status, 200, JSON.stringify(repair.data));
    assert.equal(repair.data.mode, 'java_repaired');
    assert.deepEqual(repair.data.repaired, [
        { loginRole: 'teacher', studentIndex: 1 },
        { loginRole: 'student', studentIndex: 1 },
        { loginRole: 'student', studentIndex: 2 }
    ]);
    assert.deepEqual(operationNames(), [
        'tokenInfo', 'getLoginTeacherName', 'getUserName',
        'tokenInfo', 'getUserName', 'trainingExamPaper',
        'tokenInfo', 'getUserName', 'trainingExamPaper'
    ]);
    assert.deepEqual((await statusRows()).map(row => [row.login_role, row.student_index]), [
        ['student', 1], ['student', 2], ['teacher', 1]
    ]);

    harness.platform.state.requests.length = 0;
    const teacher = await execute(competitionId, { loginRole: 'teacher' });
    assert.equal(teacher.status, 200, JSON.stringify(teacher.data));
    assert.equal(teacher.data.accountWasReady, true);
    assert.deepEqual(operationNames(), ['tokenInfo', 'getLoginTeacherName']);

    harness.platform.state.requests.length = 0;
    const student = await execute(competitionId, { loginRole: 'student' });
    assert.equal(student.status, 200, JSON.stringify(student.data));
    assert.equal(student.data.accountWasReady, true);
    assert.deepEqual(operationNames(), ['tokenInfo', 'getUserName', 'trainingExamPaper']);
});

test('a failed student repair keeps readiness and the next repair can target only that student', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    assert.equal((await execute(competitionId, { loginRole: 'student' })).status, 200);
    const repair = body => harness.api(`/api/sso/account-readiness/${competitionId}/repair`, { body });
    harness.platform.queueJava('trainingExamPaper', new Error('fixture platform unavailable'));
    const partial = await repair({});
    assert.equal(partial.status, 200, partial.text);
    assert.equal(partial.data.success, false);
    assert.deepEqual(partial.data.repaired, [{ loginRole: 'teacher', studentIndex: 1 }]);
    const targets = partial.data.failed.map(({ loginRole, studentIndex }) => ({ loginRole, studentIndex }));
    assert.deepEqual(targets, [{ loginRole: 'student', studentIndex: 1 }]);
    assert.deepEqual((await statusRows()).map(row => row.login_role), ['student', 'teacher']);
    harness.platform.state.requests.length = 0;
    const retry = await repair({ targets });
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.data.success, true);
    assert.deepEqual(retry.data.repaired, targets);
    assert.deepEqual(operationNames(), ['tokenInfo', 'getUserName', 'trainingExamPaper']);
});

test('silent preparation requires personal entry history, repairs missing accounts and never returns a ticket', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    const prepare = loginRole => harness.api('/api/sso/prepare', { body: { competitionId, loginRole } });
    assert.equal((await prepare('teacher')).status, 409);
    assert.deepEqual(operationNames(), []);
    assert.equal((await execute(competitionId)).status, 200);
    assert.equal((await prepare('student')).status, 409, 'a readiness marker alone is not entry history');
    assert.equal((await harness.api(`/api/competitions/${competitionId}/complete`, { body: {} })).status, 200);
    harness.platform.state.groups.clear();
    harness.platform.state.students.clear();
    harness.platform.state.requests.length = 0;
    assert.deepEqual((await prepare('teacher')).data, { success: true });
    assert.deepEqual((await prepare('student')).data, { success: true });
    assert.deepEqual(operationNames(), ['IsGroupExisted', 'AddTrainGroup', 'IsTeacherExisted', 'AddTeacher',
        'IsGroupExisted', 'IsStuExisted', 'AddStudent']);
    harness.platform.state.requests.length = 0;
    assert.equal((await execute(competitionId)).status, 200);
    assert.equal((await execute(competitionId, { loginRole: 'teacher' })).status, 200);
    assert.deepEqual(operationNames(), []);
    await harness.run('INSERT INTO user_class_removals (user_id, competition_id) VALUES (1, ?)', competitionId);
    assert.equal((await prepare('student')).status, 409);
    assert.deepEqual(operationNames(), []);
});

test('silent checks respect student permissions and their teacher’s class removal', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    const student = { id: 22, username: 'prepare-student', role: 'student' };
    await harness.seedUser(student);
    const token = await harness.issueToken(student);
    const prepare = loginRole => harness.api('/api/sso/prepare', {
        body: { competitionId, loginRole }, headers: { Authorization: `Bearer ${token}` }
    });
    await harness.run("INSERT INTO classes (id, name, teacher_user_id) VALUES (22, 'prepare fixture', 1)");
    try {
        await harness.run('UPDATE users SET class_id = 22 WHERE id = 22');
        await harness.run('INSERT INTO user_access_policies (user_id, configured) VALUES (22, 1)');
        await harness.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (22, ?)', competitionId);
        await harness.run('INSERT INTO user_workflow_status (user_id, competition_id) VALUES (22, ?)', competitionId);
        await harness.run('INSERT INTO user_class_removals (user_id, competition_id) VALUES (1, ?)', competitionId);
        assert.equal((await prepare('teacher')).status, 403);
        assert.equal((await prepare('student')).status, 409);
        assert.deepEqual(operationNames(), []);
        await harness.run('DELETE FROM user_class_removals WHERE user_id = 1');
        assert.equal((await prepare('student')).status, 200);
        assert.deepEqual(operationNames(), ['IsGroupExisted', 'AddTrainGroup', 'IsStuExisted', 'AddStudent']);
    } finally {
        await harness.run('DELETE FROM user_permissions WHERE user_id = 22');
        await harness.run('DELETE FROM user_access_policies WHERE user_id = 22');
        await harness.run('DELETE FROM users WHERE id = 22');
        await harness.run('DELETE FROM classes WHERE id = 22');
    }
});

test('silent preparation uses each class member’s own current permissions even with history on both cards', async () => {
    const { competitionId: teacherCard } = await routeConfig(officialConfig('net'));
    const { competitionId: studentCard } = await routeConfig(officialConfig('java'));
    const members = [
        { id: 23, username: 'scope-teacher', role: 'teacher', allowed: teacherCard, denied: studentCard },
        { id: 24, username: 'scope-student', role: 'student', allowed: studentCard, denied: teacherCard }
    ];
    try {
        for (const user of members) {
            await harness.seedUser(user);
            await harness.run('INSERT INTO user_access_policies (user_id, configured) VALUES (?, 1)', user.id);
            await harness.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (?, ?)', user.id, user.allowed);
            await harness.run('INSERT INTO user_workflow_status (user_id, competition_id) VALUES (?, ?), (?, ?)',
                user.id, teacherCard, user.id, studentCard);
        }
        await harness.run("INSERT INTO classes (id, name, teacher_user_id) VALUES (23, 'permission fixture', 23)");
        await harness.run('UPDATE users SET class_id = 23 WHERE id = 24');
        for (const user of members) {
            const headers = { Authorization: `Bearer ${await harness.issueToken(user)}` };
            const catalog = await harness.api('/api/competitions', { method: 'GET', headers });
            assert.deepEqual(catalog.data.map(card => card.id), [user.allowed]);
            const prepare = competitionId => harness.api('/api/sso/prepare', {
                headers, body: { competitionId, loginRole: user.role }
            });
            harness.platform.state.requests.length = 0;
            assert.equal((await prepare(user.denied)).status, 403);
            assert.deepEqual(operationNames(), []);
            assert.equal((await prepare(user.allowed)).status, 200);
            assert.ok(operationNames().length > 0);
            // A queued request may arrive after the card was revoked.
            await harness.run('DELETE FROM user_permissions WHERE user_id = ?', user.id);
            harness.platform.state.requests.length = 0;
            assert.equal((await prepare(user.allowed)).status, 403);
            assert.deepEqual(operationNames(), []);
        }
    } finally {
        await harness.run('DELETE FROM user_permissions WHERE user_id IN (23, 24)');
        await harness.run('DELETE FROM user_access_policies WHERE user_id IN (23, 24)');
        await harness.run('DELETE FROM users WHERE id IN (23, 24)');
        await harness.run('DELETE FROM classes WHERE id = 23');
    }
});

for (const method of ['net', 'commerce', 'marketing', 'managementAccounting', 'enterpriseManagement', 'crossBorderCommerce']) {
    test(`silent batch for ${method} checks one class, queries students together and creates only missing accounts`, async () => {
        const { competitionId } = await routeConfig(officialConfig(method));
        await harness.api(`/api/competitions/${competitionId}/complete`, { body: {} });
        await harness.run(
            `INSERT INTO user_competition_student_accounts (user_id, competition_id, student_index, account_name, status)
             VALUES (1, ?, 2, 'existing2', 'ready'), (1, ?, 4, 'missing4', 'ready')`, competitionId, competitionId);
        harness.platform.state.students.add('existing2');
        const prepare = () => harness.api('/api/sso/prepare', {
            body: { competitionId, loginRole: 'teacher', includeStudents: true, studentList: ['untrusted'] }
        });
        assert.deepEqual((await prepare()).data, { success: true, studentIndexes: [1, 2, 4] });
        assert.deepEqual(operationNames(), ['IsGroupExisted', method === 'crossBorderCommerce' ? 'AddGroup' : 'AddTrainGroup',
            'IsTeacherExisted', 'AddTeacher', 'IsStuExisted', 'AddStudent']);
        const add = harness.platform.state.requests.at(-1);
        assert.match(add.body, /missing4/);
        assert.doesNotMatch(add.body, /existing2|untrusted/);
        assert.equal(harness.platform.state.students.size, 3);
        assert.deepEqual((await statusRows()).map(row => row.login_role + row.student_index).sort(),
            ['student1', 'student2', 'student4', 'teacher1']);
        harness.platform.state.requests.length = 0;
        assert.equal((await prepare()).status, 200);
        assert.deepEqual(operationNames(), ['IsGroupExisted', 'IsTeacherExisted', 'IsStuExisted']);
        harness.platform.state.requests.length = 0;
        assert.equal((await execute(competitionId, { loginRole: 'student', studentIndex: 4 })).status, 200);
        assert.deepEqual(operationNames(), []);
    });
}

test('silent batch does not publish ready markers for an incomplete student creation', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    await harness.api(`/api/competitions/${competitionId}/complete`, { body: {} });
    harness.platform.queueSoap('AddStudent', success([]));
    const response = await harness.api('/api/sso/prepare', {
        body: { competitionId, loginRole: 'teacher', includeStudents: true }
    });
    assert.ok(response.status >= 400);
    assert.deepEqual(await statusRows(), []);
});

// The mock platform answers HTTP 500 when a queued answer throws.
test('a silent check that hits a platform server error keeps its text and says whose side failed', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    assert.equal((await execute(competitionId)).status, 200);
    assert.equal((await harness.api(`/api/competitions/${competitionId}/complete`, { body: {} })).status, 200);
    harness.platform.queueSoap('IsGroupExisted', new Error('fixture platform unavailable'));
    const response = await harness.api('/api/sso/prepare', { body: { competitionId, loginRole: 'teacher' } });
    assert.equal(response.status, 502, response.text);
    assert.deepEqual(response.data, { error: '平台账号检查未完成', cause: 'platform_error', side: 'platform' });
});

test('adding a student account names the platform side when the platform server fails', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    harness.platform.queueJava('getUserName', new Error('fixture platform unavailable'));
    const response = await harness.api(`/api/sso/student-accounts/${competitionId}`, { body: {} });
    assert.equal(response.status, 502, response.text);
    assert.equal(response.data.cause, 'platform_error');
    assert.equal(response.data.side, 'platform');
    assert.match(response.data.error, /竞赛平台服务器出错了（HTTP 500）.*不是你的网络问题/);
    assert.equal(response.data.platformDetail, undefined);
    assert.deepEqual(await harness.rows(
        'SELECT * FROM user_competition_student_accounts WHERE competition_id = ?', competitionId), []);
});

test('a refused student delete keeps the action words and says the platform gave no reason', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await harness.run(`INSERT INTO user_competition_student_accounts (user_id, competition_id, student_index, account_name, status)
        VALUES (1, ?, 2, 'student-child-2', 'ready')`, competitionId);
    harness.platform.queueJava('delStudentDataQueue', { code: 10010, succ: false, data: null });
    const response = await harness.api(`/api/sso/student-accounts/${competitionId}/2`, { method: 'DELETE' });
    assert.equal(response.status, 502, response.text);
    assert.deepEqual(response.data, {
        error: '远程学生删除失败，竞赛平台没有说明原因', cause: 'platform_rejected', side: 'platform'
    });
    assert.equal((await harness.rows('SELECT * FROM user_competition_student_accounts WHERE competition_id = ?', competitionId)).length, 1);
});

for (const method of ['net', 'java']) {
    test(`ITMC官方 ${method} refuses background requests and verifies on every click`, async () => {
        const { competitionId } = await routeConfig(officialConfig(method));
        await harness.run("UPDATE competitions SET category = 'ITMC官方' WHERE id = ?", competitionId);
        await harness.api(`/api/competitions/${competitionId}/complete`, { body: {} });
        for (const loginRole of ['teacher', 'student']) {
            const body = { competitionId, context: { loginRole }, prepared: true };
            assert.equal((await harness.api('/api/sso/execute', { body })).status, 200);
            harness.platform.state.requests.length = 0;
            const denied = await harness.api('/api/sso/prepare', { body: { competitionId, loginRole, includeStudents: true } });
            assert.equal(denied.status, 409);
            assert.deepEqual(operationNames(), []);
            const response = await harness.api('/api/sso/execute/stream', { body });
            assert.deepEqual([...response.text.matchAll(/event: stage\ndata: (.+)/g)].map(match => JSON.parse(match[1]).stage),
                ['check_connection', 'check_class', 'create_account', 'prepare_entry']);
            assert.match(response.text, /event: result/);
            assert.ok(operationNames().includes(method === 'java' ? 'getUserName' : 'IsGroupExisted'));
        }
    });
}

test('silent Java student sync leaves ticket issuance to the click', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await harness.api(`/api/competitions/${competitionId}/complete`, { body: {} });
    const prepared = await harness.api('/api/sso/prepare', { body: { competitionId, loginRole: 'student' } });
    assert.deepEqual(prepared.data, { success: true });
    assert.deepEqual(operationNames(), ['tokenInfo', 'getUserName']);
    harness.platform.state.requests.length = 0;
    const launch = await harness.api('/api/sso/execute', { body: { competitionId, prepared: true } });
    assert.equal(launch.status, 200, launch.text);
    assert.deepEqual(operationNames(), ['tokenInfo', 'trainingExamPaper']);
});

test('official JAVA token is reused across production requests in one Worker isolate', async () => {
    // The regular route harness keeps requests isolated so its historical
    // operation-order tests remain deterministic.  This dedicated harness
    // enables the actual Worker composition cache and still uses only the
    // loopback mock platform.
    const cacheHarness = await createProductionHarness({ officialTokenCacheScope: 'isolate' });
    try {
        const config = officialConfig('java');
        const configId = await cacheHarness.seedConfig(config);
        const competitionId = await cacheHarness.seedCompetition({
            configId, method: 'java', url: config.officialBaseUrl
        });
        const executeCached = () => cacheHarness.api('/api/sso/execute', {
            body: { competitionId, context: { loginRole: 'student' } }
        });

        const first = await executeCached();
        assert.equal(first.status, 200, JSON.stringify(first.data));
        assert.deepEqual(
            cacheHarness.platform.state.requests.map(request => request.operationName),
            ['tokenInfo', 'getUserName', 'trainingExamPaper']
        );

        cacheHarness.platform.state.requests.length = 0;
        const second = await executeCached();
        assert.equal(second.status, 200, JSON.stringify(second.data));
        assert.deepEqual(
            cacheHarness.platform.state.requests.map(request => request.operationName),
            ['getUserName', 'trainingExamPaper']
        );
    } finally {
        await cacheHarness.dispose();
    }
});

test('paasV2 SSE uses one task entry for students and teachers with separate account caches', async () => {
    const frontendOrigin = 'https://app.example.invalid';
    const cacheHarness = await createProductionHarness({
        officialTokenCacheScope: 'isolate', bindings: { CORS_ORIGINS: frontendOrigin }
    });
    try {
        const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
        const pem = publicKey.export({ type: 'spki', format: 'pem' });
        const apiBaseUrl = 'https://localhost:9289/agent-practice';
        const jumpBaseUrl = `${apiBaseUrl}/enter`;
        const config = {
            method: 'paasV2', apiBaseUrl, jumpBaseUrl, externalPublicKey: pem, publicKey: pem,
            productId: 'E2E', softwareUnique: 'e2e-training', plugFlag: 'e2e-task',
            returnUrl: 'http://marchcenter.local/dashboard?view=tasks&agentTaskId=0#legacy'
        };
        const configId = await cacheHarness.seedConfig(config);
        const competitionId = await cacheHarness.seedCompetition({
            configId, method: 'paasV2', url: jumpBaseUrl
        });
        const sessionTokens = {};
        for (const [id, role] of [[2, 'student'], [3, 'teacher']]) {
            const user = { id, username: `e2e-agent-${role}`, role };
            await cacheHarness.seedUser(user);
            await cacheHarness.run('INSERT INTO user_access_policies (user_id, configured) VALUES (?, 1)', id);
            await cacheHarness.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (?, ?)', id, competitionId);
            sessionTokens[role] = await cacheHarness.issueToken(user);
        }
        cacheHarness.platform.queueJava('GetTokenInfo', [success('mock-student'), success('mock-teacher')]);

        function verifyReturnUrl(postForm, expected) {
            const ciphertext = Buffer.from(postForm.fields.data, 'base64');
            const plaintext = [];
            for (let offset = 0; offset < ciphertext.length; offset += 128) {
                plaintext.push(privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING },
                    ciphertext.subarray(offset, offset + 128)));
            }
            assert.equal(JSON.parse(Buffer.concat(plaintext).toString('utf8')).returnUrl, expected);
        }

        async function launch(sessionToken, loginRole = 'student') {
            const response = await cacheHarness.api('/api/sso/execute/stream', {
                body: { competitionId, context: { loginRole, competitionId: -1, returnUrl: 'https://other.invalid/' } },
                headers: { Authorization: `Bearer ${sessionToken}` }
            });
            assert.equal(response.status, 200, response.text);
            assert.match(response.response.headers.get('cache-control') || '', /\bno-store\b/);
            const result = response.text.match(/event: result\ndata: (.+)/);
            assert.ok(result, response.text);
            const { postForm } = JSON.parse(result[1]).data;
            assert.equal(postForm.action, jumpBaseUrl);
            assert.equal(postForm.method, 'POST');
            verifyReturnUrl(postForm, `http://marchcenter.local/?view=tasks&agentTaskId=${competitionId}`);
            return postForm.fields.platformToken;
        }

        assert.equal(await launch(sessionTokens.student), 'mock-student');
        assert.equal(await launch(sessionTokens.student), 'mock-student');
        assert.equal(await launch(sessionTokens.teacher), 'mock-teacher');
        assert.equal(await launch(sessionTokens.teacher, 'teacher'), 'mock-teacher');
        await cacheHarness.run('UPDATE sso_configs SET config_data = ? WHERE id = ?',
            JSON.stringify({ ...config, returnUrl: 'https://other.invalid/dashboard' }), configId);
        const jsonLaunch = await cacheHarness.api('/api/sso/execute', {
            body: { competitionId }, headers: { Authorization: `Bearer ${sessionTokens.student}` }
        });
        assert.equal(jsonLaunch.status, 200, jsonLaunch.text);
        verifyReturnUrl(jsonLaunch.data.postForm, `http://marchcenter.local/?agentTaskId=${competitionId}`);
        const crossOrigin = await cacheHarness.api('/api/sso/execute', {
            body: { competitionId }, headers: { Authorization: `Bearer ${sessionTokens.student}`, Origin: frontendOrigin }
        });
        assert.equal(crossOrigin.status, 200, crossOrigin.text);
        verifyReturnUrl(crossOrigin.data.postForm, `${frontendOrigin}/?agentTaskId=${competitionId}`);
        const untrusted = await cacheHarness.api('/api/sso/execute', {
            body: { competitionId }, headers: { Origin: 'https://other.invalid' }
        });
        assert.equal(untrusted.status, 403);
        assert.deepEqual(
            cacheHarness.platform.state.requests.map(request => request.operationName),
            ['GetTokenInfo', 'GetTokenInfo']
        );
        const readiness = await cacheHarness.rows(
            'SELECT user_id, login_role FROM user_platform_account_status WHERE competition_id = ? ORDER BY user_id',
            competitionId
        );
        assert.deepEqual(readiness.map(row => [row.user_id, row.login_role]), [[2, 'student'], [3, 'student']]);
    } finally {
        await cacheHarness.dispose();
    }
});

test('official JAVA exam and teacher production routes select their confirmed operation sequences', async t => {
    await t.test('exam', async () => {
        const { competitionId } = await routeConfig(officialConfig('java', { trainOrExam: 'exam' }));
        await execute(competitionId);
        assert.deepEqual(operationNames(), ['tokenInfo', 'getUserName', 'trainingExamPaperV2']);
    });
    await harness.reset();
    await t.test('teacher', async () => {
        const { competitionId } = await routeConfig(officialConfig('java'));
        const response = await execute(competitionId, { loginRole: 'teacher' });
        assert.deepEqual(operationNames(), ['tokenInfo', 'getLoginTeacherName', 'getUserName']);
        const teacherLookup = harness.platform.state.requests.find(item => item.operationName === 'getLoginTeacherName');
        const studentSync = harness.platform.state.requests.find(item => item.operationName === 'getUserName');
        assert.equal(teacherLookup.body.u, 'mce2e-admin');
        assert.equal(studentSync.body.u, 'mcse2e-admin1');
        assert.match(
            response.data.redirectUrl,
            /\/open\/teacherIndex\?needTheoryScore=1&teacherUserName=teacher\+ticket\+%2B%25%26&className=/
        );
        assert.doesNotMatch(response.data.redirectUrl, /\/open\/open\//);
    });
});

test('official JAVA 10011 reruns whole method once and writes readiness once', async () => {
    harness.platform.queueJava('trainingExamPaper', [
        success(null, { code: 10011, succ: false, message: 'token expired' }),
        success('after retry +')
    ]);
    const { competitionId } = await routeConfig(officialConfig('java'));
    const response = await execute(competitionId);
    assert.equal(response.status, 200);
    assert.deepEqual(operationNames(), [
        'tokenInfo', 'getUserName', 'trainingExamPaper',
        'tokenInfo', 'getUserName', 'trainingExamPaper'
    ]);
    assert.equal((await statusRows()).length, 1);
});

test('three JAVA 10011 failures return route error without readiness or another execution path', async () => {
    harness.platform.queueJava('trainingExamPaper', Array.from({ length: 3 }, () =>
        success(null, { code: 10011, succ: false, message: 'expired' })));
    const { competitionId } = await routeConfig(officialConfig('java'));
    const response = await execute(competitionId);
    assert.equal(response.status, 500);
    assert.equal(response.data.code, 'internal_error');
    assert.equal(operationNames().filter(name => name === 'trainingExamPaper').length, 3);
    assert.equal(operationNames().filter(name => name === 'tokenInfo').length, 3);
    assert.deepEqual(await statusRows(), []);
});

test('SOAP returns to the allowed MCGo dashboard regardless of caller-supplied URLs', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    const response = await harness.api('/api/sso/execute', {
        headers: { Origin: 'https://mcgo.app' },
        body: { competitionId, context: { soapReturnUrl: 'https://example.invalid/', returnUrl: '/settings' } }
    });
    assert.equal(response.status, 200);
    assert.deepEqual(new URL(response.data.redirectUrl).searchParams.getAll('returnUrl'), ['https://mcgo.app/']);
});

for (const method of ['net', 'marketing', 'commerce']) {
    test(`official ${method} second entry uses the local ready-account fast path`, async () => {
        const { competitionId } = await routeConfig(officialConfig(method));
        if (method === 'net') {
            await harness.run(
                `INSERT INTO user_competition_student_accounts
                    (user_id, competition_id, student_index, account_name, status)
                 VALUES (1, ?, 2, 'mse2e-admin2', 'ready')`,
                competitionId
            );
        }
        const first = await execute(competitionId);
        assert.equal(first.status, 200);
        assert.deepEqual(operationNames(), ['IsGroupExisted', 'AddTrainGroup', 'IsStuExisted', 'AddStudent']);
        assert.match(first.data.redirectUrl, /\/Login\.aspx\?type=itmc&data=[A-F0-9]+&returnUrl=http%3A%2F%2Fmarchcenter\.local%2F$/);
        harness.platform.state.requests.length = 0;
        const second = await execute(competitionId);
        assert.equal(second.data.accountWasReady, true);
        assert.deepEqual(operationNames(), []);
        assert.match(second.data.redirectUrl, /\/Login\.aspx\?type=itmc&data=[A-F0-9]+&returnUrl=http%3A%2F%2Fmarchcenter\.local%2F$/);
        assert.equal((await statusRows()).length, 1);

        harness.platform.state.requests.length = 0;
        const repair = await harness.api(`/api/sso/account-readiness/${competitionId}/repair`, { body: {} });
        assert.equal(repair.status, 200, JSON.stringify(repair.data));
        assert.equal(repair.data.mode, 'soap_repaired');
        const expectedRepaired = [
            { loginRole: 'teacher', studentIndex: 1 },
            { loginRole: 'student', studentIndex: 1 }
        ];
        if (method === 'net') expectedRepaired.push({ loginRole: 'student', studentIndex: 2 });
        assert.deepEqual(repair.data.repaired, expectedRepaired);
        const expectedRepairOperations = [
            'IsGroupExisted', 'IsTeacherExisted', 'AddTeacher', 'IsStuExisted',
            'IsGroupExisted', 'IsStuExisted'
        ];
        if (method === 'net') expectedRepairOperations.push('IsGroupExisted', 'IsStuExisted', 'AddStudent');
        assert.deepEqual(operationNames(), expectedRepairOperations);
        const expectedReadyRows = [
            ['student', 1], ['teacher', 1]
        ];
        if (method === 'net') expectedReadyRows.splice(1, 0, ['student', 2]);
        assert.deepEqual((await statusRows()).map(row => [row.login_role, row.student_index]), expectedReadyRows);

        harness.platform.state.requests.length = 0;
        const verifiedAgain = await execute(competitionId);
        assert.equal(verifiedAgain.status, 200, JSON.stringify(verifiedAgain.data));
        assert.equal(verifiedAgain.data.accountWasReady, true);
        assert.deepEqual(operationNames(), []);
        assert.equal((await statusRows()).length, method === 'net' ? 3 : 2);
    });
}

test('student role cannot clear an account readiness marker', async () => {
    const { competitionId } = await routeConfig(officialConfig('commerce'));
    await harness.seedUser({ id: 2, username: 'e2e-student', role: 'student' });
    const studentToken = await harness.issueToken({ id: 2, username: 'e2e-student', role: 'student' });
    const response = await harness.api(`/api/sso/account-readiness/${competitionId}/repair`, {
        body: {}, headers: { Authorization: `Bearer ${studentToken}` }
    });
    assert.equal(response.status, 403);
});

for (const [method, addGroupOperation] of [
    ['managementAccounting', 'AddTrainGroup'],
    ['crossBorderCommerce', 'AddGroup'],
    ['enterpriseManagement', 'AddTrainGroup']
]) {
    test(`official ${method} runs through the production route with its own profile`, async () => {
        const { competitionId } = await routeConfig(officialConfig(method));
        const [storedConfig] = await harness.rows(
            'SELECT sc.config_data AS configData FROM competitions c JOIN sso_configs sc ON sc.id = c.sso_config_id WHERE c.id = ?',
            competitionId
        );
        assert.equal(JSON.parse(storedConfig.configData).method, method);
        const response = await execute(competitionId);
        assert.equal(response.status, 200, JSON.stringify(response.data));
        assert.deepEqual(operationNames(), [
            'IsGroupExisted', addGroupOperation, 'IsStuExisted', 'AddStudent'
        ]);
        assert.match(response.data.redirectUrl, /\/Login\.aspx\?type=itmc&data=[A-F0-9]+&returnUrl=http%3A%2F%2Fmarchcenter\.local%2F$/);
    });
}

test('official student-account deletion stays on the selected official adapter', async t => {
    for (const [method, expectedOperations] of [
        ['java', ['tokenInfo', 'delStudentDataQueue']],
        ['managementAccounting', ['MarkStuDeleted']]
    ]) {
        await t.test(method, async () => {
            await harness.reset();
            const { competitionId } = await routeConfig(officialConfig(method));
            await harness.run(
                `INSERT INTO user_competition_student_accounts
                 (user_id, competition_id, student_index, account_name, status)
                 VALUES (1, ?, 2, 'student-child-2', 'ready')`,
                competitionId
            );
            const response = await harness.api(`/api/sso/student-accounts/${competitionId}/2`, {
                method: 'DELETE'
            });
            assert.equal(response.status, 200, JSON.stringify(response.data));
            assert.deepEqual(operationNames(), expectedOperations);
            assert.deepEqual(await harness.rows(
                'SELECT * FROM user_competition_student_accounts WHERE competition_id = ?', competitionId
            ), []);
        });
    }
});

test('official SOAP teacher route and classType 1/2/3 use exact operations', async t => {
    for (const [classType, addOperation] of [[1, 'AddTrainGroup'], [2, 'AddAppraisalGroup'], [3, 'AddMegagameGroup']]) {
        await t.test(`classType ${classType}`, async () => {
            await harness.reset();
            const { competitionId } = await routeConfig(officialConfig('net', { classType }), { classType });
            const response = await execute(competitionId, { loginRole: 'teacher' });
            assert.equal(response.status, 200);
            assert.deepEqual(operationNames(), [
                'IsGroupExisted', addOperation, 'IsTeacherExisted', 'AddTeacher', 'IsStuExisted', 'AddStudent'
            ]);
            assert.match(
                response.data.redirectUrl,
                /\/Login\.aspx\?type=itmc&data=[^&]+&needTheoryScore=1&returnUrl=http%3A%2F%2Fmarchcenter\.local%2F$/
            );
        });
    }
});

test('marketing production route sends the confirmed six AddStudent parameters', async () => {
    const { competitionId } = await routeConfig(officialConfig('marketing', { maxRunYear: 0, autoDeal: false }));
    await execute(competitionId);
    const request = harness.platform.state.requests.find(item => item.operationName === 'AddStudent');
    const xml = request.body;
    const tags = ['studentList', 'groupID', 'st', 'ed', 'maxRunYear', 'autoDeal'];
    let cursor = -1;
    for (const tag of tags) {
        const next = xml.indexOf(`<${tag}>`);
        assert.ok(next > cursor, `${tag} 参数顺序错误`);
        cursor = next;
    }
    assert.match(xml, /<maxRunYear>0<\/maxRunYear><autoDeal>false<\/autoDeal>/);
});

test('unknown SOAP existence response neither creates account nor writes readiness nor continues', async () => {
    harness.platform.queueSoap('IsStuExisted', success({ unexpected: true }));
    const { competitionId } = await routeConfig(officialConfig('net'));
    const response = await execute(competitionId);
    assert.equal(response.status, 500);
    assert.deepEqual(operationNames(), ['IsGroupExisted', 'AddTrainGroup', 'IsStuExisted']);
    assert.equal(operationNames().includes('AddStudent'), false);
    assert.equal(harness.platform.state.requests.some(item => item.method === 'GET'), false);
    assert.deepEqual(await statusRows(), []);
});

test('captured AddTeacher failure may continue per official behavior and only final success writes readiness', async () => {
    harness.platform.queueSoap('AddTeacher', success([], { code: 10010, succ: false, message: 'ignored by official' }));
    const { competitionId } = await routeConfig(officialConfig('net'));
    const response = await execute(competitionId, { loginRole: 'teacher' });
    assert.equal(response.status, 200);
    assert.deepEqual(operationNames(), [
        'IsGroupExisted', 'AddTrainGroup', 'IsTeacherExisted', 'AddTeacher', 'IsStuExisted', 'AddStudent'
    ]);
    assert.equal((await statusRows()).length, 1);
});

test('production SSE stages are idempotent across whole-method retry', async () => {
    harness.platform.queueJava('trainingExamPaper', [
        success(null, { code: 10011, succ: false }), success('retry ticket')
    ]);
    const { competitionId } = await routeConfig(officialConfig('java'));
    const response = await harness.api('/api/sso/execute/stream', {
        body: { competitionId, context: { loginRole: 'student' } }
    });
    assert.equal(response.status, 200);
    const stages = [...response.text.matchAll(/event: stage\ndata: (.+)/g)]
        .map(match => JSON.parse(match[1]).stage);
    assert.equal(stages.filter(stage => stage === 'check_connection').length, 1);
    assert.equal(stages.filter(stage => stage === 'check_class').length, 1);
    assert.equal(stages.filter(stage => stage === 'create_account').length, 1);
    assert.equal(stages.filter(stage => stage === 'prepare_entry').length, 1);
    assert.match(response.text, /正在核对平台班级/);
    assert.match(response.text, /正在检查账号，缺失时自动创建/);
    assert.match(response.text, /event: result/);
});

test('responses, errors, dry-run and logs contain no credentials or platform token', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    const dryRun = await execute(competitionId, {}, true);
    const successResponse = await execute(competitionId);
    const storedStatus = await statusRows();
    const auditValue = JSON.stringify({
        dryRun: dryRun.data,
        success: { ...successResponse.data, redirectUrl: '[REQUIRED-REDIRECT-REDACTED]' },
        logs: harness.logs,
        requests: harness.platform.state.requests.map(item => ({ ...item, body: '[REDACTED]' })),
        storedStatus
    });
    for (const secret of Object.values(E2E_SECRETS)) assert.doesNotMatch(auditValue, new RegExp(secret));
    assert.equal(storedStatus.length, 1);
});

test('official class remove deletes the remote class and marks the card ghost', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    harness.platform.queueSoap('IsGroupExisted', success('group-1'));
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 200);
    assert.equal(response.data.success, true);
    assert.equal(response.data.deleted, true);
    assert.equal(response.data.className, 'mce2e-admin');
    assert.deepEqual(
        harness.platform.state.requests.map(request => request.operationName),
        ['IsGroupExisted', 'DelGroup']
    );
    const rows = await harness.rows('SELECT user_id, competition_id FROM user_class_removals');
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].user_id), 1);
    assert.equal(Number(rows[0].competition_id), competitionId);
    const cards = await harness.api('/api/competitions');
    assert.equal(Number(cards.data.find(card => card.id === competitionId).classRemoved), 1);
});

test('official class remove is idempotent when the remote class does not exist', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 200);
    assert.equal(response.data.deleted, false);
    assert.deepEqual(
        harness.platform.state.requests.map(request => request.operationName),
        ['IsGroupExisted']
    );
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 1);
});

test('restoring a removed SOAP class provisions it again, including legacy readiness records', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    assert.equal((await execute(competitionId)).status, 200);
    assert.equal((await statusRows()).length, 1);
    await harness.seedUser({ id: 2, username: 'class-member', role: 'student' });
    await harness.seedUser({ id: 3, username: 'other-class', role: 'teacher' });
    await harness.run("INSERT INTO classes (id, name, teacher_user_id) VALUES (5, 'restore fixture', 1)");
    await harness.run('UPDATE users SET class_id = 5 WHERE id = 2');
    await harness.run(`INSERT INTO user_platform_account_status (user_id, competition_id, login_role, student_index)
        VALUES (2, ?, 'student', 1), (3, ?, 'teacher', 1)`, competitionId, competitionId);
    const removed = await harness.api('/api/sso/class/remove', { body: { competitionId } });
    assert.equal(removed.data.deleted, true);
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 1);
    assert.deepEqual((await statusRows()).map(row => row.user_id), [3], 'only accounts of the removed class are invalidated');

    // Older Workers retained the readiness row when marking the card as removed.
    await harness.run(`INSERT INTO user_platform_account_status (user_id, competition_id, login_role, student_index)
        VALUES (1, ?, 'student', 1)`, competitionId);
    const restore = await harness.api('/api/sso/class/restore', {
        body: { competitionId }
    });
    assert.equal(restore.status, 200);
    assert.equal(restore.data.success, true);
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 0);
    const cards = await harness.api('/api/competitions');
    assert.equal(Number(cards.data.find(card => card.id === competitionId).classRemoved), 0);
    harness.platform.queueSoap('IsGroupExisted', success(null));
    harness.platform.state.requests.length = 0;
    const next = await execute(competitionId);
    assert.equal(next.status, 200, next.text);
    assert.equal(next.data.accountWasReady, false);
    assert.ok(operationNames().includes('AddTrainGroup'));
    await harness.api('/api/sso/class/restore', { body: { competitionId } });
    assert.equal((await execute(competitionId)).data.accountWasReady, true, 'repeated restore must preserve a rebuilt class');
});

test('official class remove surfaces SOAP upstream failure as 502 with a visible message', async () => {
    const { competitionId } = await routeConfig(officialConfig('net'));
    harness.platform.queueSoap('IsGroupExisted', success('group-1'));
    harness.platform.queueSoap('DelGroup', { code: 10010, succ: false, message: '删除失败', data: null });
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 502);
    assert.match(response.data.error, /远程班级删除失败/);
});

test('JAVA class remove deletes via the account-management API and marks the card ghost', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await seedAccountService();
    await bindClassDelete(competitionId);
    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_info', deletedRows: 3 }, { table: 'user_info', deletedRows: 0 }, { table: 'user_class', deletedRows: 1 }] });
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 200);
    assert.equal(response.data.success, true);
    assert.equal(response.data.deleted, true);
    assert.equal(response.data.className, 'mce2e-admin');
    assert.ok(
        harness.platform.state.requests.some(request => request.path.endsWith('/api/v1/db/delete')),
        'expected a generic account-management db/delete request'
    );
    const rows = await harness.rows('SELECT user_id, competition_id FROM user_class_removals');
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].user_id), 1);
    assert.equal(Number(rows[0].competition_id), competitionId);
    const cards = await harness.api('/api/competitions');
    assert.equal(Number(cards.data.find(card => card.id === competitionId).classRemoved), 1);
});

test('card diagnosis uses an isolated teacher, checks the landing pages and never stores the test credential', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
    await seedAccountService({ deviceId: 'fixture', databaseConnections: {}, publicKey: publicKey.export({ format: 'jwk' }) });
    await bindClassDelete(competitionId);
    await harness.run("UPDATE competitions SET manual_credential_enabled=1, account_password_column='pwd', account_password_algorithm='plain' WHERE id=?", competitionId);
    const post = () => harness.api('/api/competitions/' + competitionId + '/check-sso', { body: { username: 'not-used' } });
    await harness.run("UPDATE competitions SET category=' ITMC 官方 ' WHERE id=?", competitionId);
    assert.equal((await post()).status, 409);
    assert.equal(harness.platform.state.requests.length, 0);
    await harness.run("UPDATE competitions SET category='E2E' WHERE id=?", competitionId);
    const mock = harness.platform;
    mock.queueJava('teacherIndex', [new Response('安全退出'), new Response('<input type=password>'), new Response('安全退出')]);
    mock.queueJava('apply', [{ success: true }, { success: true }]);
    mock.queueJava('issue-credential', { success: true, temporaryPassword: '512345', originalPasswordCiphertext: 'fixture-original' });
    mock.queueJava('reset-password', { success: true, updated: true });
    const preview = (dryRun, n) => ({ success: true, dryRun, results: [
        { Table: 'user_info', DeletedRows: n }, { Table: 'user_info', DeletedRows: n },
        { Table: 'user_info', DeletedRows: n }, { Table: 'user_class', DeletedRows: n }
    ] });
    mock.queueJava('delete', [preview(true, 0), preview(true, 1), preview(false, 1), preview(true, 0)]);
    assert.equal((await post()).status, 200);
    const row = await waitFor(async () => (await harness.rows("SELECT * FROM competitions WHERE id=? AND sso_check_note IS NOT NULL", competitionId))[0], 'card result');
    assert.equal(row.sso_check_state, 'required', row.sso_check_note + operationNames().join(','));
    assert.equal(row.restore_original_password_before_sso, 1);
    assert.equal(row.restore_original_password_ciphertext, null);
    assert.equal((await harness.rows('SELECT * FROM user_manual_teacher_credentials')).length, 0);
    assert.ok(JSON.stringify(classDeleteRequests()[0].body).includes('mct' + row.sso_check_key));
    assert.ok(!JSON.stringify(mock.state.requests).includes('not-used'));
    const exact = (dryRun, n) => ({ success: true, dryRun, results: [
        { Table: 'user_info', DeletedRows: n }, { Table: 'user_info', DeletedRows: n }, { Table: 'user_class', DeletedRows: n }
    ] });
    mock.queueJava('delete', [new Response('', { status: 502 }), exact(true, 0), exact(true, 1), exact(false, 1), exact(true, 0)]);
    mock.queueJava('teacherIndex', [new Response('安全退出'), new Response('安全退出'), new Response('安全退出')]);
    mock.queueJava('apply', [{ success: true }, { success: true }]);
    mock.queueJava('issue-credential', { success: true, temporaryPassword: '512345', originalPasswordCiphertext: 'fixture-original' });
    mock.queueJava('reset-password', { success: true, updated: true });
    assert.equal((await post()).status, 200);
    const second = await waitFor(async () => (await harness.rows("SELECT * FROM competitions WHERE id=? AND sso_check_note IS NOT NULL", competitionId))[0], 'exact cleanup');
    assert.equal(second.sso_check_state, 'compatible', second.sso_check_note);
    assert.equal(second.restore_original_password_before_sso, 0);
    assert.ok(!JSON.stringify(classDeleteRequests().at(-2).body).includes('inSelect'));
});

test('card diagnosis recovery never deletes additional class members', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await seedAccountService({ deviceId: 'fixture', databaseConnections: {}, publicKey: { kty: 'RSA' } });
    await bindClassDelete(competitionId);
    await harness.run("UPDATE competitions SET manual_credential_enabled=1, account_password_column='pwd', account_password_algorithm='plain', sso_check_key='0123456789abcdef', sso_check_state='cleanup_only' WHERE id=?", competitionId);
    const preview = (dryRun, ...values) => ({ success: true, dryRun, results: values.map((DeletedRows, i) => ({
        Table: i === 3 ? 'user_class' : 'user_info', DeletedRows
    })) });
    harness.platform.queueJava('delete', [
        preview(true, 5, 1, 1, 1), preview(true, 1, 1), preview(false, 1, 1),
        preview(true, 0, 0), preview(true, 3, 0, 0, 1)
    ]);
    await runExpiryCleanup();
    const [row] = await harness.rows('SELECT sso_check_state AS state, sso_check_note AS note FROM competitions WHERE id=?', competitionId);
    assert.equal(row.state, 'cleanup');
    assert.match(row.note, /关联记录 3/);
    const requests = classDeleteRequests();
    assert.equal(requests.length, 5);
    const mutation = JSON.stringify(requests[2].body);
    assert.doesNotMatch(mutation, /inSelect|user_class/);
    assert.match(mutation, /mct0123456789abcdef/);
    assert.match(mutation, /mcs0123456789abcdef/);
});

test('JAVA class remove cleans up only the server-selected teacher when the class is already gone', async () => {
    const { competitionId } = await routeConfig({ ...officialConfig('java'), teacherPrefix: 'teacher_' });
    await seedAccountService();
    await bindClassDelete(competitionId, {
        ...CLASS_DELETE_MAPPING, classTable: 'system_class', classNameColumn: 'class_name', userTable: 'user'
    });
    await harness.run("UPDATE competitions SET account_table_name='user', account_username_column='user_login_name' WHERE id=?", competitionId);
    await harness.run("INSERT INTO user_manual_teacher_credentials (user_id, competition_id, username, login_url, encrypted_password) VALUES (1, ?, 'teacher_e2e-admin', 'https://example.invalid', 'fixture')", competitionId);
    const remove = () => harness.api('/api/sso/class/remove', { body: { competitionId, teacherUserName: 'other' } });
    const users = { Table: 'user', DeletedRows: 0 };
    const missing = { Table: 'system_class', DeletedRows: 0 };
    harness.platform.queueJava('delete', { success: true, results: [users, missing] });
    assert.equal((await remove()).status, 502);
    assert.equal((await harness.rows('SELECT user_id FROM user_manual_teacher_credentials')).length, 1);
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 0);
    harness.platform.queueJava('delete', { success: true, results: [users, { Table: 'user', DeletedRows: 1 }, missing] });
    const response = await remove();
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.deleted, false);
    assert.equal(response.data.teacherDeleted, true);
    const { body } = classDeleteRequests().at(-1);
    const payload = typeof body === 'string' ? JSON.parse(body) : body.operations ? body : JSON.parse(Object.keys(body)[0]);
    assert.deepEqual(payload.operations[1], { table: 'user', where: [{ column: 'user_login_name', value: 'teacher_e2e-admin' }] });
    assert.equal((await harness.rows('SELECT user_id FROM user_manual_teacher_credentials')).length, 0);
});

test('JAVA class remove rejects inconsistent teacher and class databases before deleting', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await seedAccountService();
    await bindClassDelete(competitionId);
    await harness.run("UPDATE competitions SET account_db_name='another' WHERE id=?", competitionId);
    const response = await harness.api('/api/sso/class/remove', { body: { competitionId } });
    assert.equal(response.status, 409);
    assert.equal(classDeleteRequests().length, 0);
});

test('JAVA class remove leaves local state intact for an unknown result and accepts MCPanel field names', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await seedAccountService();
    await bindClassDelete(competitionId);
    await execute(competitionId, { loginRole: 'teacher' });
    const remove = () => harness.api('/api/sso/class/remove', { body: { competitionId } });
    harness.platform.queueJava('delete', { success: true, results: [{ Table: 'user_info', DeletedRows: 3 }] });
    assert.equal((await remove()).status, 502);
    assert.equal((await statusRows()).length, 1);
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 0);
    harness.platform.queueJava('delete', { success: true, results: [
        { Table: 'user_info', DeletedRows: 3 }, { Table: 'user_info', DeletedRows: 0 }, { Table: 'user_class', DeletedRows: 1 }
    ] });
    assert.equal((await remove()).data.deleted, true);
    assert.equal((await statusRows()).length, 0);
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 1);
});

test('JAVA class remove treats a missing class from the account-management API as idempotent', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await bindClassDelete(competitionId);
    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_info', deletedRows: 0 }, { table: 'user_info', deletedRows: 0 }, { table: 'user_class', deletedRows: 0 }] });
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 200);
    assert.equal(response.data.success, true);
    assert.equal(response.data.deleted, false);
    const rows = await harness.rows('SELECT user_id, competition_id FROM user_class_removals');
    assert.equal(rows.length, 1);
});

test('JAVA class remove rejects when the card class-delete mapping is not enabled (toggle off)', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await bindClassDelete(competitionId, { ...CLASS_DELETE_MAPPING, enabled: false });
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 409);
    assert.match(response.data.error, /未配置 Java 班级删除映射/);
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 0);
});

test('JAVA class remove rejects when the card class-delete mapping is incomplete', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await bindClassDelete(competitionId, { ...CLASS_DELETE_MAPPING, classTable: '' });
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 409);
    assert.match(response.data.error, /班级删除映射/);
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 0);
});

test('JAVA class remove surfaces account-management executor failure as 502', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await bindClassDelete(competitionId);
    harness.platform.queueJava('delete', { success: false, error: '数据库连接失败', code: 'db_error' });
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 502);
    assert.match(response.data.error, /数据库连接失败/);
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 0);
});

const EXPIRY_CRON = '*/10 * * * *';
const PAST = '2026-01-01T00:00:00.000Z';
const LATER_PAST = '2026-02-01T00:00:00.000Z';
const FUTURE = '2999-01-01T00:00:00.000Z';

async function runExpiryCleanup() {
    const worker = await harness.miniflare.getWorker();
    await worker.scheduled({ cron: EXPIRY_CRON, scheduledTime: new Date() });
}

const classDeleteRequests = () => harness.platform.state.requests
    .filter(request => request.path.endsWith('/api/v1/db/delete'));

/** A Java card with class deletion set up, used by a teacher who entered it. */
async function expiringJavaCard({ lockTime = PAST, method = 'java' } = {}) {
    const { competitionId } = await routeConfig(officialConfig(method));
    await seedAccountService();
    await bindClassDelete(competitionId);
    await harness.run('UPDATE competitions SET lock_time = ? WHERE id = ?', lockTime, competitionId);
    await harness.seedUser({ id: 7, username: 'e2e-teacher', role: 'teacher' });
    await harness.run('INSERT INTO user_workflow_status (user_id, competition_id) VALUES (7, ?)', competitionId);
    await harness.run(
        "INSERT INTO user_platform_account_status (user_id, competition_id, login_role, student_index) VALUES (7, ?, 'teacher', 1)",
        competitionId
    );
    return competitionId;
}

test('an ended access window deletes the owner\'s whole class through the account-management API once', async () => {
    const competitionId = await expiringJavaCard();
    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_info', deletedRows: 3 }, { table: 'user_class', deletedRows: 1 }] });
    await runExpiryCleanup();

    assert.equal(classDeleteRequests().length, 1);
    assert.match(JSON.stringify(classDeleteRequests()[0].body), /mce2e-teacher/, 'the teacher\'s own class is deleted');
    assert.deepEqual(await harness.rows('SELECT * FROM user_platform_account_status WHERE competition_id = ?', competitionId), [],
        'the next entry rebuilds the accounts');
    const [record] = await harness.rows('SELECT user_id, lock_time, status, attempts FROM competition_expiry_cleanups');
    assert.deepEqual({ ...record, user_id: Number(record.user_id) }, { user_id: 7, lock_time: PAST, status: 'done', attempts: 1 });
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 0, 'the card is not turned into a ghost');

    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 1, 'a handled window is not cleaned again');

    // Extended, then ended again: the rebuilt class is cleaned once more.
    await harness.run('UPDATE competitions SET lock_time = ? WHERE id = ?', LATER_PAST, competitionId);
    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 2);
});

test('expiry cleanup waits until access has ended for the whole class', async () => {
    const competitionId = await expiringJavaCard({ lockTime: FUTURE });
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 0, 'the card has not ended');

    // The teacher's own window has ended, but a student of the class who used
    // the card may still enter until the card ends.
    await harness.run(
        'INSERT INTO user_competition_time_rules (user_id, competition_id, unlock_time, lock_time) VALUES (7, ?, NULL, ?)',
        competitionId, PAST
    );
    await harness.seedUser({ id: 9, username: 'e2e-student', role: 'student' });
    await harness.run("INSERT INTO classes (id, name, teacher_user_id) VALUES (900, 'e2e class', 7)");
    try {
        await harness.run('UPDATE users SET class_id = 900 WHERE id = 9');
        await harness.run('INSERT INTO user_workflow_status (user_id, competition_id) VALUES (9, ?)', competitionId);
        await runExpiryCleanup();
        assert.equal(classDeleteRequests().length, 0, 'a student still inside the window keeps the class');

        // Once the student's window ends too, the class goes.
        await harness.run(
            'INSERT INTO user_competition_time_rules (user_id, competition_id, unlock_time, lock_time) VALUES (9, ?, NULL, ?)',
            competitionId, LATER_PAST
        );
        harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
        await runExpiryCleanup();
        assert.equal(classDeleteRequests().length, 1);
        assert.match(JSON.stringify(classDeleteRequests()[0].body), /mce2e-teacher/, 'the shared class is the teacher\'s');
        const [record] = await harness.rows('SELECT user_id, lock_time FROM competition_expiry_cleanups');
        assert.deepEqual({ ...record, user_id: Number(record.user_id) }, { user_id: 7, lock_time: LATER_PAST },
            'the class ends with its last member');
    } finally {
        await harness.run('UPDATE users SET class_id = NULL WHERE id = 9');
        await harness.run('DELETE FROM classes WHERE id = 900');
    }
});

test('expiry cleanup keeps a class still used through a card that reuses the login', async () => {
    const competitionId = await expiringJavaCard({ lockTime: FUTURE });
    await harness.run('INSERT INTO user_competition_time_rules (user_id, competition_id, unlock_time, lock_time) VALUES (7, ?, NULL, ?)', competitionId, PAST);
    await harness.run('INSERT INTO competitions (id, title, url, sso_method, source_competition_id) SELECT 9100, title, url, sso_method, id FROM competitions WHERE id = ?', competitionId);
    await harness.run('INSERT INTO user_workflow_status (user_id, competition_id) VALUES (7, 9100)');
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 0);
    await harness.run('UPDATE competitions SET lock_time = ? WHERE id = 9100', PAST);
    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 1);
});

test('expiry cleanup leaves super administrators, switched-off class deletion and other platforms alone', async () => {
    // A super administrator is not bound by the card's window.
    let competitionId = await expiringJavaCard();
    await harness.run('UPDATE user_workflow_status SET user_id = 1 WHERE competition_id = ?', competitionId);
    await harness.run('UPDATE user_platform_account_status SET user_id = 1 WHERE competition_id = ?', competitionId);
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 0, 'the super administrator keeps their class');

    // Class deletion switched off on the card: nothing is tried or logged.
    await harness.reset();
    competitionId = await expiringJavaCard();
    await bindClassDelete(competitionId, { ...CLASS_DELETE_MAPPING, enabled: false });
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 0);
    assert.equal((await harness.rows('SELECT * FROM competition_expiry_cleanups')).length, 0, 'not counted as a failed attempt');
    assert.equal((await harness.rows('SELECT * FROM system_logs')).length, 0);

    await harness.reset();
    await expiringJavaCard({ method: 'net' });
    await runExpiryCleanup();
    assert.equal(harness.platform.state.requests.length, 0, 'other platforms only hide the card');
    assert.equal((await harness.rows('SELECT * FROM competition_expiry_cleanups')).length, 0);
});

test('a class deleted by hand is still cleaned at expiry, since students may have rebuilt it', async () => {
    const competitionId = await expiringJavaCard();
    await harness.run('INSERT INTO user_class_removals (user_id, competition_id) VALUES (7, ?)', competitionId);
    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 1);
});

test('a failed expiry cleanup is recorded and retried on the next run', async () => {
    const competitionId = await expiringJavaCard();
    harness.platform.queueJava('delete', { success: false, error: '数据库连接失败', code: 'db_error' });
    await runExpiryCleanup();
    let [record] = await harness.rows('SELECT status, attempts, last_error FROM competition_expiry_cleanups');
    assert.equal(record.status, 'failed');
    assert.equal(record.attempts, 1);
    assert.match(record.last_error, /数据库连接失败/);
    assert.equal((await harness.rows('SELECT * FROM user_platform_account_status WHERE competition_id = ?', competitionId)).length, 1,
        'accounts are kept until the class is really gone');

    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
    await runExpiryCleanup();
    [record] = await harness.rows('SELECT status, attempts FROM competition_expiry_cleanups');
    assert.deepEqual({ ...record }, { status: 'done', attempts: 2 });
    assert.equal(classDeleteRequests().length, 2);
});

// The system log runs in the background after the response; give it a moment.
async function systemLogs(query = '') {
    for (let attempt = 0; attempt < 20; attempt += 1) {
        const response = await harness.api(`/api/system-logs${query}`);
        if (response.status !== 200 || response.data.items.length) return response;
        await delay(25);
    }
    return harness.api(`/api/system-logs${query}`);
}

test('a failed class delete is logged with its real reason, folds repeats, and reopens after being handled', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    await seedAccountService();
    await bindClassDelete(competitionId);
    harness.platform.queueJava('delete', { success: false, error: '数据库连接失败', code: 'db_error' });
    assert.equal((await harness.api('/api/sso/class/remove', { body: { competitionId } })).status, 502);

    let logs = await systemLogs('?status=open');
    assert.equal(logs.status, 200);
    assert.equal(logs.data.items.length, 1);
    const [entry] = logs.data.items;
    assert.equal(entry.level, 'error');
    assert.equal(entry.category, 'class_delete');
    assert.equal(entry.categoryLabel, '删除班级');
    assert.equal(entry.source, 'POST /api/sso/class/remove');
    assert.match(entry.message, /数据库连接失败/);
    assert.equal(entry.statusCode, 502);
    assert.equal(entry.competitionId, competitionId);
    assert.equal(entry.competitionTitle, 'E2E competition');
    assert.equal(entry.username, 'e2e-admin');
    assert.deepEqual(entry.details.request, { competitionId });
    assert.equal(logs.data.summary.open.error, 1);

    harness.platform.queueJava('delete', { success: false, error: '数据库连接失败', code: 'db_error' });
    await harness.api('/api/sso/class/remove', { body: { competitionId } });
    for (let attempt = 0; attempt < 20 && logs.data.items[0].occurrences < 2; attempt += 1) {
        await delay(25);
        logs = await harness.api('/api/system-logs');
    }
    assert.equal(logs.data.items.length, 1, 'a repeat folds into the open entry');
    assert.equal(logs.data.items[0].occurrences, 2);

    const resolved = await harness.api('/api/system-logs/resolve', { body: { ids: [entry.id] } });
    assert.deepEqual(resolved.data, { success: true, count: 1 });
    assert.equal((await harness.api('/api/system-logs')).data.items.length, 0, 'handled entries leave the open view');
    const handled = (await harness.api('/api/system-logs?status=resolved')).data.items;
    assert.equal(handled[0].resolvedBy, 'e2e-admin');

    harness.platform.queueJava('delete', { success: false, error: '数据库连接失败', code: 'db_error' });
    await harness.api('/api/sso/class/remove', { body: { competitionId } });
    logs = await systemLogs('?status=open');
    assert.equal(logs.data.items.length, 1, 'a new occurrence after handling opens a new entry');
    assert.notEqual(logs.data.items[0].id, entry.id);

    assert.equal((await harness.api('/api/system-logs?status=all&q=%E6%95%B0%E6%8D%AE%E5%BA%93')).data.total, 2, 'search covers handled entries too');
    assert.deepEqual((await harness.api('/api/system-logs/resolved', { method: 'DELETE' })).data, { success: true, count: 1 });
    assert.equal((await harness.api('/api/system-logs?status=all')).data.total, 1);
});

test('only the super administrator can read or change the system log', async () => {
    await harness.seedUser({ id: 8, username: 'e2e-log-admin', role: 'admin' });
    const token = await harness.issueToken({ id: 8, username: 'e2e-log-admin', role: 'admin' });
    const headers = { Authorization: `Bearer ${token}` };
    assert.equal((await harness.api('/api/system-logs', { headers })).status, 403);
    assert.equal((await harness.api('/api/system-logs/resolve', { headers, body: { all: true } })).status, 403);
    assert.equal((await harness.api('/api/system-logs/resolved', { headers, method: 'DELETE' })).status, 403);
});

test('automatic class cleanups log each deletion and each failure against the card and owner', async () => {
    const competitionId = await expiringJavaCard();
    harness.platform.queueJava('delete', { success: false, error: '数据库连接失败', code: 'db_error' });
    await runExpiryCleanup();
    let [failure] = (await harness.api('/api/system-logs?category=class_cleanup')).data.items;
    assert.equal(failure.level, 'error');
    assert.equal(failure.competitionId, competitionId);
    assert.equal(failure.username, 'e2e-teacher');
    assert.match(failure.message, /删除 e2e-teacher 到期的班级失败：.*数据库连接失败/);
    assert.equal(failure.details.attempts, 1);
    assert.match(failure.details.nextStep, /自动重试/);

    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
    await runExpiryCleanup();
    const entries = (await harness.api('/api/system-logs?category=class_cleanup')).data.items;
    const done = entries.find(item => item.level === 'info');
    assert.match(done.message, /已删除 e2e-teacher 到期的班级 mce2e-teacher/);
    assert.equal(done.details.lockTime, PAST);
    [failure] = entries.filter(item => item.level === 'error');
    assert.equal(failure.occurrences, 1, 'the earlier failure stays as it was');
});

test('official class remove rejects direct methods', async () => {
    const { competitionId } = await routeConfig(officialConfig('direct'));
    const response = await harness.api('/api/sso/class/remove', {
        body: { competitionId }
    });
    assert.equal(response.status, 400);
    assert.match(response.data.error, /不支持远端删除班级/);
});

test('official module init reinitializes a JAVA platform and marks the card ghost', async () => {
    const { competitionId } = await routeConfig(officialConfig('java'));
    const confirm = await harness.api('/api/sso/module/init/confirm', {
        body: { competitionId }
    });
    assert.equal(confirm.status, 200);
    assert.equal(confirm.data.success, true);
    assert.ok(confirm.data.confirmToken, '必须发放一次性确认令牌');
    harness.platform.queueJava('reinitializeSystem', success(true));
    const response = await harness.api('/api/sso/module/init', {
        body: { competitionId, confirmToken: confirm.data.confirmToken }
    });
    assert.equal(response.status, 200);
    assert.equal(response.data.success, true);
    assert.equal(response.data.initialized, true);
    const paths = harness.platform.state.requests.map(request => request.path);
    assert.ok(paths[0].endsWith('/open/tokenInfo'));
    assert.ok(paths.some(item => item.endsWith('/open/reinitializeSystem')));
    assert.equal((await harness.rows('SELECT * FROM user_class_removals')).length, 1);
    const replay = await harness.api('/api/sso/module/init', {
        body: { competitionId, confirmToken: confirm.data.confirmToken }
    });
    assert.equal(replay.status, 403, '一次性确认令牌消费后不得重放');
    assert.match(replay.data.error, /已使用/);
});

test('official module init rejects non-JAVA methods', async () => {
    for (const method of ['net', 'direct']) {
        const { competitionId } = await routeConfig(officialConfig(method));
        const response = await harness.api('/api/sso/module/init', {
            body: { competitionId }
        });
        assert.equal(response.status, 400);
        assert.match(response.data.error, /不支持模块初始化/);
    }
});

// ---- Deleting an account deletes the platform classes it owns ----

async function waitFor(check, label) {
    for (let attempt = 0; attempt < 80; attempt += 1) {
        const value = await check();
        if (value) return value;
        await delay(25);
    }
    assert.fail(`timed out waiting for ${label}`);
}

const queuedDeletions = () => harness.rows('SELECT * FROM platform_class_deletions');
const accountLogs = () => harness.rows("SELECT level, message, details FROM system_logs WHERE category = 'account_cleanup' ORDER BY id");

test('deleting an account deletes its class on every Java card it used, and only those', async () => {
    const usedCard = await expiringJavaCard({ lockTime: FUTURE });
    // A Java card it may open but never entered, and a non-Java card it used.
    const { competitionId: unusedCard } = await routeConfig(officialConfig('java'));
    await bindClassDelete(unusedCard);
    const { competitionId: netCard } = await routeConfig(officialConfig('net'));
    await harness.run('INSERT INTO user_workflow_status (user_id, competition_id) VALUES (7, ?)', netCard);
    // Its permission to the used card was taken away before the deletion.
    await harness.run('DELETE FROM user_permissions WHERE user_id = 7');

    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
    const response = await harness.api('/api/users/7', { method: 'DELETE' });
    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(response.data).sort(), ['giftsRevision', 'success'], 'the answer says nothing about classes');

    await waitFor(async () => (await accountLogs()).length, 'the cleanup log');
    assert.equal(classDeleteRequests().length, 1);
    assert.match(JSON.stringify(classDeleteRequests()[0].body), /mce2e-teacher/);
    assert.deepEqual(await queuedDeletions(), []);
    const [log] = await accountLogs();
    assert.equal(log.level, 'info');
    assert.match(log.message, /已删除账号 e2e-teacher 的班级 mce2e-teacher/);
    assert.equal(JSON.parse(log.details).competitionId, usedCard);
});

test('deleting a student keeps the shared class; deleting the teacher later deletes it', async () => {
    const competitionId = await expiringJavaCard({ lockTime: FUTURE });
    // Only the student entered the card.
    await harness.run('DELETE FROM user_workflow_status WHERE user_id = 7');
    await harness.run('DELETE FROM user_platform_account_status WHERE user_id = 7');
    await harness.seedUser({ id: 9, username: 'e2e-student', role: 'student' });
    await harness.run("INSERT INTO classes (id, name, teacher_user_id) VALUES (900, 'e2e class', 7)");
    try {
        await harness.run('UPDATE users SET class_id = 900 WHERE id IN (7, 9)');
        await harness.run('INSERT INTO user_workflow_status (user_id, competition_id) VALUES (9, ?)', competitionId);
        await studentThenTeacher();
    } finally {
        await harness.run('DELETE FROM users WHERE id = 9');
        await harness.run('DELETE FROM classes WHERE id = 900');
    }
});

async function studentThenTeacher() {
    // The teacher deletes the student: classmates still use the class.
    const teacherToken = await harness.issueToken({ id: 7, username: 'e2e-teacher', role: 'teacher' });
    const asTeacher = await harness.api('/api/users/9', { method: 'DELETE', headers: { Authorization: `Bearer ${teacherToken}` } });
    assert.equal(asTeacher.status, 200);
    await delay(100);
    assert.equal(classDeleteRequests().length, 0);
    assert.deepEqual(await queuedDeletions(), []);
    assert.equal((await harness.rows('SELECT * FROM platform_class_usage WHERE owner_user_id = 7')).length, 1,
        'the card is remembered for the teacher');

    // The super administrator deletes the teacher, who never entered the card.
    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
    assert.equal((await harness.api('/api/users/batch', { method: 'DELETE', body: { userIds: [7] } })).status, 200);
    await waitFor(async () => classDeleteRequests().length, 'the class delete');
    assert.match(JSON.stringify(classDeleteRequests()[0].body), /mce2e-teacher/);
    assert.deepEqual(await harness.rows('SELECT * FROM platform_class_usage'), []);
    assert.deepEqual(await harness.rows('SELECT * FROM classes WHERE id = 900'), []);
}

test('a failed class delete after an account deletion goes only to the system log and is retried', async () => {
    await expiringJavaCard({ lockTime: FUTURE });
    harness.platform.queueJava('delete', { success: false, error: '数据库连接失败' });
    const response = await harness.api('/api/users/7', { method: 'DELETE' });
    assert.equal(response.status, 200, 'the account is deleted all the same');
    assert.equal(response.data.success, true);

    const [failure] = await waitFor(async () => {
        const rows = await accountLogs();
        return rows.length ? rows : null;
    }, 'the failure log');
    assert.equal(failure.level, 'error');
    assert.match(failure.message, /删除已删除账号 e2e-teacher 的班级失败：.*数据库连接失败/);
    assert.equal(JSON.parse(failure.details).nextStep, '10 分钟后自动重试');
    const [queued] = await queuedDeletions();
    assert.deepEqual({ status: queued.status, attempts: Number(queued.attempts), owner: queued.owner_username },
        { status: 'failed', attempts: 1, owner: 'e2e-teacher' });

    // A run right away does not retry it; the next cron run does.
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 1, 'retried at most once per cron run');
    await harness.run("UPDATE platform_class_deletions SET updated_at = datetime('now', '-10 minutes')");
    harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
    await runExpiryCleanup();
    assert.equal(classDeleteRequests().length, 2);
    assert.deepEqual(await queuedDeletions(), []);
    assert.equal((await accountLogs()).at(-1).level, 'info');
});

test('a used card with class deletion switched off is reported to the super administrator, not retried', async () => {
    const competitionId = await expiringJavaCard({ lockTime: FUTURE });
    await bindClassDelete(competitionId, { ...CLASS_DELETE_MAPPING, enabled: false });
    assert.equal((await harness.api('/api/users/7', { method: 'DELETE' })).status, 200);
    const [warning] = await waitFor(async () => {
        const rows = await accountLogs();
        return rows.length ? rows : null;
    }, 'the warning log');
    assert.equal(warning.level, 'warning');
    assert.match(warning.message, /未开启班级删除映射/);
    assert.equal(classDeleteRequests().length, 0);
    assert.deepEqual(await queuedDeletions(), []);
});

/**
 * Teacher 7's class (900) and teacher 8's class (901); student 9 entered the
 * card in class 900, so their platform account was made in class mce2e-teacher,
 * then the student is moved to class 901.
 */
const deletedClassNames = () => classDeleteRequests().map(request => {
    const body = typeof request.body === 'string' ? JSON.parse(request.body) : request.body;
    const payload = body && !body.operations ? JSON.parse(Object.keys(body)[0]) : body;
    return payload.operations.at(-1).where[0].value;
});

const studentRecords = () => harness.rows('SELECT class_owner_username FROM user_platform_account_status WHERE user_id = 9');

async function withMovedStudent(run, { lockTime = FUTURE } = {}) {
    const competitionId = await expiringJavaCard({ lockTime });
    await harness.seedUser({ id: 8, username: 'e2e-teacher-two', role: 'teacher' });
    await harness.seedUser({ id: 9, username: 'e2e-student', role: 'student' });
    await harness.run("INSERT INTO classes (id, name, teacher_user_id) VALUES (900, 'class one', 7), (901, 'class two', 8)");
    try {
        await harness.run('UPDATE users SET class_id = 900 WHERE id IN (7, 9)');
        await harness.run('UPDATE users SET class_id = 901 WHERE id = 8');
        await harness.run('INSERT INTO user_workflow_status (user_id, competition_id) VALUES (9, ?)', competitionId);
        await harness.run(
            `INSERT INTO user_platform_account_status (user_id, competition_id, login_role, student_index, class_owner_username)
             VALUES (9, ?, 'student', 1, 'e2e-teacher')`,
            competitionId
        );
        // The move touches nothing on the platform, and clears the student's
        // account record so their next entry syncs them into the new class.
        assert.equal((await harness.api('/api/users/9/class', { method: 'PATCH', body: { classId: 901 } })).status, 200);
        assert.equal(harness.platform.state.requests.length, 0);
        assert.deepEqual(await studentRecords(), []);
        await run(competitionId);
        assert.equal((await harness.rows('SELECT * FROM users WHERE id = 9 AND class_id = 901')).length, 1,
            'the moved student is never deleted');
    } finally {
        await harness.run('DELETE FROM users WHERE id IN (8, 9)');
        await harness.run('DELETE FROM classes WHERE id IN (900, 901)');
    }
}

/** The student entered again; `classOwner` is the class their account was made in. */
const studentEntered = (competitionId, classOwner) => harness.run(
    `INSERT INTO user_platform_account_status (user_id, competition_id, login_role, student_index, class_owner_username)
     VALUES (9, ?, 'student', 1, ?)`,
    competitionId, classOwner
);

test('deleting the old teacher deletes the old class whole, even with a moved student', async () => {
    await withMovedStudent(async competitionId => {
        await studentEntered(competitionId, 'e2e-teacher-two');
        harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
        assert.equal((await harness.api('/api/users/7', { method: 'DELETE' })).status, 200);
        await waitFor(async () => classDeleteRequests().length, 'the class delete');
        assert.deepEqual(deletedClassNames(), ['mce2e-teacher'], 'the old class, all at once');
        await waitFor(async () => (await queuedDeletions()).length === 0, 'the finished queue');
    });
});

test('a moved student whose account was still in the old class is resynced when that class is deleted', async () => {
    await withMovedStudent(async competitionId => {
        // Recorded before the move was tracked: the account is still in the old class.
        await studentEntered(competitionId, 'e2e-teacher');
        harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
        assert.equal((await harness.api('/api/users/7', { method: 'DELETE' })).status, 200);
        await waitFor(async () => (await queuedDeletions()).length === 0, 'the finished queue');
        assert.deepEqual(await studentRecords(), [], 'the next entry rebuilds the account in the new class');
    });
});

test('an ended old class is deleted whole, and so is the new class it ended for', async () => {
    await withMovedStudent(async competitionId => {
        await studentEntered(competitionId, 'e2e-teacher');
        harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
        harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_class', deletedRows: 1 }] });
        await runExpiryCleanup();
        assert.deepEqual(deletedClassNames().sort(), ['mce2e-teacher', 'mce2e-teacher-two']);
        assert.deepEqual(await studentRecords(), []);
    }, { lockTime: PAST });
});

test('the manual class delete deletes the class whole and resyncs a student who moved out', async () => {
    await withMovedStudent(async competitionId => {
        await studentEntered(competitionId, 'e2e-teacher');
        await harness.run('INSERT INTO user_permissions (user_id, competition_id) VALUES (7, ?)', competitionId);
        await harness.run('INSERT INTO user_access_policies (user_id, configured) VALUES (7, 1)');
        try {
            const teacherToken = await harness.issueToken({ id: 7, username: 'e2e-teacher', role: 'teacher' });
            harness.platform.queueJava('delete', { success: true, results: [{ table: 'user_info', deletedRows: 2 }, { table: 'user_info', deletedRows: 0 }, { table: 'user_class', deletedRows: 1 }] });
            const response = await harness.api('/api/sso/class/remove', {
                body: { competitionId }, headers: { Authorization: `Bearer ${teacherToken}` }
            });
            assert.equal(response.status, 200, JSON.stringify(response.data));
            assert.deepEqual(deletedClassNames(), ['mce2e-teacher']);
            assert.deepEqual(await studentRecords(), []);
        } finally {
            await harness.run('DELETE FROM user_permissions WHERE user_id = 7');
            await harness.run('DELETE FROM user_access_policies WHERE user_id = 7');
        }
    });
});

test('a queued class is not deleted once a new account has taken the username', async () => {
    await expiringJavaCard({ lockTime: FUTURE });
    harness.platform.queueJava('delete', { success: false, error: '数据库连接失败' });
    assert.equal((await harness.api('/api/users/7', { method: 'DELETE' })).status, 200);
    await waitFor(async () => (await queuedDeletions())[0]?.status === 'failed', 'the failed attempt');
    await harness.seedUser({ id: 17, username: 'e2e-teacher', role: 'teacher' });
    try {
        await harness.run("UPDATE platform_class_deletions SET updated_at = datetime('now', '-10 minutes')");
        await runExpiryCleanup();
        assert.equal(classDeleteRequests().length, 1, 'no second delete');
        assert.deepEqual(await queuedDeletions(), []);
        assert.match((await accountLogs()).at(-1).message, /用户名已被新账号使用/);
    } finally {
        await harness.run('DELETE FROM users WHERE id = 17');
    }
});


test('plain HTTP on the site\'s HTTPS host is sent to HTTPS, so login never runs from an http:// origin', async () => {
    const page = await harness.miniflare.dispatchFetch('http://mcgo.app/login?next=1', { redirect: 'manual' });
    assert.equal(page.status, 301);
    assert.equal(page.headers.get('Location'), 'https://mcgo.app/login?next=1');
    await page.arrayBuffer();

    const login = await harness.miniflare.dispatchFetch('http://mcgo.app/api/auth/login', {
        method: 'POST', redirect: 'manual',
        headers: { Origin: 'http://mcgo.app', 'Content-Type': 'application/json' }, body: '{}'
    });
    assert.equal(login.status, 308, 'an API call keeps its method');
    assert.equal(login.headers.get('Location'), 'https://mcgo.app/api/auth/login');
    await login.arrayBuffer();

    const secure = await harness.miniflare.dispatchFetch('https://mcgo.app/api/auth/login', {
        method: 'POST', headers: { Origin: 'https://mcgo.app', 'Content-Type': 'application/json' }, body: '{}'
    });
    assert.notEqual(secure.status, 403, 'the HTTPS origin is allowed');
    assert.equal(secure.headers.get('Strict-Transport-Security'), 'max-age=31536000');
    await secure.arrayBuffer();

    // Other hosts (local development, tests) are left alone.
    const local = await harness.api('/api/version');
    assert.equal(local.status, 200);
});

for (const method of ['java', 'net']) {
    test('test mode previews only the signed-in user identities for ' + method, async () => {
        const { competitionId } = await routeConfig(officialConfig(method));
        const other = { id: 2, username: 'other-admin', role: 'admin' };
        await harness.seedUser(other);
        await harness.run(`INSERT INTO user_competition_student_accounts (user_id, competition_id, student_index, account_name, status)
            VALUES (1, ?, 2, 'own-child', 'ready'), (2, ?, 2, 'other-child', 'ready')`, competitionId, competitionId);
        const path = '/api/sso/test-identities/' + competitionId;
        const preview = await harness.api(path);
        assert.equal(preview.status, 200, preview.text);
        assert.deepEqual(preview.data.identities, [
            { loginRole: 'teacher', studentIndex: null, accountName: 'mce2e-admin' },
            { loginRole: 'student', studentIndex: null, accountName: 'mcse2e-admin1' },
            { loginRole: 'student', studentIndex: 2, accountName: 'own-child' }
        ]);
        const token = await harness.issueToken(other);
        assert.equal((await harness.api(path, { headers: { Authorization: 'Bearer ' + token } })).status, 403);
        assert.equal(harness.platform.state.requests.length, 0);
    });
}

test('standalone test mode reuses adapters for operator-approved platforms without cards', async () => {
    const url = 'http://localhost:9289/DS50108';
    const methods = ['java', 'net', 'marketing', 'commerce', 'managementAccounting', 'crossBorderCommerce', 'enterpriseManagement'];
    const local = await createProductionHarness({ bindings: {
        SSO_TEST_PLATFORMS: JSON.stringify(methods.map(method => ({ method, url })))
    } });
    try {
        for (const method of methods) await local.seedConfig(officialConfig(method));
        const list = await local.api('/api/sso/test-platforms');
        assert.equal(list.status, 200, list.text);
        assert.equal(list.data.platforms.length, methods.length);
        const student = { loginRole: 'student', accountName: 'mcse2e-admin1' };
        const launch = (method, fields = {}, headers = {}) => local.api('/api/sso/execute', {
            headers, body: { method, testPlatform: { url, ...student, ...fields } }
        });
        const user = { id: 2, username: 'teacher-test', role: 'teacher' };
        await local.seedUser(user);
        const headers = { Authorization: 'Bearer ' + await local.issueToken(user) };
        assert.equal((await local.api('/api/sso/test-platforms', { headers })).status, 403);
        assert.equal((await launch('java', {}, headers)).status, 403);
        assert.equal((await launch('java', { accountName: 'unbound' })).status, 403);
        assert.equal((await launch('net', { url: url + '/other' })).status, 403);
        assert.equal(local.platform.state.requests.length, 0);
        for (const method of methods) {
            const response = await launch(method);
            assert.equal(response.status, 200, method + ' ' + response.text);
            assert.ok(response.data.redirectUrl || response.data.postForm);
        }
        assert.deepEqual(await local.rows('SELECT id FROM competitions'), []);
    } finally { await local.dispose(); }
});
