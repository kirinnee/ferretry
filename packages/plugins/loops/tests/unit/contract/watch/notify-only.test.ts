import { describe, test } from 'bun:test';
import should from 'should';
import {
  decide,
  emptyStats,
  recordCheck,
  wakeLine,
  windowState,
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
