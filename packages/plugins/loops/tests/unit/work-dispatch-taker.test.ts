import { describe, expect, test } from 'bun:test';
import { PAUSED_END } from '../../daemon/lib/rounds/paused-end.ts';
import { startFerrets, workDispatchTaker } from '../../daemon/lib/rounds/work-dispatch-taker.ts';

const order = (over: Record<string, unknown> = {}) => ({
  action: 'pause',
  task: 'F1',
  project: 'P',
  as: 'helper',
  kind: 'make',
  key: 'work:F1:0',
  why: 'paused for the emergency &F9',
  ...over,
});
const taker = (
  state: 'active' | 'passed' | 'stopped' | 'tripped' | undefined,
  over: {
    pause?: 'none' | 'after-round' | 'held';
    running?: boolean;
    reason?: string | null;
    restart?: { ok: true } | { ok: false; why: string };
  } = {},
) => {
  const calls: [string, unknown, string?][] = [];
  return {
    calls,
    taker: workDispatchTaker({
      get: async () =>
        state === undefined
          ? undefined
          : ({
              task: 'F1',
              state,
              pause: over.pause ?? 'none',
              generation: 3,
              reason: over.reason ?? null,
              config: { runtimes: { builder: 'b', reviewers: ['r1', 'r2'] } },
            } as never),
      stopRun: async (run, reason) => void calls.push(['stop', run, reason]),
      pauseAfterRound: async run => {
        calls.push(['pause', run]);
        return { running: over.running ?? true };
      },
      restartRun: async run => {
        calls.push(['restart', run]);
        return over.restart ?? { ok: true };
      },
    }),
  };
};

describe('the scheduler’s orders for a make task’s rounds', () => {
  test('a pause asks the rounds to stop at the end of the round: nothing is stopped, and the answer says it still runs', async () => {
    const { taker: t, calls } = taker('active');
    expect(await t.dispatch(order() as never)).toEqual({ taken: true, running: true });
    expect(calls.map(each => each[0])).toEqual(['pause']);
  });

  test('a pause whose round already ended (or whose run is held for its last tick) is taken and says the slot is free', async () => {
    const ended = taker('active', { running: false });
    expect(await ended.taker.dispatch(order() as never)).toEqual({ taken: true });
    const held = taker('active', { pause: 'held' });
    expect(await held.taker.dispatch(order() as never)).toEqual({ taken: true });
    expect(held.calls).toEqual([]);
  });

  test('a stop for an emergency is the SCHEDULER’s end: it carries the one cause the board may start again', async () => {
    const { taker: t, calls } = taker('active');
    expect(await t.dispatch(order({ action: 'stop', for: 'F9' }) as never)).toEqual({ taken: true });
    expect(calls).toEqual([['stop', expect.objectContaining({ task: 'F1', state: 'active' }), PAUSED_END]]);
  });

  test('a stop with no emergency (a failed task) ends the rounds at once with the board’s own words: never the scheduler’s cause', async () => {
    const { taker: t, calls } = taker('active');
    expect(await t.dispatch(order({ action: 'stop', why: '&F1 failed: its deadline passed' }) as never)).toEqual({
      taken: true,
    });
    expect(calls).toEqual([['stop', expect.objectContaining({ task: 'F1' }), '&F1 failed: its deadline passed']]);
  });

  test.each(['pause', 'stop'])('a %s of a task with no active rounds has nothing to act on', async action => {
    for (const state of [undefined, 'passed'] as const) {
      const { taker: t, calls } = taker(state);
      expect(await t.dispatch(order({ action }) as never)).toEqual({ taken: false, why: 'F1 has no active rounds' });
      expect(calls).toEqual([]);
    }
  });

  // THE RESTART's taker: the board sends `start` only when the PLAN gave the task a slot, and Loops takes it only for a run the SCHEDULER
  // ended, which is read from the run's OWN end row (its reason), never from a recorded pause request.
  test.each(['held', 'after-round', 'none'] as const)(
    'a start RESTARTS a run the scheduler ended (its reason is the scheduler’s, whatever the pause row says: %s): a fresh run',
    async pause => {
      const { taker: t, calls } = taker('stopped', { pause, reason: PAUSED_END });
      expect(await t.dispatch(order({ action: 'start' }) as never)).toEqual({ taken: true });
      expect(calls.map(each => each[0])).toEqual(['restart']);
    },
  );

  test('a restart Loops refuses is not taken and is NOT idle: the words name the run and say what refused it', async () => {
    const { taker: t } = taker('stopped', {
      pause: 'held',
      reason: PAUSED_END,
      restart: { ok: false, why: 'the spend limit is reached' },
    });
    expect(await t.dispatch(order({ action: 'start' }) as never)).toEqual({
      taken: false,
      why: 'rounds 3 of F1 stopped for an emergency and could not start again: the spend limit is reached',
    });
  });

  test.each([
    [
      'an explicit stop AFTER the pause was asked (a pause row exists)',
      'stopped' as const,
      'after-round' as const,
      'I stop these rounds',
    ],
    ['an explicit stop with no pause row', 'stopped' as const, 'none' as const, 'stopped by the owner'],
    ['a refusal end', 'stopped' as const, 'held' as const, 'F1 is built'],
    ['a run the breaker tripped', 'tripped' as const, 'none' as const, 'the breaker tripped'],
    ['an end with no reason at all', 'stopped' as const, 'after-round' as const, null],
  ])(
    'GPT r5 1: a start for %s is NEVER taken: the answer says explicit and nothing restarts',
    async (_name, state, pause, reason) => {
      const { taker: t, calls } = taker(state, { pause, reason });
      const answer = await t.dispatch(order({ action: 'start' }) as never);
      expect(answer).toEqual({ taken: false, why: expect.stringContaining('their own stop'), explicit: true });
      expect(calls).toEqual([]);
    },
  );

  test('a start for a run still ending after its pause is refused for now (not idle, not explicit): the board asks again next tick', async () => {
    for (const pause of ['after-round', 'held'] as const) {
      const { taker: t, calls } = taker('active', { pause });
      expect(await t.dispatch(order({ action: 'start' }) as never)).toEqual({
        taken: false,
        why: expect.stringContaining('still ending'),
      });
      expect(calls).toEqual([]);
    }
  });

  test.each([
    ['a run that is going', 'active' as const, 'none' as const],
    ['a run that passed', 'passed' as const, 'none' as const],
    ['a run that passed with a pause pending', 'passed' as const, 'after-round' as const],
  ])('a start for %s is idle: nothing the scheduler ended, so nothing restarts', async (_name, state, pause) => {
    const { taker: t, calls } = taker(state, { pause });
    const answer = await t.dispatch(order({ action: 'start' }) as never);
    expect(answer).toEqual({ taken: false, why: expect.any(String), idle: true });
    expect(calls).toEqual([]);
  });

  test('a start for a task with no run is idle and says rounds need the lead’s round plan', async () => {
    const { taker: t, calls } = taker(undefined);
    expect(await t.dispatch(order({ action: 'start' }) as never)).toEqual({
      taken: false,
      why: expect.stringContaining('round plan'),
      idle: true,
    });
    expect(calls).toEqual([]);
  });

  test('a watch task is no rounds: nothing for this taker to do', async () => {
    const { taker: t } = taker('active');
    expect(await t.dispatch(order({ kind: 'watch' }) as never)).toEqual({
      taken: false,
      why: 'loops runs rounds, not watch work',
      idle: true,
    });
  });

  test('D6: a start counts every ferret it launches: the helper, the builder or fixer and each reviewer of the kept run (a task with no run: nobody weighs)', async () => {
    expect(await taker('stopped', { reason: PAUSED_END }).taker.startFerrets?.('F1')).toBe(4);
    expect(await taker(undefined).taker.startFerrets?.('F1')).toBeUndefined();
    expect(startFerrets(undefined)).toBeUndefined();
  });
});
