import { expect, test } from 'bun:test';
import type { DispatchReport } from '../../../daemon/lib/work/dispatch.ts';
import { NOW } from '../../support/board.ts';
import { named, rig } from '../../support/work-plan-rig.ts';

const report = (over: Partial<DispatchReport> = {}): DispatchReport => ({
  started: [],
  continued: [],
  resumed: [],
  ordered: [],
  stopped: [],
  handedBack: [],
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

test('a task the SECOND sweep fails is stopped by the dispatch of that pass, and is not left for a tick that never reports it (r7 4)', async () => {
  const asked: (readonly string[])[] = [];
  let passed = false;
  const tasks = [named('F1'), named('F2', { deadline: NOW }), named('F3')];
  // eslint-disable-next-line prefer-const
  let wired: ReturnType<typeof rig>;
  const dispatcher = {
    run: async (_planned: { plan: unknown }, failed: readonly string[]) => {
      asked.push(failed);
      // the first pass stops F2's ferret, and while it did the clock passed F3's deadline
      if (asked.length === 1 && !passed)
        wired.tasks.set('F3', {
          ...(tasks[2] as never as { work: object }),
          work: { ...(tasks[2] as never as { work: object }).work, deadline: NOW },
        } as never);
      passed = true;
      return report({ freed: asked.length === 1, stopped: failed.map(task => ({ task, ferret: `h-${task}` })) });
    },
  };
  wired = rig(tasks, {}, {}, dispatcher);
  const out = await wired.planner.tick();
  expect(asked).toEqual([['F2'], ['F3']]);
  expect(out.dispatch?.stopped).toEqual([
    { task: 'F2', ferret: 'h-F2' },
    { task: 'F3', ferret: 'h-F3' },
  ]);
  expect([...out.failed].sort()).toEqual(['F2', 'F3']);
  // nothing new is failed next tick, so nothing is asked of a task already stopped
  asked.length = 0;
  await wired.planner.tick();
  expect(asked.flat()).toEqual([]);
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

// ── E6h (r8 4, r8 5) ─────────────────────────────────────────────────────────────────────────────────────────────
test('a failed task a live ferret still holds is stopped AGAIN by the next tick (a stop that failed once is never dropped)', async () => {
  const { wired, asked, r } = job(
    [report(), report()],
    [named('F1', { kind: 'find-out', stage: 'failed' }, { assignee: 'h-overdue' }), named('F2')],
  );
  r.set.live.add('h-overdue');
  const first = await wired.tick();
  await wired.tick();
  // no deadline sweep fails it now (it failed earlier), yet BOTH ticks hand it to the dispatcher to stop
  expect(first.stopping).toEqual(['F1']);
  expect(asked.map(each => each.failed)).toEqual([['F1'], ['F1']]);
});

test('a failed task no live ferret holds is not asked again', async () => {
  const { wired, asked } = job([report()], [named('F1', { kind: 'find-out', stage: 'failed' }, { assignee: 'gone' })]);
  const out = await wired.tick();
  expect(out.stopping).toEqual([]);
  expect(asked[0]?.failed).toEqual([]);
});

test('a start the dispatcher was refused is read as unstartable by the SECOND plan of the same tick: the next startable task is considered', async () => {
  const seen: (readonly string[])[] = [];
  const tasks = [named('F12', { kind: 'find-out', priority: 'urgent' }), named('F14', { kind: 'find-out' })];
  let pass = 0;
  const dispatcher = {
    run: async (planned: { plan: unknown }) => {
      pass += 1;
      seen.push((planned.plan as { assign: { card: string }[] } | null)?.assign.map(each => each.card) ?? []);
      return pass === 1
        ? report({ freed: true, refused: [{ task: 'F12', why: 'no ferret was started: boom' }] })
        : report();
    },
  };
  const r = rig(
    tasks,
    { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1 } } },
    { dispatching: true },
    dispatcher,
  );
  const out = await r.planner.tick();
  expect(seen).toEqual([['F12'], ['F14']]);
  expect(out.plan?.stalled).toEqual([{ card: 'F12', code: 'start', why: expect.stringContaining('boom') }]);
});
