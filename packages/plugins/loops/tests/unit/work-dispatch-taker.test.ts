import { describe, expect, test } from 'bun:test';
import { workDispatchTaker } from '../../daemon/lib/rounds/work-dispatch-taker.ts';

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
  state: 'active' | 'done' | 'stopped' | undefined,
  over: {
    pause?: 'none' | 'after-round' | 'held';
    running?: boolean;
    restart?: { ok: true } | { ok: false; why: string };
  } = {},
) => {
  const calls: [string, unknown, string?][] = [];
  return {
    calls,
    taker: workDispatchTaker({
      get: async () =>
        state === undefined ? undefined : ({ task: 'F1', state, pause: over.pause ?? 'none', generation: 3 } as never),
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

  test('a stop (a failed task) ends the rounds at once, with the board’s words as the reason', async () => {
    const { taker: t, calls } = taker('active');
    expect(await t.dispatch(order({ action: 'stop' }) as never)).toEqual({ taken: true });
    expect(calls).toEqual([
      ['stop', { task: 'F1', state: 'active', pause: 'none', generation: 3 }, 'paused for the emergency &F9'],
    ]);
  });

  test.each(['pause', 'stop'])('a %s of a task with no active rounds has nothing to act on', async action => {
    for (const state of [undefined, 'done'] as const) {
      const { taker: t, calls } = taker(state);
      expect(await t.dispatch(order({ action }) as never)).toEqual({ taken: false, why: 'F1 has no active rounds' });
      expect(calls).toEqual([]);
    }
  });

  // THE LEVEL RULE's taker: the board sends `start` every tick for a make task a live helper holds, so it is idempotent and it
  // restarts only a run the board's OWN pause ended (a pause row at the run's generation: `after-round` or `held`).
  test.each(['held', 'after-round'] as const)(
    'a start RESTARTS a run the scheduler’s pause ended (pause %s, the second before the first round too): a fresh run',
    async pause => {
      const { taker: t, calls } = taker('stopped', { pause });
      expect(await t.dispatch(order({ action: 'start' }) as never)).toEqual({ taken: true });
      expect(calls.map(each => each[0])).toEqual(['restart']);
    },
  );

  test('a restart Loops refuses is not taken and is NOT idle: the words name the run and say what refused it', async () => {
    const { taker: t } = taker('stopped', {
      pause: 'held',
      restart: { ok: false, why: 'the spend limit is reached' },
    });
    expect(await t.dispatch(order({ action: 'start' }) as never)).toEqual({
      taken: false,
      why: 'rounds 3 of F1 stopped for an emergency and could not start again: the spend limit is reached',
    });
  });

  test.each([
    ['a run that is going', 'active' as const, 'none' as const],
    ['a run that is still ending its round', 'active' as const, 'after-round' as const],
    ['a run the lead, the owner or the Warden stopped (no pause row)', 'stopped' as const, 'none' as const],
    ['a run that passed', 'done' as const, 'none' as const],
    ['a run that passed with a pause pending', 'done' as const, 'after-round' as const],
  ])('a start for %s is idle: nothing the board’s pause ended, so nothing restarts', async (_name, state, pause) => {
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

  test('a watch task is no rounds', async () => {
    const { taker: t } = taker('active');
    expect(await t.dispatch(order({ kind: 'watch' }) as never)).toEqual({
      taken: false,
      why: 'loops runs rounds, not watch work',
    });
  });
});
