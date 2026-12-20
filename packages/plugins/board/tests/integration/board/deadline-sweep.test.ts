/**
 * Work wiring E5 on the real store: capacity is the LIVE FERRET ROSTER. A ferret holds one slot until it stops, whatever became
 * of its tasks (closed, failed, archived), and one ferret on many tasks is one slot. Mapped roster -> tasks, never tasks ->
 * assignees; a roster that cannot be read whole plans nothing. Spend: unknown is never zero.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  type BoardConfig,
  BoardConfigSchema,
  type Task,
  type TaskId,
  type WorkBlock,
} from '../../../contract/index.ts';
import { workPlanner, type WorkPlannerNeeds } from '../../../daemon/work-wiring.ts';
import { lanes, MACHINE, NOW, OTHER_PROJECT, PROJECT } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const LATER = '2026-10-30T10:01:00.000Z';
const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const named = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task => ({
  ...workTask({ triage: triage(), discovery: { outcome: null, assumptions: [] }, ...work }, over),
  id,
});

const world = async (
  tasks: readonly Task[],
  config: unknown,
  live: Set<string>,
  over: Partial<WorkPlannerNeeds> = {},
) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  for (const task of tasks) await seed(task);
  const archive = async (id: string) => {
    const done = await rig.db.mutate({
      request: { caller: 'self', requestId: `archive:${id}`, digest: `archive:${id}`, result: 'null' },
      statements: [{ sql: 'UPDATE tasks SET archived_at = ? WHERE id = ?', params: ['2026-10-01T00:00:00.000Z', id] }],
    });
    should(done.ok).be.true();
  };
  const warnings: string[] = [];
  const needs: WorkPlannerNeeds = {
    kernel: {
      log: { warn: (message: string) => warnings.push(message) },
      clock: { now: () => LATER, nowMs: () => Date.parse(LATER) },
      events: { publish: () => undefined },
    } as never,
    store: rig.store,
    service: {
      // only the projects ASKED for: a lane set nobody asked for is not there to read
      laneSetsFor: async (projects: readonly string[]) =>
        new Map(
          [
            [PROJECT, lanes(PROJECT)],
            [OTHER_PROJECT, lanes(OTHER_PROJECT)],
          ].filter(([project]) => projects.includes(project as string)) as never,
        ),
    } as never,
    obligations: { openAll: async () => new Map() },
    ferrets: { list: async () => [...live].map(id => ({ id })) as never },
    machineId: () => MACHINE,
    config: (): BoardConfig => BoardConfigSchema.parse({ work: config }),
    usage: () => undefined,
    projects: () => undefined,
    roundRoles: () => [],
    zone: 'UTC',
    ...over,
  };
  return { rig, seed, archive, warnings, needs, planner: workPlanner(needs) };
};

describe('round 10 deadline probes', () => {
  it('fails unfinished active stages', async () => {
    const { planner, rig } = await world(
      [
        named('F1', { stage: 'triage', deadline: NOW }),
        named('F2', { stage: 'discovery', deadline: NOW }),
        named('F3', { stage: 'spec', deadline: NOW }),
        named('F4', { stage: 'plans', deadline: NOW }),
        named('F5', { stage: 'work', deadline: NOW }),
      ],
      {},
      new Set(),
    );
    const report = await planner.tick();
    const stages = (await rig.store.many(['F1', 'F2', 'F3', 'F4', 'F5'] as TaskId[])).map(task => [
      task.id,
      task.work?.stage,
    ]);
    should(report.failed).deepEqual(['F1', 'F2', 'F3', 'F4', 'F5']);
    should(stages).deepEqual([1, 2, 3, 4, 5].map(n => [`F${n}`, 'failed']));
  });

  it('fails schema-valid work and stalled tasks without triage', async () => {
    const { planner, rig } = await world(
      [
        named('F1', { stage: 'work', deadline: NOW, triage: undefined }),
        named('F2', { stage: 'stalled', resumeTo: 'spec', deadline: NOW, triage: undefined }),
      ],
      {},
      new Set(),
    );
    const report = await planner.tick();
    const stages = (await rig.store.many(['F1', 'F2'] as TaskId[])).map(task => [task.id, task.work?.stage]);
    should(report.failed).deepEqual(['F1', 'F2']);
    should(stages).deepEqual([
      ['F1', 'failed'],
      ['F2', 'failed'],
    ]);
  });

  it('still fails F2 if F1 finishes between reading candidates and taking the dedicated write', async () => {
    const { rig, seed, needs } = await world(
      [named('F1', { stage: 'work', deadline: NOW }), named('F2', { stage: 'work', deadline: NOW })],
      {},
      new Set(),
    );
    let finished = false;
    const planner = workPlanner({
      ...needs,
      store: Object.create(rig.store, {
        read: {
          value: async (...args: Parameters<typeof rig.store.read>) => {
            const snapshot = await rig.store.read(...args);
            if (!finished) {
              finished = true;
              await seed(named('F1', { stage: 'done', deadline: NOW }));
            }
            return snapshot;
          },
        },
      }),
    });
    const report = await planner.tick();
    should(report.failed).deepEqual(['F2']);
    should((await rig.store.many(['F1', 'F2'] as TaskId[])).map(task => task.work?.stage)).deepEqual([
      'done',
      'failed',
    ]);
  });

  it('writes overdue rows while a reversible-planning read remains pending', async () => {
    const { rig, needs } = await world(
      [named('F1', { stage: 'stalled', resumeTo: 'work', deadline: NOW })],
      {},
      new Set(),
    );
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<never[]>();
    const planner = workPlanner({
      ...needs,
      ferrets: {
        list: async () => {
          entered.resolve();
          return await release.promise;
        },
      },
    });
    const ticking = planner.tick();
    try {
      await entered.promise;
      const before = (await rig.store.many(['F1'] as TaskId[]))[0]?.work?.stage;
      should(before).equal('failed');
    } finally {
      release.resolve([]);
      await ticking;
    }
  });
});

it('keeps finished milestones and tasks that left the schedule unchanged', async () => {
  const stages = ['built', 'proven', 'done', 'failed', 'superseded', 'dropped', 'parked'] as const;
  const { planner, rig } = await world(
    stages.map((stage, index) => named(`F${index + 1}`, { stage, deadline: NOW })),
    {},
    new Set(),
  );
  should((await planner.tick()).failed).deepEqual([]);
  should(
    (await rig.store.many(stages.map((_, index) => `F${index + 1}`) as TaskId[])).map(task => task.work?.stage),
  ).deepEqual([...stages]);
});

it('reports a failed row write and still commits the next deadline on SQLite', async () => {
  const { rig, needs, warnings } = await world(
    [named('F1', { deadline: NOW }), named('F2', { deadline: NOW })],
    {},
    new Set(),
  );
  const store = Object.create(rig.store, {
    write: {
      value: async (...args: Parameters<typeof rig.store.write>) => {
        if (args[0] === 'F1') throw new Error('one row refused');
        return await rig.store.write(...args);
      },
    },
  });
  const report = await workPlanner({ ...needs, store }).tick();
  should(report.failed).deepEqual(['F2']);
  should(report.refused).containDeep([{ task: 'F1', why: 'it could not be written: one row refused' }]);
  should(warnings.join(' ')).containEql('one row refused');
  should((await rig.store.many(['F1', 'F2'] as TaskId[])).map(task => task.work?.stage)).deepEqual(['work', 'failed']);
});
