import test from 'node:test';
import assert from 'node:assert/strict';
import {
    termsOf, normalize, DEFAULTS, reasoningTokens, countText, formatSeconds, genSeconds,
    termsRegex, hexToRgba, searchRegex, countTextMatches, DEFAULT_GROUP_COLOR,
} from '../src/core.js';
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

test('countText counts words and letters only', () => {
    assert.deepEqual(countText("Привет, мир! It's 2026 — test-case"), { words: 5, letters: 20 });
    assert.deepEqual(countText(null), { words: 0, letters: 0 });
});

test('formatSeconds rounds before splitting into minutes', () => {
    assert.equal(formatSeconds(null), '—');
    assert.equal(formatSeconds(12.34), '12.3s');
    assert.equal(formatSeconds(59.96), '1m 0s');
    assert.equal(formatSeconds(90.2), '1m 30s');
    assert.equal(formatSeconds(119.6), '2m 0s');
});

test('genSeconds reads message or active swipe times', () => {
    const msg = { gen_started: '2026-12-23T10:00:00Z', gen_finished: '2026-12-23T10:00:05Z' };
    assert.equal(genSeconds(msg), 5);
    assert.equal(genSeconds({ swipe_id: 1, swipe_info: [null, {
        gen_started: '2026-12-23T10:00:00Z',
        gen_finished: '2026-12-23T10:00:12Z',
    }] }), 12);
    assert.equal(genSeconds({}), null);
    assert.equal(genSeconds({ gen_started: '2026-12-23T10:00:05Z', gen_finished: '2026-12-23T10:00:00Z' }), null);
});

test('termsRegex escapes specials and prefers the longest term', () => {
    assert.equal(termsRegex(''), null);
    assert.equal('ab'.match(termsRegex('a, ab'))[0], 'ab');
    assert.equal('A.B'.match(termsRegex('a.b'))[0], 'A.B');
    assert.equal('axb'.match(termsRegex('a.b')), null);
});

test('hexToRgba converts and falls back to the default color', () => {
    assert.equal(DEFAULT_GROUP_COLOR, '#ffb300');
    assert.equal(hexToRgba('#112233', 0.5), 'rgba(17, 34, 51, 0.5)');
    assert.equal(hexToRgba('bad', 1), 'rgba(255, 179, 0, 1)');
});

test('normalize completes panelOrder without duplicates', () => {
    const order = normalize({ panelOrder: ['tokens', 'tokens', 'bogus'] }).panelOrder;
    assert.equal(order[0], 'tokens');
    assert.equal(order.length, DEFAULTS.panelOrder.length);
    assert.equal(new Set(order).size, order.length);
    assert.deepEqual(normalize({}).panelOrder, DEFAULTS.panelOrder);
});

test('normalize drops empty groups and fixes invalid colors', () => {
    const groups = normalize({ groups: [{ terms: '   ' }, { id: 'x', name: 'N', terms: ' foo ', color: 'red' }] }).groups;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].terms, ' foo ');
    assert.equal(groups[0].color, DEFAULT_GROUP_COLOR);
});

test('searchRegex is a case-insensitive literal phrase', () => {
    assert.equal(searchRegex('   '), null);
    const comma = searchRegex('alpha, gamma');
    assert.equal('ALPHA, GAMMA'.match(comma)[0], 'ALPHA, GAMMA');
    assert.equal('alpha'.match(comma), null);
    assert.equal('**bold**'.match(searchRegex('**'))[0], '**');
    assert.equal('bold'.match(searchRegex('**')), null);
});

test('countTextMatches counts per text node and does not span nodes', () => {
    assert.equal(countTextMatches(['alpha alpha', 'ALPHA'], searchRegex('alpha')), 3);
    assert.equal(countTextMatches(['alpha ', 'beta'], searchRegex('alpha beta')), 0);
    assert.equal(countTextMatches([], searchRegex('alpha')), 0);
});
