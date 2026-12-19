import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';

// The harness already applied every migration to an empty database. These
// tests seed legacy rows and run the cleanup migrations again against them.
let harness;
before(async () => { harness = await createProductionHarness(); });
after(async () => { await harness?.dispose(); });

async function migrate(name) {
    const source = await readFile(new URL(`../../migrations/${name}`, import.meta.url), 'utf8');
    await harness.database.exec(source.replace(/^\s*--.*$/gm, '').replace(/\r?\n/g, ' '));
}

test('0083 drops adapterMode and instanceVariant and keeps every other config field', async () => {
    const legacy = {
        method: 'java', adapterMode: 'official-compat', instanceVariant: 'java-new-rest',
        canaryOnly: true, __encryptedSecrets: 'opaque', tokenNumber: 'kept'
    };
    const legacyId = await harness.seedConfig(legacy, { name: 'legacy' });
    const clean = { method: 'net', serviceName: 'NetGeneralStandardInterfaceUtilService' };
    const cleanId = await harness.seedConfig(clean, { name: 'clean' });
    await harness.run("INSERT INTO sso_configs (name, base_url, config_data) VALUES ('broken', '', 'not json')");

    await migrate('0083_drop_legacy_sso_fields.sql');

    const rows = await harness.rows('SELECT id, name, config_data FROM sso_configs ORDER BY id');
    const byName = Object.fromEntries(rows.map(row => [row.name, row]));
    const { adapterMode, instanceVariant, ...rest } = legacy;
    assert.ok(adapterMode && instanceVariant);
    assert.deepEqual(JSON.parse(byName.legacy.config_data), rest);
    assert.equal(byName.legacy.id, legacyId);
    assert.deepEqual(JSON.parse(byName.clean.config_data), clean);
    assert.equal(byName.clean.id, cleanId);
    assert.equal(byName.broken.config_data, 'not json');
});

test('0084 turns legacy user rows into students and leaves other roles alone', async () => {
    await harness.run(`INSERT INTO users (id, username, email, password_hash, role) VALUES
        (7101, 'legacy-a', 'la@example.invalid', 'unused', 'user'),
        (7102, 'teacher-a', 'ta@example.invalid', 'unused', 'teacher'),
        (7103, 'student-a', 'sa@example.invalid', 'unused', 'student')`);

    await migrate('0084_legacy_user_role.sql');

    const rows = await harness.rows('SELECT id, role FROM users WHERE id BETWEEN 7101 AND 7103 ORDER BY id');
    assert.deepEqual(rows.map(row => [row.id, row.role]), [[7101, 'student'], [7102, 'teacher'], [7103, 'student']]);
    assert.equal((await harness.rows("SELECT COUNT(*) AS count FROM users WHERE role = 'user'"))[0].count, 0);
});
