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
const taker = (state: 'active' | 'done' | undefined) => {
  const stopped: [unknown, string][] = [];
  return {
    stopped,
    taker: workDispatchTaker({
      get: async () => (state === undefined ? undefined : ({ task: 'F1', state } as never)),
      stopRun: async (run, reason) => void stopped.push([run, reason]),
    }),
  };
};

describe('the scheduler’s orders for a make task’s rounds', () => {
  test.each(['pause', 'stop'])('a %s stops the active rounds, with the board’s words as the reason', async action => {
    const { taker: t, stopped } = taker('active');
    expect(await t.dispatch(order({ action }) as never)).toEqual({ taken: true });
    expect(stopped).toEqual([[{ task: 'F1', state: 'active' }, 'paused for the emergency &F9']]);
  });

  test('a task with no active rounds has nothing to stop', async () => {
    for (const state of [undefined, 'done'] as const) {
      const { taker: t, stopped } = taker(state);
      expect(await t.dispatch(order() as never)).toEqual({ taken: false, why: 'F1 has no active rounds' });
      expect(stopped).toEqual([]);
    }
  });

  test('a start is not taken here: it needs the lead’s round plan', async () => {
    const { taker: t, stopped } = taker('active');
    const answer = await t.dispatch(order({ action: 'start' }) as never);
    expect(answer).toEqual({ taken: false, why: expect.stringContaining('round plan') });
    expect(stopped).toEqual([]);
  });

  test('a watch task is no rounds', async () => {
    const { taker: t } = taker('active');
    expect(await t.dispatch(order({ kind: 'watch' }) as never)).toEqual({
      taken: false,
      why: 'loops runs rounds, not watch work',
    });
  });
});
