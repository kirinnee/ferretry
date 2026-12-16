import { describe, test } from 'bun:test';
import should from 'should';
import {
  clipObservationText,
  decideWatch,
  evaluateRule,
  evaluateRules,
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

describe('contains and not-contains', () => {
  const has = rule({ kind: 'contains', text: 'ERROR', ignoreCase: false });
  const lacks = rule({ kind: 'not-contains', text: 'healthy', ignoreCase: false });
  test('contains hits when the phrase is there and passes when it is not', () => {
    should(evaluateRule(has, seen({ text: 'an ERROR here' }), FRESH).kind).equal('hit');
    should(evaluateRule(has, seen({ text: 'all fine' }), FRESH)).eql({ kind: 'pass' });
  });
  test('not-contains hits when the phrase is missing and passes when it is there', () => {
    should(evaluateRule(lacks, seen({ text: 'healthy' }), FRESH)).eql({ kind: 'pass' });
    should(evaluateRule(lacks, seen({ text: 'sick' }), FRESH).kind).equal('hit');
  });
  test('the match is exact text, case-sensitive unless asked, and regex characters mean nothing', () => {
    should(evaluateRule(has, seen({ text: 'an error here' }), FRESH)).eql({ kind: 'pass' });
    should(
      evaluateRule(rule({ kind: 'contains', text: 'ERROR', ignoreCase: true }), seen({ text: 'an error' }), FRESH).kind,
    ).equal('hit');
    const dotted = rule({ kind: 'contains', text: 'a.c', ignoreCase: false });
    should(evaluateRule(dotted, seen({ text: 'abc' }), FRESH)).eql({ kind: 'pass' });
    should(evaluateRule(dotted, seen({ text: 'a.c' }), FRESH).kind).equal('hit');
    const dollar = rule({ kind: 'not-contains', text: 'healthy$', ignoreCase: false });
    should(evaluateRule(dollar, seen({ text: 'healthy ERROR' }), FRESH).kind).equal('hit');
  });
  test('no text is doubt', () => {
    should(evaluateRule(has, seen(), FRESH)).eql({ kind: 'doubt' });
    should(evaluateRule(lacks, seen(), FRESH)).eql({ kind: 'doubt' });
  });
  test('the old regex kind is gone, and a phrase is bounded', () => {
    should(WatchSpecSchema.safeParse(withRule({ kind: 'regex', pattern: 'ERROR' })).success).be.false();
    should(WatchSpecSchema.safeParse(withRule({ kind: 'contains', text: '' })).success).be.false();
    should(WatchSpecSchema.safeParse(withRule({ kind: 'contains', text: 'x'.repeat(201) })).success).be.false();
    should(WatchSpecSchema.safeParse(withRule({ kind: 'contains', text: '(a+)+$' })).success).be.true();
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
  const has = rule({ kind: 'contains', text: 'ERROR', ignoreCase: false });
  const lacks = rule({ kind: 'not-contains', text: 'healthy', ignoreCase: false });
  const healthy = 'healthy\n'.repeat(8192);
  test('contains: found in the kept text is a settled hit; not found is doubt, never a clear pass', () => {
    const tail = clipObservationText(healthy + 'ERROR\n');
    should(tail.truncated).be.true();
    should(evaluateRule(has, seen(tail), FRESH)).eql({ kind: 'doubt' });
    should(decideWatch(spec({ rules: [has] }), seen(tail), FRESH).outcome).equal('wake');
    should(evaluateRule(has, seen(clipObservationText('ERROR\n' + healthy)), FRESH).kind).equal('hit');
  });
  test('not-contains: found in the kept text is a settled pass; not found is doubt, never a hit', () => {
    should(evaluateRule(lacks, seen(clipObservationText(healthy + 'ERROR')), FRESH)).eql({ kind: 'pass' });
    should(evaluateRule(lacks, seen(clipObservationText('x'.repeat(20000))), FRESH)).eql({ kind: 'doubt' });
    should(decideWatch(spec({ rules: [lacks] }), seen(clipObservationText('x'.repeat(20000))), FRESH).outcome).equal(
      'wake',
    );
  });
  test('a big healthy page that still says OK is quiet, check after check (the 16 KiB false-wake)', () => {
    const body = clipObservationText('{"status":"ok",' + '"x":1,'.repeat(5000) + '}');
    should(body.truncated).be.true();
    const ok = rule({ kind: 'not-contains', text: '"status":"ok"', ignoreCase: false });
    should(evaluateRule(ok, seen(body), FRESH)).eql({ kind: 'pass' });
    const w = spec({ rules: [ok], decisionApi: false, modelFilter: false });
    const d = decideWatch(w, seen(body), FRESH);
    should(d.outcome).equal('quiet');
    // The same phrase beyond the cut is doubt, never a quiet read of text nobody saw.
    const gone = clipObservationText('x'.repeat(20000) + '"status":"ok"');
    should(decideWatch(w, seen(gone), FRESH).outcome).equal('wake');
  });
  test('ignoreCase on a clip cut right after a Greek sigma does not read the phrase as found (final sigma)', () => {
    // Lowercased, the kept text ends in final \u03C2 ("\u03B1\u03C2") but the whole text has a mid-word \u03C3 ("\u03B1\u03C3\u03B1"): a
    // lowercase fold would call the phrase found in the clip and absent from the whole, a false quiet.
    const sigma = rule({ kind: 'not-contains', text: '\u0391\u03A3', ignoreCase: true });
    const clipped = clipObservationText('x'.repeat(16382) + '\u0391\u03A3\u0391');
    should(clipped.truncated).be.true();
    should(clipped.text.endsWith('\u0391\u03A3')).be.true();
    // Found in the kept text, and the whole text holds it too (\u03A3 matches \u03C3 under an upper-case fold): settled pass.
    // The same text with no cut (it is the whole reading) must agree with the clipped one.
    should(evaluateRule(sigma, seen(clipped), FRESH)).eql({ kind: 'pass' });
    should(evaluateRule(sigma, seen({ text: 'xx\u03B1\u03C3\u03B1' }), FRESH)).eql({ kind: 'pass' });
  });
  test('a whole reading under the cap is not clipped', () => {
    should(clipObservationText('short')).eql({ text: 'short', truncated: false });
    should(evaluateRule(has, seen({ text: 'short' }), FRESH)).eql({ kind: 'pass' });
    should(evaluateRule(lacks, seen({ text: 'short' }), FRESH).kind).equal('hit');
  });
});

describe('the rules read no clock', () => {
  test('the same input gives the same verdict whatever the clock does', () => {
    const has = rule({ kind: 'contains', text: 'ERROR', ignoreCase: false });
    const verdicts = new Set<string>();
    const real = performance.now;
    try {
      for (const tick of [0, 300, 99999]) {
        performance.now = () => tick;
        verdicts.add(JSON.stringify(evaluateRule(has, seen({ text: 'healthy' }), FRESH)));
      }
    } finally {
      performance.now = real;
    }
    should(verdicts.size).equal(1);
  });
});
