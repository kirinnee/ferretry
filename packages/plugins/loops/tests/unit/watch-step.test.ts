import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { emptyStats, recordCheck, stopWatch } from '../../contract/index.ts';
import { plan, settle } from '../../daemon/lib/watch/step.ts';
import { pacificTime } from '../../daemon/lib/watch/wake.ts';
import { quiet, spec, T0, virtualClock } from '../support/watch-rig.ts';

const at = (ms: number) => instantFromEpochMs(T0 + ms);

describe('plan: what to do about a watch now', () => {
  test('a stopped watch is idle even when its tick is overdue (D1: the stop is read first)', () => {
    const stats = stopWatch(emptyStats(at(0)), at(1000));
    expect(plan(spec(), stats, at(10 * 60_000))).toEqual({ kind: 'idle' });
  });

  test('the first tick is due at the start; a tick already held is not run again', () => {
    const watch = spec();
    expect(plan(watch, emptyStats(at(0)), at(0))).toEqual({ kind: 'run', tick: at(0) });
    const held = { ...emptyStats(at(0)), lastTickAt: at(0) };
    expect(plan(watch, held, at(30_000))).toEqual({ kind: 'idle' });
  });

  test('a window that has passed ends the watch', () => {
    const watch = spec({ window: { until: at(120_000).toString() } });
    expect(plan(watch, emptyStats(at(0)), at(130_000))).toEqual({ kind: 'end' });
  });
});

describe('settle: one finished check', () => {
  const { clock } = virtualClock();
  const input = (over: Record<string, unknown> = {}) => ({
    spec: spec(),
    stats: emptyStats(at(0)),
    brokenReported: false,
    observation: quiet(clock),
    tick: at(0),
    brokenAfter: 3,
    format: pacificTime,
    ...over,
  });

  test('the tick recorded is the one passed, not the check finish time (D8)', () => {
    const settled = settle(input({ observation: quiet(clock, { at: at(17_000) }) }));
    expect(settled.stats.lastTickAt).toBe(at(0));
    expect(settled.stats.lastRunAt).toBe(at(17_000));
  });

  test('a brokenAfter of 0 or NaN falls back to the default, never "broken on the first failure forever" (D5)', () => {
    const failed = { at: at(0), status: 'error' as const };
    const first = settle(input({ observation: failed, brokenAfter: 0 }));
    expect(first.decision.reason.code).toBe('probe-error');
    const nan = settle(input({ observation: failed, brokenAfter: Number.NaN }));
    expect(nan.decision.reason.code).toBe('probe-error');
  });

  test('a repeat of a reported "broken" sends nothing but never reads as quiet', () => {
    const failed = { at: at(0), status: 'error' as const };
    const stats = recordCheck(recordCheck(emptyStats(at(0)), failed, 'wake', at(0)), failed, 'wake', at(60_000));
    const settled = settle(input({ stats, observation: failed, brokenReported: true, brokenAfter: 3 }));
    expect(settled.decision.reason.code).toBe('probe-broken');
    expect(settled.wake).toBeUndefined();
    expect(settled.outcome).toBe('wake');
    expect(settled.brokenReported).toBe(true);
  });

  test('the wake line says the time in Pacific time', () => {
    const stats = {
      ...emptyStats(at(0)),
      quietRun: 3,
      quietSince: instantFromEpochMs(Date.UTC(2027, 0, 1, 17, 2)),
      checks: 3,
    };
    const settled = settle(input({ stats, observation: quiet(clock, { text: 'ERROR' }) }));
    expect(settled.wake).toContain('9:02 AM');
  });
});

describe('settle: the filters’ verdicts (E13)', () => {
  const { clock } = virtualClock();
  const base = {
    spec: spec({ rules: [], decisionApi: true, modelFilter: true }),
    stats: emptyStats(at(0)),
    brokenReported: false,
    observation: quiet(clock),
    tick: at(0),
    brokenAfter: 3,
    format: pacificTime,
  };

  test('a confident API verdict decides; a model verdict decides when the API gave none; none is doubt, so a wake', () => {
    expect(settle({ ...base, verdicts: { api: { verdict: 'quiet', confidence: 0.9 } } }).decision.reason.code).toBe(
      'api-quiet',
    );
    expect(settle({ ...base, verdicts: { model: { verdict: 'wake', confidence: 0.9 } } }).decision.reason.code).toBe(
      'model-wake',
    );
    expect(settle({ ...base }).decision.reason.code).toBe('doubt');
    expect(settle({ ...base, verdicts: { api: { verdict: 'quiet', confidence: 0.5 } } }).outcome).toBe('wake');
  });

  test('a verdict for a filter the watch did not switch on is ignored', () => {
    const off = { ...base, spec: spec({ rules: [{ kind: 'changed' }], decisionApi: false, modelFilter: false }) };
    expect(settle({ ...off, verdicts: { api: { verdict: 'quiet', confidence: 0.99 } } }).decision.reason.code).not.toBe(
      'api-quiet',
    );
  });
});
