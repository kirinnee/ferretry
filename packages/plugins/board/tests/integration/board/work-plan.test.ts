/**
 * Work wiring E5 on the real store: the planning tick reads the open board from `board.sqlite`, and what it writes (a task
 * failed for a late deadline, a task stalled for want of a slot, and the way back) is stored with the stage and the lane
 * derived on the same write. A second tick writes nothing.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  type BoardConfig,
  BoardConfigSchema,
  type RoundRolesSource,
  type TaskId,
  type Task,
  type WorkBlock,
} from '../../../contract/index.ts';
import { workPlanner, type WorkPlannerNeeds } from '../../../daemon/work-wiring.ts';
import { lanes, MACHINE, NOW, PROJECT } from '../../support/board.ts';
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

interface Rows {
  readonly stage: string | null;
  readonly lane: string;
}
const row = async (rig: BoardDbRig, id: string): Promise<Rows | undefined> => {
  const rows = await rig.db.read<Rows>('SELECT stage, lane FROM tasks WHERE id = ?', [id]);
  if (!rows.ok) throw new Error(JSON.stringify(rows.error));
  return rows.value[0];
};

const world = async (tasks: readonly Task[], config: unknown = {}, over: Partial<WorkPlannerNeeds> = {}) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const task of tasks) await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  const warnings: string[] = [];
  const published: unknown[] = [];
  const needs: WorkPlannerNeeds = {
    kernel: {
      log: { warn: (message: string) => warnings.push(message) },
      clock: { now: () => LATER, nowMs: () => Date.parse(LATER) },
      events: { publish: (_event: unknown, payload: unknown) => published.push(payload) },
    } as never,
    store: rig.store,
    service: { laneSetsFor: async () => new Map([[PROJECT, lanes(PROJECT)]]) } as never,
    obligations: { openAll: async () => new Map() },
    ferrets: { list: async () => [] },
    machineId: () => MACHINE,
    config: (): BoardConfig => BoardConfigSchema.parse({ work: config }),
    usage: () => undefined,
    projects: () => undefined,
    roundRoles: () => [],
    zone: 'UTC',
    ...over,
  };
  return { rig, planner: workPlanner(needs), warnings, published, needs };
};

describe('the planning tick on board.sqlite', () => {
  it('should fail a late task and stall the ones that do not fit, and store each with its stage and lane', async () => {
    // Arrange
    const { rig, planner, published } = await world(
      [named('F1'), named('F2', { deadline: NOW }), named('F3'), named('F4')],
      { capacity: { defaultProject: { maxRunning: 1 } } },
    );

    // Act
    const report = await planner.tick();

    // Assert
    should(report.plan?.assign).deepEqual([{ card: 'F1', to: 'helper' }]);
    should(report.failed).deepEqual(['F2']);
    should(report.stalled).deepEqual(['F3', 'F4']);
    should(await row(rig, 'F2')).deepEqual({ stage: 'failed', lane: 'done' });
    should(await row(rig, 'F3')).deepEqual({ stage: 'stalled', lane: 'ready' });
    should(await row(rig, 'F1')).deepEqual({ stage: 'work', lane: 'ready' });
    should(published).have.length(3);
    should((await rig.store.get('F2' as TaskId))?.history.at(-1)).containDeep({
      type: 'note',
      actor: { kind: 'daemon' },
    });
  });

  it('should write nothing on a second tick, and release a stalled task when room appears', async () => {
    // Arrange
    const state = { work: { capacity: { defaultProject: { maxRunning: 1 } } } };
    const { rig, planner, needs } = await world([named('F1'), named('F2')], state.work);
    await planner.tick();
    const version = await rig.store.version();

    // Act
    const again = await planner.tick();
    const roomy = workPlanner({ ...needs, config: () => BoardConfigSchema.parse({ work: {} }) });
    const freed = await roomy.tick();

    // Assert
    should(again).containDeep({ failed: [], stalled: [], resumed: [] });
    should(freed.resumed).deepEqual(['F2']);
    should(await row(rig, 'F2')).deepEqual({ stage: 'work', lane: 'ready' });
    should(await rig.store.version()).be.above(version);
  });

  it('should count the ferrets of a task’s rounds against the cap, from what the round runner says', async () => {
    // Arrange
    const asked: ReadonlySet<string>[] = [];
    const roles: RoundRolesSource = {
      liveRoles: async roster => {
        asked.push(roster);
        return ['r1', 'r2', 'r3'].map(ferret => ({ task: 'F1', ferret, project: PROJECT }));
      },
    };
    const { planner } = await world(
      [named('F1', {}, { assignee: 'gone' }), named('F2')],
      { capacity: { defaultProject: { maxRunning: 3 } } },
      {
        ferrets: { list: async () => ['r1', 'r2', 'r3'].map(id => ({ id })) as never },
        roundRoles: () => [roles],
      },
    );

    // Act
    const report = await planner.preview();

    // Assert
    should(report.plan?.stalled.map(entry => entry.card)).deepEqual(['F2']);
    should([...(asked[0] ?? [])]).deepEqual(['r1', 'r2', 'r3']);
  });

  it('should plan nothing while a round-roles source cannot answer', async () => {
    // Arrange
    const broken: RoundRolesSource = {
      liveRoles: async () => {
        throw new Error('loops is busy');
      },
    };
    const { planner, warnings } = await world([named('F1'), named('F2')], {}, { roundRoles: () => [broken] });

    // Act
    const report = await planner.preview();

    // Assert
    should(report.plan).be.null();
    should(report.problem).containEql('loops is busy');
    should(warnings).deepEqual(['the planner could not read the round roles: loops is busy']);
  });

  it('should hang a decision on the ask the board holds for it', async () => {
    // Arrange
    const decision = { kind: 'decision', on: null, freedBy: 'owner-decision', since: NOW, note: 'which one?' } as const;
    const { planner } = await world(
      [named('F1', {}, { worldBlocks: [decision] }), named('F2')],
      {},
      {
        obligations: {
          openAll: async () =>
            new Map([
              ['F1' as TaskId, [{ entry: 'gate:F1:x:y', ask: 'A4', ferret: 'lead', cardId: 'F1' as TaskId }]],
              ['F2' as TaskId, []],
            ]),
        },
      },
    );

    // Act
    const report = await planner.preview();

    // Assert: the blocked task is not started, the other is
    should(report.plan?.assign).deepEqual([{ card: 'F2', to: 'helper' }]);
  });

  it('should say it when Usage is off while a limit is set, and plan without the figure', async () => {
    // Arrange
    const { planner, warnings } = await world([named('F1')], { capacity: { machine: { usdPerDay: 5 } } });

    // Act
    const report = await planner.preview();

    // Assert
    should(report.spendUnread).equal(true);
    should(warnings[0]).equal(
      "the planner could not read today's spend: Usage is off, so what was spent today is unknown",
    );
  });

  it('should ask Usage for the scopes with a limit and stall over it', async () => {
    // Arrange
    const asked: unknown[] = [];
    const { planner } = await world(
      [named('F1')],
      { capacity: { machine: { usdPerDay: 5 }, projects: { [PROJECT]: { usdPerDay: 5 } } } },
      {
        usage: () => ({
          spentToday: async (request: unknown) => {
            asked.push(request);
            return { micros: 5_000_000, unpriced: 0 };
          },
        }),
        projects: () => ({ find: async () => ({ path: '/work/p' }) }) as never,
      },
    );

    // Act
    const report = await planner.preview();

    // Assert: ONE typed question per scope, the folder and the zone, and never a query string
    should(asked).deepEqual([{ folders: ['/work/p'], tz: 'UTC' }, { tz: 'UTC' }]);
    should(report.plan?.stalled[0]?.code).equal('spend');
  });

  it('should keep a failed task’s slot while its ferret still runs, and free it when the ferret stops', async () => {
    // Arrange: F1 failed (closed, so the open scan drops it) but ferret "a" is live; the project may run one
    const live = new Set(['a']);
    const { planner } = await world(
      [named('F1', { stage: 'failed' }, { assignee: 'a' }), named('F2')],
      { capacity: { defaultProject: { maxRunning: 1 } } },
      { ferrets: { list: async () => [...live].map(id => ({ id })) as never } },
    );

    // Act
    const held = await planner.tick();
    const again = await planner.tick();
    live.delete('a');
    const freed = await planner.tick();

    // Assert
    should(held.stalled).deepEqual(['F2']);
    should(again.stalled).deepEqual([]);
    should(again.plan?.assign).deepEqual([]);
    should(freed.resumed).deepEqual(['F2']);
  });

  it('should not fail a task whose deadline was postponed after the plan was read', async () => {
    // Arrange: the plan sees F1 late; a person postpones it before the planner's write is taken
    const { rig, needs } = await world([named('F1', { deadline: NOW })]);
    const store = Object.create(rig.store, {
      write: {
        value: async (id: TaskId, decide: Parameters<typeof rig.store.write>[1]) => {
          await rig.store.write(id, async current => ({
            task: { ...current!, work: { ...current!.work!, deadline: '2026-12-01T00:00:00.000Z' } } as Task,
            result: null,
          }));
          return await rig.store.write(id, decide);
        },
      },
    }) as typeof rig.store;

    // Act
    const report = await workPlanner({ ...needs, store }).tick();

    // Assert
    should(report.plan?.failed).deepEqual([]);
    should(report.failed).deepEqual([]);
    should(await row(rig, 'F1')).deepEqual({ stage: 'work', lane: 'ready' });
  });

  it('should keep a spend stall through a Usage outage', async () => {
    // Arrange: a $1 machine limit, $1 spent, a task that costs $0.50: it stalls; then Usage goes down
    const state = { down: false };
    const { rig, planner } = await world(
      [named('F1')],
      { capacity: { machine: { usdPerDay: 1 } } },
      {
        usage: () => ({
          spentToday: async () => {
            if (state.down) throw new Error('usage is down');
            return { micros: 1_000_000, unpriced: 0 };
          },
        }),
      },
    );
    await planner.tick();
    state.down = true;

    // Act
    const down = await planner.tick();

    // Assert
    should(down).containDeep({ spendUnread: true, kept: ['F1'], resumed: [] });
    should(await row(rig, 'F1')).deepEqual({ stage: 'stalled', lane: 'ready' });
  });
});
