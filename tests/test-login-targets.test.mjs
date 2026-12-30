import test from 'node:test';
import assert from 'node:assert/strict';
import { ssoCards, externalAddress, matchingLoginTargets, testLoginTargets } from '../src/components/impersonation/testLoginTargets.js';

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

test('external links preserve the supplied path, query and fragment and require web URLs', () => {
    for (const value of ['http://race.itmc.cn/x', 'https://example.org/a?mode=1#login']) {
        assert.equal(externalAddress(value).href, value);
    }
    for (const value of ['javascript:void(0)', 'file:///a', 'https://user:pass@example.org', '//example.org', 'https://']) {
        assert.equal(externalAddress(value), null);
    }
});

test('only an exact configured URL and account can select an existing admin entry', () => {
    const match = (value, name) => matchingLoginTargets([card, java], externalAddress(value), name);
    assert.equal(match(card.url, 'Demo')[0].link, card);
    assert.equal(match(java.url, 'Demo')[0].link, java);
    for (const value of ['https://school.example/', 'https://school.example/app/?lang=en', 'https://other.example/path', 'http://race.itmc.cn/x']) {
        assert.deepEqual(match(value, 'Demo'), []);
    }
    for (const name of ['', 'demo', 'Other']) assert.deepEqual(match(card.url, name), []);
});

test('SSO matches a configured card independently of administrator credentials', () => {
    const ordinary = { ...card, adminEntryEnabled: 0, hasAdminEntryPassword: false };
    const links = [ordinary, java, { ...card, ssoMethod: 'direct' }];
    assert.deepEqual(ssoCards(links, externalAddress(card.url)), [ordinary]);
    assert.deepEqual(ssoCards(links, externalAddress(java.url)), [java]);
    assert.deepEqual(ssoCards(links, externalAddress('https://school.example/app/other')), []);
    assert.deepEqual(ssoCards(links, null), []);
});
