import test from 'node:test';
import assert from 'node:assert/strict';
import { matchComment, normalizeCommentText, selectMatchingAutomation } from '../api/_lib/keywords.js';

test('normalizeCommentText collapses whitespace, strips zero-width chars and trims', () => {
  assert.equal(normalizeCommentText('  send\u200B   me\t the link  '), 'send me the link');
});

test('any: matches when the comment contains a keyword (case-insensitive)', () => {
  const result = matchComment('Can you SEND the link please', ['link'], 'any');
  assert.equal(result.matched, true);
  assert.deepEqual(result.matchedKeywords, ['link']);
});

test('any: does not match when no keyword is present', () => {
  assert.equal(matchComment('nice reel', ['link'], 'any').matched, false);
});

test('any: reports every keyword that appears', () => {
  const result = matchComment('send price and link', ['link', 'price', 'guide'], 'any');
  assert.equal(result.matched, true);
  assert.deepEqual(result.matchedKeywords.sort(), ['link', 'price']);
});

test('exact: requires the whole comment to equal the keyword, case-sensitively', () => {
  assert.equal(matchComment('link', ['link'], 'exact').matched, true);
  assert.equal(matchComment('Link', ['link'], 'exact').matched, false);
  assert.equal(matchComment('link please', ['link'], 'exact').matched, false);
});

test('case_insensitive: ignores case but still needs a full match', () => {
  assert.equal(matchComment('LINK', ['link'], 'case_insensitive').matched, true);
  assert.equal(matchComment('link please', ['link'], 'case_insensitive').matched, false);
});

test('all: requires every keyword inside one comment', () => {
  assert.equal(matchComment('send link and price', ['link', 'price'], 'all').matched, true);
  const partial = matchComment('send link', ['link', 'price'], 'all');
  assert.equal(partial.matched, false);
  assert.deepEqual(partial.matchedKeywords, ['link']);
});

test('empty or malformed input never matches', () => {
  assert.equal(matchComment('', ['link'], 'any').matched, false);
  assert.equal(matchComment('link', [], 'any').matched, false);
  assert.equal(matchComment('link', null, 'any').matched, false);
});

test('unicode normalization means visually identical text matches', () => {
  assert.equal(matchComment('ｌｉｎｋ'.normalize('NFKC'), ['link'], 'case_insensitive').matched, true);
});

test('selectMatchingAutomation skips inactive automations and returns the first match', () => {
  const automations = [
    { id: 'off', is_active: false, keywords: ['link'], matching_rule: 'any' },
    { id: 'on', is_active: true, keywords: ['link'], matching_rule: 'any' },
  ];
  const selected = selectMatchingAutomation('LINK', automations);
  assert.equal(selected.automation.id, 'on');
  assert.deepEqual(selected.matchedKeywords, ['link']);
});

test('selectMatchingAutomation returns null when nothing matches', () => {
  assert.equal(selectMatchingAutomation('hello', [{ is_active: true, keywords: ['link'], matching_rule: 'any' }]), null);
});
