import { expect, test } from 'bun:test';
import type { DispatchReport } from '../../../daemon/lib/work/dispatch.ts';
import { NOW } from '../../support/board.ts';
import { named, rig } from '../../support/work-plan-rig.ts';

const report = (over: Partial<DispatchReport> = {}): DispatchReport => ({
  started: [],
  resumed: [],
  ordered: [],
  paused: [],
  stopped: [],
  handedBack: [],
  waiting: [],
  refused: [],
  freed: false,
  ...over,
});

/** The rig's planner and sweep, with a dispatcher that answers from a list and remembers what it was asked. */
const job = (answers: DispatchReport[], tasks = [named('F1', { kind: 'find-out' })]) => {
  const asked: { plan: unknown; failed: readonly string[] }[] = [];
  const dispatcher = {
    run: async (planned: { plan: unknown }, failed: readonly string[]) => {
      asked.push({ plan: planned.plan, failed });
      return answers.shift() ?? report();
    },
  };
  const r = rig(tasks, {}, {}, dispatcher);
  return { r, asked, wired: r.planner };
};

test('a tick dispatches the plan it made, with the tasks its sweep failed', async () => {
  const { wired, asked, r } = job([report()], [named('F1'), named('F2', { deadline: NOW })]);
  const out = await wired.tick();
  expect(asked).toHaveLength(1);
  expect(asked[0]?.failed).toEqual(['F2']);
  expect(out.dispatch).toEqual(report());
  expect(r.tasks.get('F2')?.work?.stage).toBe('failed');
});

test('a tick that stopped a ferret plans and dispatches again in the same tick, once more only', async () => {
  const { wired, asked } = job([
    report({ freed: true, stopped: [{ task: 'F2', ferret: 'a' }] }),
    report({ freed: true, started: [{ task: 'F1', ferret: 'b' }], held: 'second' }),
  ]);
  const out = await wired.tick();
  expect(asked).toHaveLength(2);
  expect(asked[1]?.failed).toEqual([]);
  expect(out.dispatch?.stopped).toEqual([{ task: 'F2', ferret: 'a' }]);
  expect(out.dispatch?.started).toEqual([{ task: 'F1', ferret: 'b' }]);
  expect(out.dispatch?.held).toBe('second');
  expect(out.dispatch?.freed).toBe(true);
});

test('what the first pass said of why nothing started stands when the second says nothing', async () => {
  const { wired } = job([report({ freed: true, held: 'first' }), report()]);
  expect((await wired.tick()).dispatch?.held).toBe('first');
});

test('with no dispatcher a tick only plans, and a preview never dispatches', async () => {
  const bare = rig([named('F1')]);
  expect((await bare.planner.tick()).dispatch).toBeUndefined();
  const { wired, asked } = job([report()]);
  const previewed = await wired.preview();
  expect(asked).toEqual([]);
  expect('dispatch' in previewed).toBe(false);
});
