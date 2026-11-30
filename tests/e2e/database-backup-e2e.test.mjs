import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';

test('web SQL backup restores platform catalogs, scores and class state into a migrated database', async () => {
    const harness = await createProductionHarness();
    const restored = new DatabaseSync(':memory:');
    try {
        const configId = await harness.seedConfig({ method: 'paasV2' });
        const competitionId = await harness.seedCompetition({ configId, method: 'paasV2' });
        // Wrangler rejects files containing this phrase, even inside string data.
        const catalog = JSON.stringify([{ title: "Today's task: BEGIN TRANSACTION; COMMIT;", plugFlag: 'fixture-task' }]);
        await harness.run("INSERT INTO paas_v2_platforms (id, software_unique, code, name) VALUES (99, 'backup-test', 'T1', 'Backup test')");
        await harness.run('INSERT INTO paas_v2_catalogs (platform_id, tasks_json) VALUES (99, ?)', catalog);
        await harness.run(`INSERT INTO user_agent_task_results
            (user_id, competition_id, sso_config_id, target_url, status, score)
            VALUES (1, ?, ?, 'https://example.invalid', 'completed', 88)`, competitionId, configId);
        await harness.run('INSERT INTO user_class_removals (user_id, competition_id) VALUES (1, ?)', competitionId);
        await harness.run('INSERT INTO system_initialization (singleton_id, initialized_by_user_id) VALUES (1, 1)');
        await harness.run('DELETE FROM paas_v2_platforms WHERE id = 1');

        const response = await harness.api('/api/database/backup', { method: 'POST' });
        assert.equal(response.status, 200);
        assert.equal(response.response.headers.get('cache-control'), 'no-store');
        // D1 refuses explicit transactions and ignores PRAGMA foreign_keys.
        assert.doesNotMatch(response.text, /BEGIN TRANSACTION|\bCOMMIT;\n|SAVEPOINT|PRAGMA foreign_keys/);
        assert.match(response.text, /^PRAGMA defer_foreign_keys = true;$/m);
        const migrations = new URL('../../migrations/', import.meta.url);
        for (const filename of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
            restored.exec(await readFile(new URL(filename, migrations), 'utf8'));
        }
        restored.exec(response.text);
        assert.equal(restored.prepare('SELECT tasks_json FROM paas_v2_catalogs WHERE platform_id = 99').get()?.tasks_json, catalog);
        assert.equal(restored.prepare('SELECT score FROM user_agent_task_results WHERE user_id = 1 AND competition_id = ?').get(competitionId)?.score, 88);
        assert.equal(restored.prepare('SELECT competition_id FROM user_class_removals WHERE user_id = 1').get()?.competition_id, competitionId);
        assert.equal(restored.prepare('SELECT initialized_by_user_id FROM system_initialization WHERE singleton_id = 1').get()?.initialized_by_user_id, 1);
        assert.equal(restored.prepare('SELECT id FROM paas_v2_platforms WHERE id = 1').get(), undefined);
        assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
        restored.close();
        await harness.dispose();
    }
});

test('web SQL backup keeps every statement under the D1 size limit and restores oversized values intact', async () => {
    const harness = await createProductionHarness();
    const restored = new DatabaseSync(':memory:');
    try {
        // A photo avatar (~150 KB) and a large JSON value guarded by json_valid
        // used to produce single INSERT statements that D1 refuses to import.
        const avatar = `data:image/jpeg;base64,${'A'.repeat(150_000)}`;
        const examples = JSON.stringify(Array.from({ length: 6_000 }, (_, index) => `报名问题 ${index} 'BEGIN TRANSACTION'`));
        await harness.run('UPDATE users SET avatar_data_url = ? WHERE id = 1', avatar);
        await harness.run(`INSERT INTO support_chat_knowledge
            (id, category, question, question_key, answer, examples_json, keywords_json, revision, updated_by)
            VALUES ('big', 'faq', '大问题', 'big', '答案', ?, '[]', 'r1', 1)`, examples);

        const response = await harness.api('/api/database/backup', { method: 'POST' });
        assert.equal(response.status, 200);
        assert.doesNotMatch(response.text, /BEGIN TRANSACTION/);
        const statements = response.text.split(/;\n(?=\n|INSERT |DELETE |PRAGMA |CREATE |DROP )/);
        const largest = Math.max(...statements.map(statement => Buffer.byteLength(statement)));
        assert.ok(largest < 100_000, `largest statement is ${largest} bytes`);

        const migrations = new URL('../../migrations/', import.meta.url);
        for (const filename of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
            restored.exec(await readFile(new URL(filename, migrations), 'utf8'));
        }
        restored.exec(response.text);
        assert.equal(restored.prepare('SELECT avatar_data_url FROM users WHERE id = 1').get()?.avatar_data_url, avatar);
        assert.equal(restored.prepare("SELECT examples_json FROM support_chat_knowledge WHERE id = 'big'").get()?.examples_json, examples);
        assert.equal(restored.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'mc_backup_value_parts'").get().n, 0, 'the staging table is removed');
        assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
        restored.close();
        await harness.dispose();
    }
});
