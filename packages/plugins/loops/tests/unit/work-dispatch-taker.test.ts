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
  state: 'active' | 'done' | undefined,
  over: { pause?: 'none' | 'after-round' | 'held'; running?: boolean } = {},
) => {
  const calls: [string, unknown, string?][] = [];
  return {
    calls,
    taker: workDispatchTaker({
      get: async () =>
        state === undefined ? undefined : ({ task: 'F1', state, pause: over.pause ?? 'none' } as never),
      stopRun: async (run, reason) => void calls.push(['stop', run, reason]),
      pauseAfterRound: async run => {
        calls.push(['pause', run]);
        return { running: over.running ?? true };
      },
      resumeRun: async run => void calls.push(['resume', run]),
    }),
  };
};

describe('the scheduler’s orders for a make task’s rounds', () => {
  test('a pause asks the rounds to stop at the end of the round: nothing is stopped, and the answer says it still runs', async () => {
    const { taker: t, calls } = taker('active');
    expect(await t.dispatch(order() as never)).toEqual({ taken: true, running: true });
    expect(calls.map(each => each[0])).toEqual(['pause']);
  });

  test('a pause whose round already ended (or whose run is held) is taken and says the slot is free', async () => {
    const ended = taker('active', { running: false });
    expect(await ended.taker.dispatch(order() as never)).toEqual({ taken: true });
    const held = taker('active', { pause: 'held' });
    expect(await held.taker.dispatch(order() as never)).toEqual({ taken: true });
    expect(held.calls).toEqual([]);
  });

  test('a stop (a failed task) ends the rounds at once, with the board’s words as the reason', async () => {
    const { taker: t, calls } = taker('active');
    expect(await t.dispatch(order({ action: 'stop' }) as never)).toEqual({ taken: true });
    expect(calls).toEqual([['stop', { task: 'F1', state: 'active', pause: 'none' }, 'paused for the emergency &F9']]);
  });

  test.each(['pause', 'stop'])('a %s of a task with no active rounds has nothing to act on', async action => {
    for (const state of [undefined, 'done'] as const) {
      const { taker: t, calls } = taker(state);
      expect(await t.dispatch(order({ action }) as never)).toEqual({ taken: false, why: 'F1 has no active rounds' });
      expect(calls).toEqual([]);
    }
  });

  test.each(['after-round', 'held'] as const)('a start RESUMES a run paused (%s): the pause clears', async pause => {
    const { taker: t, calls } = taker('active', { pause });
    expect(await t.dispatch(order({ action: 'start' }) as never)).toEqual({ taken: true });
    expect(calls.map(each => each[0])).toEqual(['resume']);
  });

  test.each([
    ['a run that is not paused', 'active' as const],
    ['a run that ended', 'done' as const],
    ['no run', undefined],
  ])('a start for %s is not taken: starting rounds needs the lead’s round plan', async (_name, state) => {
    const { taker: t, calls } = taker(state);
    const answer = await t.dispatch(order({ action: 'start' }) as never);
    expect(answer).toEqual({ taken: false, why: expect.stringContaining('round plan') });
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
