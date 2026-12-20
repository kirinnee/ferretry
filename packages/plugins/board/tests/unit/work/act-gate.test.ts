import { expect, test } from 'bun:test';
import { ActGate, sameDispatchTask, type WorkSnapshot } from '../../../daemon/lib/work/act-gate.ts';
import { BoardIndex } from '../../../daemon/lib/board/index.ts';
import { named } from '../../support/dispatch-rig.ts';

const task = () => named('F2', {}, { files: ['a.ts'] });
const snapshot = (): WorkSnapshot => ({
  live: new Set(),
  roles: [],
  tasks: [task()],
  eligible: [task()],
  index: new BoardIndex([task()], task().machineId),
  revision: 1,
});

test('the act gate refuses an incomplete, moved or unreadable snapshot and records why', async () => {
  for (const read of [
    async () => ({ ...snapshot(), eligible: undefined }),
    async () => ({ ...snapshot(), revision: 2 }),
    async () => ({ ...snapshot(), tasks: [] }),
    async () => {
      throw new Error('W2 unavailable');
    },
    async () => {
      throw 'board unavailable';
    },
  ]) {
    const refused: string[] = [];
    let acts = 0;
    const gate = new ActGate({ enabled: () => true, snapshot: read }, 1, (_id, why) => refused.push(why));
    expect(await gate.act(task(), async () => ++acts)).toBeUndefined();
    expect(acts).toBe(0);
    expect(refused).toHaveLength(1);
  }
});

test('the gate reads the switch after its awaited snapshot, and chains its own guarded commits', async () => {
  let on = true;
  const read = snapshot();
  const gate = new ActGate(
    {
      enabled: () => on,
      snapshot: async () => {
        on = false;
        return read;
      },
    },
    undefined,
    () => undefined,
  );
  expect(gate.guard.revision).toBeUndefined();
  expect(await gate.act(task(), async () => true)).toBeUndefined();
  const active = new ActGate({ enabled: () => true, snapshot: async () => read }, 1, () => undefined);
  expect(await active.act(task(), async () => true)).toBe(true);
  active.guard.committed?.(2);
  expect(active.guard.revision).toBe(2);
});

test('a continuation is checked against current project, unit, live roster and role occupancy', async () => {
  const target = task();
  const before = named('F1', { stage: 'built' }, { files: ['a.ts'], assignee: 'helper-1' });
  const read = {
    ...snapshot(),
    tasks: [before, target],
    eligible: [before, target],
    live: new Set(['helper-1']),
    roles: [],
  };
  const gate = new ActGate({ enabled: () => true, snapshot: async () => read }, 1, () => undefined);
  expect(await gate.act(target, async () => true, 'helper-1')).toBe(true);
  read.roles = [{ task: 'F9', ferret: 'helper-1', project: target.projectId }] as never;
  expect(await gate.act(target, async () => true, 'helper-1')).toBeUndefined();
  const absent = new ActGate({ enabled: () => true, snapshot: async () => snapshot() }, undefined, () => undefined);
  expect(await absent.act(target, async () => true, 'helper-1')).toBeUndefined();
});

test('dispatch compares scheduling facts independent of point-read spec text and folded history', () => {
  expect(sameDispatchTask(undefined, task())).toBe(false);
  const bare = { ...task(), work: undefined };
  expect(sameDispatchTask(bare, bare)).toBe(true);
  expect(sameDispatchTask({ ...task(), summary: 'new prose' }, task())).toBe(true);
  expect(sameDispatchTask({ ...task(), assignee: 'someone' }, task())).toBe(false);
});

test('a new start is refused when a holder revives or another live worker takes its unit', async () => {
  const target = { ...task(), assignee: 'old-helper' };
  const read = { ...snapshot(), tasks: [target], eligible: [target], live: new Set(['old-helper']) };
  const gate = new ActGate({ enabled: () => true, snapshot: async () => read }, 1, () => undefined);
  expect(await gate.act(target, async () => true, undefined, true)).toBeUndefined();
  const other = named('F3', {}, { files: ['a.ts'], assignee: 'other-helper' });
  const occupied = {
    ...snapshot(),
    tasks: [task(), other],
    eligible: [task(), other],
    live: new Set(['other-helper']),
  };
  const unitGate = new ActGate({ enabled: () => true, snapshot: async () => occupied }, 1, () => undefined);
  expect(await unitGate.act(task(), async () => true, undefined, true)).toBeUndefined();
});

test('a plan without its revision holds new starts; a task no longer failed is never stopped', async () => {
  const { dispatchRig, planOf } = await import('../../support/dispatch-rig.ts');
  const r = dispatchRig([task()]);
  const out = await r.dispatcher.run(
    { plan: planOf({ assign: [{ card: 'F2', to: 'helper' }] }), kept: [], closed: [] },
    [],
  );
  expect(out.held).toContain('no guarded revision');
  expect(r.starts).toEqual([]);
  r.live.add('helper-1');
  r.tasks.set('F2', { ...task(), assignee: 'helper-1' });
  await r.dispatcher.run({ plan: null, kept: [], closed: [] }, ['F2']);
  expect(r.stops).toEqual([]);
});

test('a deadline passing during asynchronous preparation holds the effect at the same gate', async () => {
  const target = named('F2', { deadline: '2026-10-30T10:00:00.000Z' });
  const read = { ...snapshot(), tasks: [target], eligible: [target] };
  const refused: string[] = [];
  const gate = new ActGate(
    { enabled: () => true, now: () => '2026-10-30T10:01:00.000Z', snapshot: async () => read },
    1,
    (_id, why) => refused.push(why),
  );
  expect(await gate.act(target, async () => true)).toBeUndefined();
  expect(refused[0]).toContain('deadline passed');
});
