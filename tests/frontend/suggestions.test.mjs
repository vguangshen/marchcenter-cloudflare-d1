import test from 'node:test';
import assert from 'node:assert/strict';
import { filterSuggestions, hasExactSuggestion, normalizeSuggestionText, uniqueSuggestions } from '../../src/utils/suggestions.js';

const categories = ['ITMC官方', '算法', 'ITMC 校赛', '数据库', 'itmc官方', ' 算法 ', '', null];

test('类目去重：去空白、大小写与全半角视为同一项，保留首次写法', () => {
    assert.deepEqual(uniqueSuggestions(categories), ['ITMC官方', '算法', 'ITMC 校赛', '数据库']);
    assert.deepEqual(uniqueSuggestions(['ＩＴＭＣ官方', 'ITMC官方']), ['ＩＴＭＣ官方']);
});

test('空输入列出全部已有类目', () => {
    assert.deepEqual(filterSuggestions(categories, ''), ['ITMC官方', '算法', 'ITMC 校赛', '数据库']);
    assert.deepEqual(filterSuggestions(categories, '   '), ['ITMC官方', '算法', 'ITMC 校赛', '数据库']);
});

test('输入时宽松过滤：大小写、全角字母都能匹配，前缀匹配排在前面', () => {
    assert.deepEqual(filterSuggestions(categories, 'itmc'), ['ITMC官方', 'ITMC 校赛']);
    assert.deepEqual(filterSuggestions(categories, 'ｉｔｍｃ'), ['ITMC官方', 'ITMC 校赛']);
    assert.deepEqual(filterSuggestions(categories, '官方'), ['ITMC官方']);
    assert.deepEqual(filterSuggestions(['大数据', '数据库'], '数据'), ['数据库', '大数据']);
    assert.deepEqual(filterSuggestions(categories, '不存在'), []);
});

test('判断输入是否已是已有类目，用于提示新建', () => {
    assert.equal(hasExactSuggestion(categories, 'itmc官方'), true);
    assert.equal(hasExactSuggestion(categories, 'ITMC'), false);
    assert.equal(hasExactSuggestion(categories, ''), false);
    assert.equal(normalizeSuggestionText('  Ａ  B '), 'a b');
});
