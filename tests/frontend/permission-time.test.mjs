import test from 'node:test';
import assert from 'node:assert/strict';
import { applySelectedTimeRules, clearSelectedTimeRules, getPermissionCounts, incrementPermissionTime, isCardExpired } from '../../src/utils/permissionTime.js';

test('批量时间只改已选模块，空时间字段保留原值和其他规则', () => {
    const original = {
        1: { unlockTime: '2026-10-01T09:00', lockTime: '2026-10-10T18:00', marker: 'keep' },
        2: { lockTime: '2026-12-31T18:00' },
        3: { unlockTime: '2026-10-02T09:00' }
    };
    const result = applySelectedTimeRules(original, [1, 3, 4], { unlockTime: '2026-11-01T10:00', lockTime: '' });
    assert.deepEqual(result[1], { unlockTime: '2026-11-01T10:00', lockTime: '2026-10-10T18:00', marker: 'keep' });
    assert.deepEqual(result[2], original[2]);
    assert.deepEqual(result[3], { unlockTime: '2026-11-01T10:00' });
    assert.deepEqual(result[4], { unlockTime: '2026-11-01T10:00' });
    assert.equal(original[1].unlockTime, '2026-10-01T09:00');
    assert.equal(applySelectedTimeRules(original, [1], { unlockTime: '', lockTime: '' }), original);
});

test('清空已选模块时间会恢复跟随全局，保留未选模块及非时间规则', () => {
    const original = { 1: { unlockTime: '2026-10-01T09:00', lockTime: '2026-11-01T18:00' }, 2: { lockTime: '2026-12-31T18:00' }, 3: { unlockTime: '2026-10-02T09:00', marker: true } };
    const result = clearSelectedTimeRules(original, [1, 3, 4]);
    assert.equal(Object.hasOwn(result, 1), false);
    assert.deepEqual(result[2], original[2]);
    assert.deepEqual(result[3], { marker: true });
    assert.equal(Object.hasOwn(result, 4), false);
    assert.equal(original[1].unlockTime, '2026-10-01T09:00');
});

test('平台与智能体分别计数且兼容由 API 返回的字符串 ID', () => {
    const links = [{ id: 1 }, { id: 2, ssoMethod: 'java' }, { id: 3, ssoMethod: 'paasV2' }, { id: 4, ssoMethod: 'paasV2' }];
    assert.deepEqual(getPermissionCounts(links, ['1', 3, 999]), { totalPlatform: 2, selectedPlatform: 1, totalAgent: 2, selectedAgent: 1 });
    assert.deepEqual(getPermissionCounts(null, null), { totalPlatform: 0, selectedPlatform: 0, totalAgent: 0, selectedAgent: 0 });
});

test('固定时长按本地日历增加，正确跨月、跨年和闰年', () => {
    assert.equal(incrementPermissionTime('2026-10-28T23:30'), '2026-10-29T00:30');
    assert.equal(incrementPermissionTime('2026-01-30T12:30', 2, 'days'), '2026-02-01T12:30');
    assert.equal(incrementPermissionTime('2026-12-31T12:30', 1, 'days'), '2027-01-01T12:30');
    assert.equal(incrementPermissionTime('2028-02-28T12:30', 1, 'days'), '2028-02-29T12:30');
});

test('stored UTC rule times round-trip through the local datetime input without shifting', async () => {
    const { inputTimeFromStored, storedTimeFromInput, permissionRulesForForm, permissionRulesForSave } = await import('../../src/utils/permissionTime.js');
    // D1 stores 'YYYY-MM-DD HH:MM:SS' in UTC; the input shows local wall time.
    const stored = '2026-12-01 01:00:00';
    const shown = inputTimeFromStored(stored);
    assert.equal(new Date(shown).toISOString(), '2026-12-01T01:00:00.000Z', 'the form shows the same instant in local time');
    assert.equal(storedTimeFromInput(shown, stored), '2026-12-01T01:00:00.000Z', 'an untouched field saves the same instant');
    assert.equal(storedTimeFromInput('2026-12-02T09:30', stored), new Date('2026-12-02T09:30').toISOString(), 'edits carry their zone');
    assert.equal(storedTimeFromInput('', stored), null);
    assert.equal(inputTimeFromStored('not a time'), '');

    const original = { 7: { unlockTime: stored, lockTime: null, marker: 'keep' } };
    const form = permissionRulesForForm(original);
    assert.deepEqual(permissionRulesForSave(form, original),
        { 7: { unlockTime: '2026-12-01T01:00:00.000Z', lockTime: null, marker: 'keep' } });
});

test('a card is expired once its end or the user\'s own end has passed, whichever comes first', () => {
    const now = Date.parse('2026-06-01T00:00:00Z');
    assert.equal(isCardExpired({ lockTime: '2026-05-01T00:00:00.000Z' }, now), true);
    assert.equal(isCardExpired({ lockTime: '2026-07-01T00:00:00.000Z' }, now), false);
    assert.equal(isCardExpired({ lockTime: null }, now), false);
    // Stored without a zone means UTC, as the server writes it.
    assert.equal(isCardExpired({ lockTime: '2026-05-31 23:59:00' }, now), true);
    // The card has ended even though the user's own window runs longer.
    assert.equal(isCardExpired({ lockTime: '2026-05-01T00:00:00.000Z', _overrideTime: { lockTime: '2026-07-01T00:00:00.000Z' } }, now), true);
    assert.equal(isCardExpired({ lockTime: null, _overrideTime: { lockTime: '2026-07-01T00:00:00.000Z' } }, now), false);
    assert.equal(isCardExpired({ lockTime: '2026-07-01T00:00:00.000Z', _overrideTime: { lockTime: '2026-05-01T00:00:00.000Z' } }, now), true);
    assert.equal(isCardExpired({ lockTime: '2026-05-01T00:00:00.000Z', _overrideTime: { unlockTime: null, lockTime: null } }, now), true);
});
