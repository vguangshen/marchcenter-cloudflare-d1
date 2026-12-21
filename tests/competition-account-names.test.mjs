import assert from 'node:assert/strict';
import test from 'node:test';
import {
    competitionName, isCompetitionName, legacyCompetitionName, pinyinInitials, platformNames, PINYIN_NAMING
} from '../server/utils/competitionStudentAccounts.js';

const ID = '8329c024-99df-4ab5-828c-4d478bb4b6f8';

test('Chinese titles become pinyin initials, letters and digits stay', () => {
    assert.equal(pinyinInitials('电子商务师竞赛系统'), 'dzswsjsxt');
    assert.equal(pinyinInitials('（安徽赛题10）网店营销与运营推广'), 'ahst10wdyxyyytg');
    assert.equal(pinyinInitials('Spring 技能赛 2026'), 'Spring_jns_2026');
    assert.equal(pinyinInitials('跨境电商·B2B'), 'kjdsB2B');
    assert.equal(pinyinInitials('校内模拟赛'), 'xnmns');
});

test('platform account names hold only ASCII and keep their role, owner and module suffix', () => {
    assert.equal(competitionName('XS', 'ces', '电子商务师竞赛系统', ID), 'XS-ces-dzswsjsxt-8329c02499df');
    assert.deepEqual(platformNames('heheda', '电子商务师竞赛系统', ID), {
        className: 'BJ-heheda-dzswsjsxt-8329c02499df', teacherUserName: 'JS-heheda-dzswsjsxt-8329c02499df', naming: PINYIN_NAMING
    });
    for (const name of [competitionName('BJ', '张三', '（安徽赛题10）网店营销与运营推广', ID), competitionName('XS', 'a.b c', '😀', ID)]) {
        assert.match(name, /^[A-Za-z0-9_-]+$/, name);
        assert.ok(isCompetitionName(name, name.slice(0, 2)), name);
    }
});

test('Chinese usernames with the same initials still get different accounts', () => {
    const first = competitionName('XS', '张三', '电子商务师竞赛系统', ID);
    const second = competitionName('XS', '章三', '电子商务师竞赛系统', ID);
    assert.match(first, /^XS-zs[0-9a-f]{4}-dzswsjsxt-8329c02499df$/);
    assert.notEqual(first, second);
});

test('races created before pinyin naming keep their original Chinese account names', () => {
    assert.equal(legacyCompetitionName('XS', 'ces', '电子商务师竞赛系统', ID), 'XS-ces-电子商务师竞赛系统-8329c02499df');
});
