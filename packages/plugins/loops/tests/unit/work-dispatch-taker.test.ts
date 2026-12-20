import { describe, expect, test } from 'bun:test';
import { startFerrets, workDispatchTaker } from '../../daemon/lib/rounds/work-dispatch-taker.ts';

const order = (over: Record<string, unknown> = {}) => ({
  action: 'stop',
  task: 'F1',
  project: 'P',
  as: 'helper',
  kind: 'make',
  key: 'work:F1:0',
  why: '&F1 failed: its deadline passed',
  ...over,
});
const taker = (state: 'active' | 'passed' | 'stopped' | 'tripped' | undefined) => {
  const stopped: [unknown, string][] = [];
  return {
    stopped,
    taker: workDispatchTaker({
      get: async () =>
        state === undefined
          ? undefined
          : ({
              task: 'F1',
              state,
              generation: 3,
              reason: null,
              config: { runtimes: { builder: 'b', reviewers: ['r1', 'r2'] } },
            } as never),
      stopRun: async (run, reason) => void stopped.push([run, reason]),
    }),
  };
};

describe('a stop order', () => {
  test('ends the active rounds at once with the board’s own words', async () => {
    const t = taker('active');
    expect(await t.taker.dispatch(order() as never)).toEqual({ taken: true });
    expect(t.stopped).toEqual([
      [expect.objectContaining({ task: 'F1', generation: 3 }), '&F1 failed: its deadline passed'],
    ]);
  });

  test.each([undefined, 'passed', 'stopped', 'tripped'] as const)(
    'has nothing to stop when the run is %s',
    async state => {
      const t = taker(state);
      expect(await t.taker.dispatch(order() as never)).toEqual({ taken: false, why: 'F1 has no active rounds' });
      expect(t.stopped).toEqual([]);
    },
  );

  test('a watch task is no rounds: Loops does not run it', async () => {
    const t = taker('active');
    expect(await t.taker.dispatch(order({ kind: 'watch' }) as never)).toEqual({
      taken: false,
      why: 'loops runs rounds, not watch work',
    });
    expect(t.stopped).toEqual([]);
  });
});

describe('how many ferrets a make task’s rounds hold or will launch', () => {
  test('an active run is its helper, its builder and every reviewer', () => {
    expect(startFerrets({ state: 'active', config: { runtimes: { reviewers: ['a', 'b'] } } } as never)).toBe(4);
    expect(startFerrets({ state: 'active', config: { runtimes: { reviewers: [] } } } as never)).toBe(2);
  });

  test('no run, or a run that ended (passed, tripped, stopped), is no weight: the helper alone', () => {
    expect(startFerrets(undefined)).toBeUndefined();
    for (const state of ['passed', 'tripped', 'stopped'] as const)
      expect(startFerrets({ state, config: { runtimes: { reviewers: ['a'] } } } as never)).toBeUndefined();
  });

  test('the taker answers it from its run store, for a task it has no run of too', async () => {
    expect(await taker('active').taker.startFerrets?.('F1')).toBe(4);
    expect(await taker(undefined).taker.startFerrets?.('F1')).toBeUndefined();
    expect(await taker('passed').taker.startFerrets?.('F1')).toBeUndefined();
  });
});
