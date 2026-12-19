import { describe, test } from 'bun:test';
import should from 'should';
import { decide, decideWatch, type Verdict } from '../../../../contract/index.ts';
import { FRESH, seen, spec } from './support.ts';

const THRESHOLD = spec().rules;
const say = (verdict: 'quiet' | 'wake', confidence: number): Verdict => ({ verdict, confidence });

describe('decide: fixed rules first', () => {
  test('a rule hit wakes with its detail, whatever the filters say', () => {
    const d = decide(seen({ value: 820 }), FRESH, THRESHOLD, say('quiet', 1), say('quiet', 1));
    should(d).eql({ outcome: 'wake', reason: { code: 'rule-hit', detail: 'over 500' } });
  });

  test('every rule clearly passing is quiet, and the filters are not asked', () => {
    const d = decide(seen({ value: 100 }), FRESH, THRESHOLD, say('wake', 1), say('wake', 1));
    should(d).eql({ outcome: 'quiet', reason: { code: 'rules-pass', detail: 'every rule passed' } });
  });
});

describe('decide: the filters', () => {
  const doubtful = seen(); // no number: the threshold rule cannot say
  test('a confident API verdict decides, either way', () => {
    should(decide(doubtful, FRESH, THRESHOLD, say('quiet', 0.9)).reason.code).equal('api-quiet');
    should(decide(doubtful, FRESH, THRESHOLD, say('wake', 0.9)).outcome).equal('wake');
  });

  test('a shaky API verdict is skipped and the model gets the say', () => {
    const d = decide(doubtful, FRESH, THRESHOLD, say('quiet', 0.5), say('quiet', 0.95));
    should(d.outcome).equal('quiet');
    should(d.reason.code).equal('model-quiet');
  });

  test('the API outranks the model when both are confident', () => {
    should(decide(doubtful, FRESH, THRESHOLD, say('wake', 0.9), say('quiet', 0.99)).reason.code).equal('api-wake');
  });

  test('a confident model wake wakes', () => {
    should(decide(doubtful, FRESH, THRESHOLD, undefined, say('wake', 0.85)).reason.code).equal('model-wake');
  });

  test('confidence exactly at the bar counts; just under does not', () => {
    should(decide(doubtful, FRESH, THRESHOLD, say('quiet', 0.8)).outcome).equal('quiet');
    should(decide(doubtful, FRESH, THRESHOLD, say('quiet', 0.79)).outcome).equal('wake');
  });
});

describe('decide: when in doubt, wake', () => {
  test('a doubt with no verdict wakes', () => {
    should(decide(seen(), FRESH, THRESHOLD).reason.code).equal('doubt');
  });
  test('a doubt with only shaky verdicts wakes', () => {
    should(decide(seen(), FRESH, THRESHOLD, say('quiet', 0.4), say('quiet', 0.7)).outcome).equal('wake');
  });
  test('a watch with no rules and no verdict wakes', () => {
    should(decide(seen({ value: 1 }), FRESH, []).outcome).equal('wake');
  });
});

describe('decide: a failing probe', () => {
  test('an error or a timeout wakes, and no filter can quiet it', () => {
    const err = decide(seen({ status: 'error' }), FRESH, THRESHOLD, say('quiet', 1), say('quiet', 1));
    should(err).eql({ outcome: 'wake', reason: { code: 'probe-error', detail: 'probe failed' } });
    should(decide(seen({ status: 'timeout' }), FRESH, THRESHOLD).reason.detail).equal('probe timed out');
  });

  test('the Nth failure in a row is "probe broken"; N is 3 by default', () => {
    const second = decide(seen({ status: 'error' }), { failuresInARow: 1 }, THRESHOLD);
    should(second.reason.code).equal('probe-error');
    const third = decide(seen({ status: 'timeout' }), { failuresInARow: 2 }, THRESHOLD);
    should(third.outcome).equal('wake');
    should(third.reason.code).equal('probe-broken');
    should(third.reason.detail).containEql('3 failures in a row');
  });

  test('N can be changed', () => {
    should(
      decide(seen({ status: 'error' }), { failuresInARow: 0 }, THRESHOLD, undefined, undefined, 1).reason.code,
    ).equal('probe-broken');
  });

  test('a good check after failures is judged normally', () => {
    should(decide(seen({ value: 1 }), { failuresInARow: 5 }, THRESHOLD).outcome).equal('quiet');
  });
});

describe('decideWatch', () => {
  test('ignores a verdict the watch did not switch on', () => {
    const w = spec({ rules: [{ kind: 'threshold', op: 'above', limit: 5 }] });
    should(decideWatch(w, seen(), FRESH, say('quiet', 1), say('quiet', 1)).outcome).equal('wake');
  });
  test('uses the verdicts the watch switched on', () => {
    const w = spec({ decisionApi: true });
    should(decideWatch(w, seen(), FRESH, say('quiet', 1), say('wake', 1)).reason.code).equal('api-quiet');
    const m = spec({ modelFilter: true });
    should(decideWatch(m, seen(), FRESH, say('quiet', 1), say('quiet', 1)).reason.code).equal('model-quiet');
  });
});
