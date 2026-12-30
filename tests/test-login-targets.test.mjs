import test from 'node:test';
import assert from 'node:assert/strict';
import { testLoginTargets } from '../src/components/impersonation/testLoginTargets.js';

const card = { id: 1, title: '电商', ssoMethod: 'net', adminEntryEnabled: 1,
    adminEntryUsername: 'Demo', hasAdminEntryPassword: true, url: 'https://school.example/app/?lang=zh' };
const java = { ...card, id: 2, ssoMethod: 'java', url: 'https://other.example/' };

test('shared account names keep both platforms available for explicit selection', () => {
    const results = testLoginTargets([card, java], ' demo ');
    assert.deepEqual(results.map(row => row.link), [card, java]);
    assert.equal(results[0].address, 'https://school.example/app/');
});

test('a pasted URL matches the configured origin and path without query or fragment', () => {
    const cards = [card, java, { ...card, url: 'https://school.example/application' }];
    assert.deepEqual(testLoginTargets(cards, 'https://school.example/app?ref=demo#part').map(row => row.link), [card]);
    assert.deepEqual(testLoginTargets(cards, 'https://unknown.example/'), []);
});

test('only configured Java and .NET targets are shown', () => {
    const invalid = [{ ssoMethod: 'direct' }, { hasAdminEntryPassword: false }, { adminEntryEnabled: 0 },
        { url: 'invalid' }, { adminEntryUsername: '' }].map(overrides => ({ ...card, ...overrides }));
    assert.deepEqual(testLoginTargets(invalid, ''), []);
});
