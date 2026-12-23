import test from 'node:test';
import assert from 'node:assert/strict';
import { termsOf, normalize, DEFAULTS, reasoningTokens } from '../src/core.js';
import { countGroupHits } from '../src/highlights.js';

test('termsOf keeps typed order and drops duplicates', () => {
    assert.deepEqual(termsOf('кивнула, кивнул,, кивнула'), ['кивнула', 'кивнул']);
});

test('termsOf splits on comma, semicolon and newline', () => {
    assert.deepEqual(termsOf('a, b;c\nd'), ['a', 'b', 'c', 'd']);
});

test('normalize keeps a row the user switched off', () => {
    assert.equal(normalize({ panel: { words: false } }).panel.words, false);
});

test('normalize keeps the word-group block switched off', () => {
    assert.equal(normalize({ panel: { groups: false } }).panel.groups, false);
    assert.equal(normalize({}).panel.groups, true);
});

test('normalize defaults groupsOpen to true and honours a saved false', () => {
    assert.equal(normalize({}).groupsOpen, true);
    assert.equal(normalize({ groupsOpen: false }).groupsOpen, false);
});

test('normalize keeps the panel key set stable', () => {
    assert.deepEqual(Object.keys(normalize({ panel: { bogus: true } }).panel), Object.keys(DEFAULTS.panel));
});

test('countGroupHits: longest term wins inside a group', () => {
    const hits = countGroupHits('она пожала плечами и коснулась плеча', [{ terms: 'плеча, пожала плечами' }]);
    assert.deepEqual([...hits[0]], [['пожала плечами', 1], ['плеча', 1]]);
});

test('countGroupHits: a term in two groups is counted in each', () => {
    const hits = countGroupHits('аура', [{ terms: 'аура' }, { terms: 'страх, аура' }]);
    assert.deepEqual([...hits[0]], [['аура', 1]]);
    assert.deepEqual([...hits[1]], [['аура', 1]]);
});

test('countGroupHits: case-insensitive and matches part of a word', () => {
    const hits = countGroupHits('Он МЕЧтал о мече', [{ terms: 'меч' }]);
    assert.deepEqual([...hits[0]], [['меч', 2]]);
});

test('countGroupHits: regex-special characters are literal', () => {
    const hits = countGroupHits('a.b axb', [{ terms: 'a.b' }]);
    assert.deepEqual([...hits[0]], [['a.b', 1]]);
});

test('countGroupHits: empty text and empty group give no keys', () => {
    assert.deepEqual([...countGroupHits('', [{ terms: 'a' }])[0]], []);
    assert.deepEqual([...countGroupHits('a', [{ terms: '' }])[0]], []);
});

test('countGroupHits: a phrase does not span two text nodes', () => {
    // The highlighter scans each text node on its own, so a phrase split by
    // inline formatting is neither marked nor counted.
    const parts = ['Он сказал очень ', 'громко и ушёл.'];
    const hits = countGroupHits(parts, [{ terms: 'очень громко' }]);
    assert.deepEqual([...hits[0]], []);
});

test('countGroupHits: the same word in different text nodes is counted in each', () => {
    const hits = countGroupHits(['меч в руке', 'и ещё меч'], [{ terms: 'меч' }]);
    assert.deepEqual([...hits[0]], [['меч', 2]]);
});

test('countGroupHits: markup characters never reach the count', () => {
    // The saved message has "**Глава 1**"; the rendered text node is "Глава 1".
    const rendered = ['Глава 1', 'текст'];
    const hits = countGroupHits(rendered, [{ terms: '**Глава' }, { terms: 'Глава 1' }]);
    assert.deepEqual([...hits[0]], []);
    assert.deepEqual([...hits[1]], [['Глава 1', 1]]);
});

test('reasoningTokens: reasoning is the combined count minus the visible text', async () => {
    const counts = new Map([['reasoningtext', 2268], ['text', 1381]]);
    const count = async (s) => counts.get(s);
    assert.equal(await reasoningTokens('text', 'reasoning', count), 887);
});

test('reasoningTokens: no reasoning block gives null, and nothing is counted', async () => {
    let called = 0;
    const count = async () => { called++; return 1381; };
    assert.equal(await reasoningTokens('text', '', count), null);
    assert.equal(called, 0);
});

test('reasoningTokens: a negative difference is never shown', async () => {
    const count = async (s) => (s === 'text' ? 100 : 90);
    assert.equal(await reasoningTokens('text', 'r', count), null);
});
