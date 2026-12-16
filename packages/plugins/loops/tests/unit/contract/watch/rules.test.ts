import { describe, test } from 'bun:test';
import should from 'should';
import { evaluateRule, evaluateRules, type WatchRule } from '../../../../contract/index.ts';
import { FRESH, seen } from './support.ts';

const rule = (r: Record<string, unknown>) => r as unknown as WatchRule;

describe('exit-nonzero', () => {
  const r = rule({ kind: 'exit-nonzero' });
  test('zero passes, non-zero hits with the code, no code is doubt', () => {
    should(evaluateRule(r, seen({ exitCode: 0 }), FRESH)).eql({ kind: 'pass' });
    should(evaluateRule(r, seen({ exitCode: 2 }), FRESH)).eql({ kind: 'hit', detail: 'exit code 2' });
    should(evaluateRule(r, seen(), FRESH)).eql({ kind: 'doubt' });
  });
});

describe('threshold', () => {
  const above = rule({ kind: 'threshold', op: 'above', limit: 500 });
  const below = rule({ kind: 'threshold', op: 'below', limit: 10 });
  test('above: past hits, equal passes, no number is doubt', () => {
    should(evaluateRule(above, seen({ value: 820 }), FRESH)).eql({ kind: 'hit', detail: 'over 500' });
    should(evaluateRule(above, seen({ value: 500 }), FRESH)).eql({ kind: 'pass' });
    should(evaluateRule(above, seen(), FRESH)).eql({ kind: 'doubt' });
  });
  test('below: past hits, equal passes', () => {
    should(evaluateRule(below, seen({ value: 3 }), FRESH)).eql({ kind: 'hit', detail: 'under 10' });
    should(evaluateRule(below, seen({ value: 10 }), FRESH)).eql({ kind: 'pass' });
  });
});

describe('regex', () => {
  const onMatch = rule({ kind: 'regex', pattern: 'ERR(OR)?', on: 'match' });
  const onAbsent = rule({ kind: 'regex', pattern: 'healthy', on: 'absent' });
  test('match mode hits on a match and passes on none', () => {
    should(evaluateRule(onMatch, seen({ text: 'an ERROR here' }), FRESH).kind).equal('hit');
    should(evaluateRule(onMatch, seen({ text: 'all fine' }), FRESH)).eql({ kind: 'pass' });
  });
  test('absent mode hits when the text is missing the pattern', () => {
    should(evaluateRule(onAbsent, seen({ text: 'healthy' }), FRESH)).eql({ kind: 'pass' });
    should(evaluateRule(onAbsent, seen({ text: 'sick' }), FRESH).kind).equal('hit');
  });
  test('no text is doubt, and an uncompilable pattern is doubt, never a throw', () => {
    should(evaluateRule(onMatch, seen(), FRESH)).eql({ kind: 'doubt' });
    should(evaluateRule(rule({ kind: 'regex', pattern: '(', on: 'match' }), seen({ text: 'x' }), FRESH)).eql({
      kind: 'doubt',
    });
  });
});

describe('changed', () => {
  const r = rule({ kind: 'changed' });
  test('the first good check sets the baseline and passes', () => {
    should(evaluateRule(r, seen({ fingerprint: 'a' }), FRESH)).eql({ kind: 'pass' });
  });
  test('the same fingerprint passes, a different one hits, none is doubt', () => {
    const prev = { failuresInARow: 0, lastFingerprint: 'a' };
    should(evaluateRule(r, seen({ fingerprint: 'a' }), prev)).eql({ kind: 'pass' });
    should(evaluateRule(r, seen({ fingerprint: 'b' }), prev).kind).equal('hit');
    should(evaluateRule(r, seen(), prev)).eql({ kind: 'doubt' });
  });
});

describe('evaluateRules', () => {
  const thr = rule({ kind: 'threshold', op: 'above', limit: 500 });
  const exit = rule({ kind: 'exit-nonzero' });
  test('a hit anywhere wins, even beside a doubt', () => {
    should(evaluateRules([exit, thr], seen({ value: 900 }), FRESH).kind).equal('hit');
  });
  test('all pass is pass; one doubt makes doubt; no rules is doubt', () => {
    should(evaluateRules([exit, thr], seen({ exitCode: 0, value: 1 }), FRESH)).eql({ kind: 'pass' });
    should(evaluateRules([exit, thr], seen({ value: 1 }), FRESH)).eql({ kind: 'doubt' });
    should(evaluateRules([], seen({ value: 1 }), FRESH)).eql({ kind: 'doubt' });
  });
});
