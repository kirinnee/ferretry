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
    task: 'F12',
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

  test('one thing that happened wakes once: the same answer again, and a number that stays past its limit', () => {
    const alarm = (fingerprint: string, over: object = {}) => quiet(clock, { exitCode: 1, fingerprint, ...over });
    const run = (rules: unknown[], observations: readonly (readonly [ReturnType<typeof quiet>, number])[]) => {
      let stats = emptyStats(at(0));
      let log: { tickAt: ReturnType<typeof at>; reason: string }[] = [];
      return observations.map(([observation, minute]) => {
        const settled = settle(input({ spec: spec({ rules }), stats, observation, tick: at(minute * 60_000), log }));
        stats = settled.stats;
        log = [{ tickAt: at(minute * 60_000), reason: settled.reason }, ...log];
        expect(settled.outcome === 'wake' || settled.wake === undefined).toBe(true);
        return settled.wake !== undefined;
      });
    };
    const failed = [{ kind: 'exit-nonzero' }];
    const fine = quiet(clock, { fingerprint: 'fine' });
    // the same failure twice; the same with other words in its output; a good run; the first failure again, within the hour
    const story = [alarm('a'), alarm('a'), alarm('b'), fine, alarm('a')].map((each, i) => [each, i] as const);
    expect(run(failed, story)).toEqual([true, false, false, false, false]);
    // another exit code is another failure, and a watch for what changed compares the whole answer
    expect(
      run(failed, [
        [alarm('a'), 0],
        [alarm('a', { exitCode: 2 }), 1],
      ]),
    ).toEqual([true, true]);
    expect(
      run(
        [{ kind: 'changed' }],
        [fine, alarm('a'), alarm('b'), alarm('b')].map((each, i) => [each, i] as const),
      ),
    ).toEqual([false, true, true, false]);
    // still going on the next day: told once more, then quiet again
    expect(
      run(failed, [
        [alarm('a'), 0],
        [alarm('a'), 1439],
        [alarm('a'), 1441],
        [alarm('a'), 1442],
      ]),
    ).toEqual([true, false, true, false]);
    const slow = (value: number) => alarm(String(value), { value });
    const limit = [{ kind: 'threshold', op: 'above', limit: 500 }];
    expect(
      run(limit, [
        [slow(820), 0],
        [slow(831), 1],
        [slow(100), 2],
        [slow(900), 3],
        [slow(900), 61],
      ]),
    ).toEqual([true, false, false, false, true]);
    // two limits: the second one is told although the first is still past, and the wake names both
    const two = [limit[0], { kind: 'threshold', op: 'above', limit: 900 }];
    expect(
      run(two, [
        [slow(820), 0],
        [slow(950), 1],
        [slow(960), 2],
        [slow(820), 3],
        [slow(820), 60],
      ]),
    ).toEqual([true, true, false, false, true]);
    expect(settle(input({ spec: spec({ rules: two }), observation: slow(950) })).wake).toContain('over 500, over 900');
    // a check that sees again what was told never reads as quiet, and says so in the Log
    const told = settle(input({ spec: spec({ rules: failed }), observation: alarm('a') }));
    expect(told.wake).toContain('once a day');
    // and it says how to hear of it at once after a cure
    expect(told.wake).toContain('`fy watch heard F12`');
    const again = settle(
      input({
        spec: spec({ rules: failed }),
        stats: told.stats,
        log: [{ tickAt: at(0), reason: told.reason }],
        observation: alarm('a'),
        tick: at(60_000),
      }),
    );
    // while a wake is still owed nothing was told yet
    const away = {
      stats: told.stats,
      log: [{ tickAt: at(0), reason: told.reason }],
      observation: alarm('a'),
      tick: at(60_000),
      owed: true,
    };
    expect(settle(input({ spec: spec({ rules: failed }), ...away })).wake).toBeDefined();
    expect([again.outcome, again.reason.endsWith('(already reported)')]).toEqual(['wake', true]);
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
    task: 'F12',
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
