import { describe, test } from 'bun:test';
import should from 'should';
import {
  clipObservationText,
  decideWatch,
  evaluateRule,
  evaluateRules,
  matchesWithin,
  WatchSpecSchema,
  type WatchRule,
} from '../../../../contract/index.ts';
import { FRESH, seen, spec } from './support.ts';

const withRule = (r: Record<string, unknown>) => ({
  probe: { kind: 'command', target: 'true', timeoutSec: 10 },
  everySec: 60,
  window: 'forever',
  rules: [r],
  wake: ':jonas',
  decisionApi: false,
  modelFilter: false,
});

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

describe('a clipped reading', () => {
  const found = rule({ kind: 'regex', pattern: 'ERROR', on: 'match' });
  const healthy = 'healthy\n'.repeat(8192);
  test('the tail past the clip that holds ERROR is doubt, never a clear pass', () => {
    const clipped = clipObservationText(healthy + 'ERROR\n');
    should(clipped.truncated).be.true();
    should(evaluateRule(found, seen(clipped), FRESH)).eql({ kind: 'doubt' });
    const w = spec({ rules: [found] });
    should(decideWatch(w, seen(clipped), FRESH).outcome).equal('wake');
  });
  test('a match inside the clipped part is still a hit', () => {
    const clipped = clipObservationText('ERROR\n' + healthy);
    should(evaluateRule(found, seen(clipped), FRESH).kind).equal('hit');
  });
  test('an absent-mode rule cannot call a clipped text missing its pattern', () => {
    const absent = rule({ kind: 'regex', pattern: 'ALL GOOD', on: 'absent' });
    should(evaluateRule(absent, seen(clipObservationText(healthy + 'ERROR')), FRESH)).eql({ kind: 'doubt' });
    should(evaluateRule(absent, seen(clipObservationText('ALL GOOD' + healthy)), FRESH)).eql({ kind: 'pass' });
  });
  test('a whole reading under the cap is not clipped', () => {
    should(clipObservationText('short')).eql({ text: 'short', truncated: false });
    should(evaluateRule(found, seen({ text: 'short' }), FRESH)).eql({ kind: 'pass' });
  });
});

describe('a regex that gives up', () => {
  test('a super-linear pattern is refused when the spec is parsed', () => {
    for (const pattern of [
      '(a+)+$|ERROR',
      '(a*)*b',
      '(?:a?){40}a{40}',
      '(a|aa)+$',
      '(x+x+)+y',
      '(a)\\1',
      '.*a.*b',
      'a.*b.*c',
    ]) {
      should(WatchSpecSchema.safeParse(withRule({ kind: 'regex', pattern })).success).be.false();
    }
  });
  test('plain, linear patterns still parse', () => {
    for (const pattern of ['ERROR', 'ERR(OR)?', '(?:foo|bar)+', '\\d+ms', 'status: (ok|fail)', '[a-z]+\\.log']) {
      should(WatchSpecSchema.safeParse(withRule({ kind: 'regex', pattern })).success).be.true();
    }
  });
  test('a false answer that took longer than the budget is doubt: the engine gives up with false, it does not throw', () => {
    should(matchesWithin('zzz', 'abc', -1)).be.undefined();
    should(matchesWithin('abc', 'abc', -1)).be.true();
  });
});
