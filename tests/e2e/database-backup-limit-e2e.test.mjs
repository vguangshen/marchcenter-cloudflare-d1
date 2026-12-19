import assert from 'node:assert/strict';
import test from 'node:test';
import { createProductionHarness } from './helpers/productionHarness.mjs';

test('a backup too large to build online answers 413 with the export hint, and the dead config routes are gone', async () => {
    const harness = await createProductionHarness();
    try {
        // About 24 MB of rows: more than the Worker builds online.
        await harness.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 24)
            INSERT INTO d1_locks (name, owner, expires_at) SELECT 'bulk-' || i, hex(randomblob(500000)), 0 FROM n`);
        const response = await harness.api('/api/database/backup', { method: 'POST' });
        assert.equal(response.status, 413, response.text);
        assert.equal(response.data.code, 'backup_too_large');
        assert.match(response.data.error, /npm run db:export:remote/);

        assert.equal((await harness.api('/api/database/test', { method: 'POST', body: {} })).status, 404);
        assert.equal((await harness.api('/api/database/config', { method: 'PUT', body: {} })).status, 404);
    } finally {
        await harness.dispose();
    }
});
