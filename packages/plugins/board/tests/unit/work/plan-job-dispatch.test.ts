import { expect, test } from 'bun:test';
import type { ReconcileReport } from '../../../daemon/lib/work/reconciler.ts';
import { NOW } from '../../support/board.ts';
import { named, rig } from '../../support/work-plan-rig.ts';

const report = (over: Partial<ReconcileReport> = {}): ReconcileReport => ({
  started: [],
  continued: [],
  resumed: [],
  ordered: [],
  stopped: [],
  closed: [],
  freed: false,
  ...over,
});

/** The rig's planner and sweep, with a reconciler that answers from a list and remembers what the board looked like when it ran. */
const job = (answers: ReconcileReport[], tasks = [named('F1', { kind: 'find-out' })]) => {
  const asked: { stages: Record<string, string | undefined> }[] = [];
  // eslint-disable-next-line prefer-const
  let r: ReturnType<typeof rig>;
  const reconciler = {
    run: async () => {
      asked.push({ stages: Object.fromEntries([...r.tasks].map(([id, task]) => [id, task.work?.stage])) });
      return answers.shift() ?? report();
    },
  };
  r = rig(tasks, {}, {}, reconciler);
  return { r, asked, wired: r.planner };
};

test('a tick reconciles AFTER its sweep and its plan were committed: the failed task is already failed when the reconciler runs', async () => {
  const { wired, asked, r } = job([report()], [named('F1'), named('F2', { deadline: NOW })]);
  const out = await wired.tick();
  expect(asked).toHaveLength(1);
  expect(asked[0]?.stages.F2).toBe('failed');
  expect(out.failed).toEqual(['F2']);
  expect(out.dispatch).toEqual(report());
  expect(r.tasks.get('F2')?.work?.stage).toBe('failed');
});

test('a tick that stopped a ferret plans and reconciles again in the same tick, once more only', async () => {
  const { wired, asked } = job([
    report({ freed: true, stopped: [{ task: 'F2', ferret: 'a', why: 'it failed' }] }),
    report({ freed: true, started: [{ task: 'F1', ferret: 'b' }], held: 'second' }),
  ]);
  const out = await wired.tick();
  expect(asked).toHaveLength(2);
  expect(out.dispatch?.stopped).toEqual([{ task: 'F2', ferret: 'a', why: 'it failed' }]);
  expect(out.dispatch?.started).toEqual([{ task: 'F1', ferret: 'b' }]);
  expect(out.dispatch?.held).toBe('second');
  expect(out.dispatch?.freed).toBe(true);
});

test('a task the SECOND sweep fails is in the board the second reconcile reads (its stop intent is committed with the fail)', async () => {
  const tasks = [named('F1'), named('F2', { deadline: NOW }), named('F3')];
  let passes = 0;
  const seen: (string | undefined)[] = [];
  // eslint-disable-next-line prefer-const
  let wired: ReturnType<typeof rig>;
  const reconciler = {
    run: async () => {
      passes += 1;
      seen.push(wired.tasks.get('F3')?.work?.stage);
      // while the first pass reconciled, the clock passed F3's deadline
      if (passes === 1)
        wired.tasks.set('F3', {
          ...(tasks[2] as never as { work: object }),
          work: { ...(tasks[2] as never as { work: object }).work, deadline: NOW },
        } as never);
      return report({ freed: passes === 1 });
    },
  };
  wired = rig(tasks, {}, {}, reconciler);
  const out = await wired.planner.tick();
  expect(seen).toEqual(['work', 'failed']);
  expect([...out.failed].sort()).toEqual(['F2', 'F3']);
});

test('what the first pass said of why nothing started stands when the second says nothing', async () => {
  const { wired } = job([report({ freed: true, held: 'first' }), report()]);
  expect((await wired.tick()).dispatch?.held).toBe('first');
});

test('with no reconciler a tick only plans, and a preview never reconciles', async () => {
  const bare = rig([named('F1')]);
  expect((await bare.planner.tick()).dispatch).toBeUndefined();
  const { wired, asked } = job([report()]);
  const previewed = await wired.preview();
  expect(asked).toEqual([]);
  expect('dispatch' in previewed).toBe(false);
});
