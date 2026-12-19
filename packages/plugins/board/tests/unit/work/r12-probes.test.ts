import { expect, test } from 'bun:test';
import { planLines } from '../../../cli/lib/plan-command.ts';
import { BoardConfigSchema } from '../../../contract/index.ts';
import { workPlanner } from '../../../daemon/work-wiring.ts';
import { lanes, MACHINE, OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { boardDbRig } from '../../support/board-db-rig.ts';
import { named, rig } from '../../support/work-plan-rig.ts';

const DUE = '2026-10-30T10:00:30.000Z';
const caps = (maxRunning: number) => ({ capacity: { defaultProject: { maxRunning } } });
const localParent = { id: 'F1' } as never;

test('a make parent with three live round ferrets occupies three slots', async () => {
  const r = rig([named('F1'), named('F2', { stage: 'spec' }, { parent: localParent }), named('F3')], caps(3));
  r.set.roles.set('F1', 3);
  const report = await r.planner.preview();
  expect(report.plan?.assign).toEqual([]);
});

test('a distinct live assignee holds a slot in addition to the round ferrets', async () => {
  const r = rig([named('F1', {}, { assignee: 'lead' }), named('F2')], caps(3));
  r.set.live.add('lead');
  // The Loops runner creates child sessions, distinct from the assignee.
  r.set.roles.set('F1', 2);
  const report = await r.planner.preview();
  expect(report.plan?.assign).toEqual([]);
});

test('a closed task with a live role holds its slot without freezing plans', async () => {
  const db = await boardDbRig();
  try {
    const closed = named('F1', { stage: 'failed' }, { laneId: 'closed' });
    const sameProject = named('F2');
    const otherProject = named('F3', {}, { projectId: OTHER_PROJECT });
    for (const task of [closed, sameProject, otherProject]) {
      await db.store.write(task.id, async () => ({ task, result: null }));
    }
    expect((await db.store.read('open')).cards.map(each => each.id)).toEqual(['F2', 'F3']);
    expect((await db.store.get(closed.id))?.work?.stage).toBe('failed');
    const planner = workPlanner({
      kernel: { clock: { now: () => '2026-10-30T10:01:00.000Z' }, log: { warn: () => {} } } as never,
      store: db.store,
      service: {
        laneSetsFor: async () =>
          new Map([
            [PROJECT, lanes(PROJECT)],
            [OTHER_PROJECT, lanes(OTHER_PROJECT)],
          ]),
      } as never,
      obligations: { openAll: async () => new Map() },
      ferrets: { list: async () => [{ id: 'role1' }] as never },
      machineId: () => MACHINE,
      config: () => BoardConfigSchema.parse({ work: caps(1) }),
      usage: () => undefined,
      projects: () => undefined,
      roundRoles: () => [{ liveRoles: async () => [{ task: 'F1', project: PROJECT, ferret: 'role1' }] }],
      zone: 'UTC',
    });
    const report = await planner.preview();
    expect({ problem: report.problem, assign: report.plan?.assign }).toEqual({
      problem: undefined,
      assign: [{ card: 'F3', to: 'helper' }],
    });
    expect(report.stalled).toEqual(['F2']);
  } finally {
    await db.dispose();
  }
});

test('preview accounts for an emergency ancestor that the deadline sweep will fail', async () => {
  const r = rig(
    [
      named('F1', { stage: 'spec', deadline: DUE, emergency: true }),
      named('F2', {}, { parent: localParent }),
      named('F3', {}, { assignee: 'a' }),
    ],
    caps(1),
  );
  r.set.live.add('a');
  const preview = await r.planner.preview();
  expect(preview.failed).toEqual(['F1']);
  expect(r.writes).toEqual([]);
  const tick = await r.planner.tick();
  expect(tick.failed).toEqual(['F1']);
  expect(tick.stalled).toEqual(['F2']);
  expect({ preempt: preview.plan?.preempt, assign: preview.plan?.assign, stalled: preview.stalled }).toEqual({
    preempt: tick.plan?.preempt,
    assign: tick.plan?.assign,
    stalled: tick.stalled,
  });
});

test('the CLI shows independent deadline failures when capacity is unavailable', async () => {
  const r = rig(
    [named('F1', { stage: 'spec', deadline: DUE })],
    {},
    {
      roles: async () => {
        throw new Error('loops is busy');
      },
    },
  );
  const report = await r.planner.preview();
  expect(report.plan).toBeNull();
  expect(report.failed).toEqual(['F1']);
  expect(planLines(report as never)).toContain('would fail &F1: deadline passed');
});

test('a round already working a stalled task resumes it during a Usage outage', async () => {
  const r = rig(
    [named('F1', { stage: 'stalled', resumeTo: 'work' })],
    { capacity: { machine: { usdPerDay: 1 } } },
    {
      spent: async () => {
        throw new Error('Usage is off');
      },
    },
  );
  r.set.roles.set('F1', 1);
  const report = await r.planner.tick();
  expect({ kept: report.kept, resumed: report.resumed }).toEqual({ kept: [], resumed: ['F1'] });
});

test('a kept emergency has no preemption in the exposed plan', async () => {
  const r = rig(
    [named('F1', { stage: 'stalled', resumeTo: 'work', emergency: true }), named('F2', {}, { assignee: 'a' })],
    { capacity: { machine: { maxRunning: 1, usdPerDay: 1 } } },
    {
      spent: async () => {
        throw new Error('Usage is off');
      },
    },
  );
  r.set.live.add('a');
  const report = await r.planner.preview();
  expect(report.kept).toEqual(['F1']);
  expect(report.plan?.assign).toEqual([]);
  expect(report.plan?.preempt).toEqual([]);
});
