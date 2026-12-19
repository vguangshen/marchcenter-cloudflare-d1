import assert from 'node:assert/strict';
import test from 'node:test';
import { storedTimeToEpochMs } from '../server/utils/accessWindow.js';

test('stored card times reach the official platforms as Java long milliseconds', () => {
    assert.equal(storedTimeToEpochMs('2026-01-01T00:00:00.000Z'), String(Date.UTC(2026, 0, 1)));
    // Older rows: SQLite UTC text without a zone.
    assert.equal(storedTimeToEpochMs('2026-01-01 08:30:00'), String(Date.UTC(2026, 0, 1, 8, 30)));
    assert.equal(storedTimeToEpochMs('1800000000000'), '1800000000000');
    for (const empty of [null, undefined, '', 'not-a-date']) assert.equal(storedTimeToEpochMs(empty), null);
});
