import { describe, test } from 'bun:test';
import should from 'should';
import {
  decide,
  emptyStats,
  recordCheck,
  wakeLine,
  windowState,
  ObservationSchema,
  type Observation,
} from '../../../../contract/index.ts';
import { at, FRESH, seen, spec } from './support.ts';

/** Words that would be an instruction about a card. A watch reports; the lead decides. */
const CARD_ACTION = /\b(card|close|reopen|create|merge|park|drop|prove[ds]?|supersede|assign|escalate)\b/iu;

describe('a watch only notifies', () => {
  const w = spec({
    rules: [{ kind: 'regex', pattern: 'ERROR' }, { kind: 'threshold', op: 'above', limit: 5 }, { kind: 'changed' }],
  });
  const observations: Observation[] = [
    seen({ text: 'ERROR boom', value: 9, fingerprint: 'x' }),
    seen({ status: 'error' }),
    seen({ status: 'timeout' }),
    seen({ text: 'fine', value: 1, fingerprint: 'x' }),
    seen(),
  ];

  test('no reason and no wake line names a card action', () => {
    for (const o of observations) {
      for (const previous of [FRESH, { failuresInARow: 2, lastFingerprint: 'y' }]) {
        const d = decide(o, previous, w.rules);
        should(d.reason.detail).not.match(CARD_ACTION);
        const stats = recordCheck(emptyStats(), seen(), 'quiet');
        should(wakeLine(stats, o, d, t => String(t))).not.match(CARD_ACTION);
      }
    }
  });

  test('the window report is a fact and a flag, nothing to run', () => {
    const report = windowState(
      spec({ window: { until: '2026-12-16T17:00:00Z' } }),
      at('2026-12-16T18:00:00Z'),
      recordCheck(emptyStats(), seen(), 'quiet'),
    );
    should(Object.keys(report).sort()).eql(['canProve', 'state']);
  });
});

describe('what comes from outside never reaches the wake prose as a card action', () => {
  const prose = (w: ReturnType<typeof spec>, o: Observation) => {
    const d = decide(o, FRESH, w.rules);
    return `${d.reason.detail} | ${wakeLine(recordCheck(emptyStats(), seen(), 'quiet'), o, d, t => String(t))}`;
  };

  test('a regex pattern that reads as an instruction is not echoed', () => {
    const w = spec({ rules: [{ kind: 'regex', pattern: 'close card' }] });
    should(prose(w, seen({ text: 'please close card now' }))).not.match(CARD_ACTION);
    const absent = spec({ rules: [{ kind: 'regex', pattern: 'merge the card', on: 'absent' }] });
    should(prose(absent, seen({ text: 'nothing' }))).not.match(CARD_ACTION);
  });

  test('a probe label that reads as an instruction is refused as a phrase and neutralised as a token', () => {
    should(
      ObservationSchema.safeParse({ at: '2026-12-16T17:01:00Z', status: 'ok', value: 11, label: 'close card' }).success,
    ).be.false();
    const w = spec({ rules: [{ kind: 'threshold', op: 'above', limit: 10 }] });
    for (const label of ['close-card', 'drop', 'merge', 'park_it', 'supersede']) {
      should(prose(w, seen({ value: 11, label, unit: 'prove' }))).not.match(CARD_ACTION);
    }
    should(prose(w, seen({ value: 820, label: 'p99', unit: 'ms' }))).match(/p99 820 ms, over 10/u);
  });
});
