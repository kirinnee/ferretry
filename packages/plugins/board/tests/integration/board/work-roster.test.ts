/**
 * Work wiring E5 on the real store: capacity is the LIVE FERRET ROSTER. A ferret holds one slot until it stops, whatever became
 * of its tasks (closed, failed, archived), and one ferret on many tasks is one slot. Mapped roster -> tasks, never tasks ->
 * assignees; a roster that cannot be read whole plans nothing. Spend: unknown is never zero.
 */
import { afterEach, describe, it } from 'bun:test';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import {
  type BoardConfig,
  type BoardProjectId,
  BoardConfigSchema,
  type Task,
  type TaskId,
  type WorkBlock,
} from '../../../contract/index.ts';
import { type BoardFile, BoardFiles, LaneSetFiles } from '../../../daemon/adapters/lanes/index.ts';
import manifest from '../../../manifest.ts';
import { SqliteTaskStore } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { storedCategory } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { workHeldSql } from '../../../daemon/adapters/store/work-held.ts';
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

const caps = (cap: number, more: Record<string, unknown> = {}) => ({
  capacity: { defaultProject: { maxRunning: cap }, machine: { maxRunning: cap }, ...more },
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

describe('one live ferret holds one slot', () => {
  it('should leave a slot for F3 when ferret a is assigned a done task and a working one (caps 2/2)', async () => {
    const { planner } = await world(
      [named('F1', { stage: 'done' }, { assignee: 'a' }), named('F2', {}, { assignee: 'a' }), named('F3')],
      caps(2),
      new Set(['a']),
    );

    const report = await planner.tick();

    should(report.plan?.assign).deepEqual([{ card: 'F3', to: 'helper' }]);
    should(report.stalled).deepEqual([]);
  });

  it('should count two live ferrets on two parents of one topic as two leads: F5 stalls under caps 2/2', async () => {
    const topic = { ferret: 'lead', id: 'A7' } as never;
    const { planner } = await world(
      [
        named('F1', { stage: 'spec', topic }, { assignee: 'a' }),
        named('F2', { stage: 'spec', topic }, { assignee: 'b' }),
        named('F3', {}, { parent: { id: 'F1' } as never }),
        named('F4', {}, { parent: { id: 'F2' } as never }),
        named('F5'),
      ],
      caps(2),
      new Set(['a', 'b']),
    );

    const report = await planner.tick();

    should(report.plan?.assign.map(each => each.card)).deepEqual(['F3', 'F4']);
    should(report.stalled).deepEqual(['F5']);
  });
});

describe('a ferret keeps its slot until it stops, whatever became of its task', () => {
  it('should keep the slot of a failed task whose row was ARCHIVED: F2 stalls, then runs once the ferret stops', async () => {
    const live = new Set(['a']);
    const { planner, archive } = await world(
      [named('F1', { stage: 'failed' }, { assignee: 'a' }), named('F2')],
      caps(1),
      live,
    );
    await archive('F1');

    const held = await planner.tick();
    live.delete('a');
    const freed = await planner.tick();

    should(held.plan?.assign).deepEqual([]);
    should(held.stalled).deepEqual(['F2']);
    should(freed.resumed).deepEqual(['F2']);
  });

  it('should find the ferret whose task is closed among 1,000 closed tasks it OWNS: F99999 is not assigned', async () => {
    const live = new Set(['a']);
    const owned = Array.from({ length: 1_020 }, (_, n) => named(`F${n + 1}`, { stage: 'done' }, { owner: 'a' }));
    const { planner } = await world(
      [...owned, named('F99000', { stage: 'failed' }, { assignee: 'a' }), named('F99999')],
      caps(1),
      live,
    );

    const report = await planner.tick();

    should(report.problem).equal(undefined);
    should(report.plan?.assign).deepEqual([]);
    should(report.stalled).deepEqual(['F99999']);
  });

  it('should plan nothing when a live ferret holds a task that cannot be read: the roster is not whole', async () => {
    const { planner, rig, warnings } = await world(
      [named('F1', { stage: 'failed' }, { assignee: 'a' }), named('F2')],
      caps(1),
      new Set(['a']),
    );
    const damaged = await rig.db.mutate({
      request: { caller: 'self', requestId: 'damage', digest: 'damage', result: 'null' },
      statements: [{ sql: "UPDATE tasks SET body = 'not json' WHERE id = 'F1'", params: [] }],
    });
    should(damaged.ok).be.true();

    const report = await planner.tick();

    should(report.plan).equal(null);
    should(report.problem).containEql('roster unknown');
    should(report.stalled).deepEqual([]);
    should(warnings.join(' ')).containEql('could not read the roster');
  });
});

describe('the roster read by assignee', () => {
  it('should answer one Work task per assigned ferret, skip legacy and unassigned tasks, and ignore what a ferret only owns', async () => {
    const { rig } = await world(
      [
        named('F1', { stage: 'done' }, { assignee: 'a' }),
        named('F2', {}, { assignee: 'a' }),
        named('F3', {}, { owner: 'b' }),
        named('F4', {}, { assignee: 'c' }),
        { ...named('F5'), work: undefined, assignee: 'd' } as Task,
      ],
      {},
      new Set(),
    );

    const held = await rig.store.workHeldBy(['a', 'b', 'c', 'd', 'a']);

    should(held.map(task => task.id)).deepEqual(['F1', 'F4']);
    should(await rig.store.workHeldBy([])).deepEqual([]);
  });

  it('should answer a roster of more than one chunk of ferrets, one task each', async () => {
    const tasks = Array.from({ length: 60 }, (_, n) => named(`F${n + 1}`, {}, { assignee: `f${n % 30}` }));
    const { rig } = await world(tasks, {}, new Set());

    const held = await rig.store.workHeldBy(Array.from({ length: 30 }, (_, n) => `f${n}`));

    should(held).have.length(30);
    should(new Set(held.map(task => task.assignee)).size).equal(30);
  });

  it('should probe the index for each ferret: no scan, archived rows included', async () => {
    const { rig } = await world([], {}, new Set());

    const rows = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${workHeldSql(2)}`, ['a', 'b']);

    if (!rows.ok) throw new Error(JSON.stringify(rows.error));
    const text = rows.value.map(row => row.detail).join('\n');
    should({ text, scan: /\bSCAN tasks\b/u.test(text) }).containDeep({ scan: false });
    should(text).containEql('tasks_work_assignee');
  });
});

describe('spend that cannot be read is unknown, never zero', () => {
  const limited = { capacity: { projects: { [PROJECT]: { usdPerDay: 1 } } } };
  const spent = { spentToday: async () => ({ micros: 1_000_000, unpriced: 0 }) };

  it('should keep a project spend stall when the Projects lookup is unavailable, as it does with the lookup working', async () => {
    const working = await world([named('F1')], limited, new Set(), {
      usage: () => spent,
      projects: () => ({ find: async () => ({ path: '/work/p' }) }) as never,
    });
    const first = await working.planner.tick();
    should(first.stalled).deepEqual(['F1']);

    // the same board, Usage and config; only the optional Projects port is absent
    const absent = workPlanner({ ...working.needs, projects: () => undefined });
    const second = await absent.tick();

    should(second.spendUnread).equal(true);
    should(second.kept).deepEqual(['F1']);
    should(second.resumed).deepEqual([]);
    // the stall stays in the store: the plan, made without the figure, never wrote its way back to work
    should((await working.rig.store.get('F1' as TaskId))?.work?.stage).equal('stalled');
  });

  it('should keep the stall when a project has no registered folder, and when Usage says unknown', async () => {
    const { planner, needs } = await world([named('F1')], limited, new Set(), {
      usage: () => spent,
      projects: () => ({ find: async () => ({ path: '/work/p' }) }) as never,
    });
    await planner.tick();

    const noFolder = await workPlanner({ ...needs, projects: () => ({ find: async () => undefined }) as never }).tick();
    const unknown = await workPlanner({
      ...needs,
      usage: () => ({ spentToday: async () => ({ unknown: 'more than 64 folders were named' }) }),
      projects: () => ({ find: async () => ({ path: '/work/p' }) }) as never,
    }).tick();

    should(noFolder).containDeep({ spendUnread: true, kept: ['F1'], resumed: [] });
    should(unknown).containDeep({ spendUnread: true, kept: ['F1'], resumed: [] });
  });

  it('should mark a task a live ferret works as running through an outage, and keep the ones that wait', async () => {
    const live = new Set(['a']);
    const { planner, rig } = await world(
      [named('F1', {}, { assignee: 'a' }), named('F2')],
      { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 1, usdPerDay: 5 } } },
      live,
    );
    // F1 was stalled while it waited, then a person started ferret a on it
    await rig.store.write('F1' as TaskId, async current => ({
      task: { ...current!, work: { ...current!.work!, stage: 'stalled', resumeTo: 'work' } } as Task,
      result: null,
    }));

    const report = await planner.tick();

    should(report).containDeep({ spendUnread: true, resumed: ['F1'], kept: [] });
    should(report.stalled).deepEqual(['F2']);
  });
});

describe('a fail reads only its own task, whatever else is committed', () => {
  it('should fail a late task whose open block was committed after the plan was read: a deadline overrides every wait', async () => {
    const { rig, needs } = await world([named('F1', { deadline: NOW })], {}, new Set());
    const block = { kind: 'someone-else', on: null, freedBy: 'outside-reply', since: NOW, note: 'vendor' } as never;
    // committed right before the write starts (a row a write is deciding on cannot be written from inside its own section)
    const store = Object.create(rig.store, {
      write: {
        value: async (
          id: TaskId,
          ...rest: Parameters<typeof rig.store.write> extends [unknown, ...infer R] ? R : never
        ) => {
          await rig.store.write(id, async current => ({
            task: { ...current!, worldBlocks: [block] } as Task,
            result: null,
          }));
          return await rig.store.write(id, ...rest);
        },
      },
    }) as typeof rig.store;

    const report = await workPlanner({ ...needs, store }).tick();

    should(report.failed).deepEqual(['F1']);
    should((await rig.store.get('F1' as TaskId))?.work?.stage).equal('failed');
  });
});

describe('a ferret holds one slot in EACH project it has Work in', () => {
  const inQ = (task: Task): Task => ({ ...task, projectId: OTHER_PROJECT as never });
  const perProject = { capacity: { defaultProject: { maxRunning: 1 }, machine: { maxRunning: 2 } } };

  it('should answer one Work task per ferret per project, archived and failed ones included', async () => {
    const { rig, archive } = await world(
      [
        named('F1', {}, { assignee: 'a' }),
        inQ(named('F2', { stage: 'failed' }, { assignee: 'a' })),
        inQ(named('F4', { stage: 'done' }, { assignee: 'a' })),
      ],
      {},
      new Set(),
    );
    await archive('F2');

    const held = await rig.store.workHeldBy(['a']);

    should(held.map(task => task.id)).deepEqual(['F1', 'F2']);
  });

  it('should refuse a ferret that holds Work in more projects than one bounded read answers, never cut it short', async () => {
    const many = Array.from({ length: 65 }, (_, n) => ({
      ...named(`F${n + 1}`, {}, { assignee: 'a' }),
      projectId: `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222` as never,
    }));
    const { rig } = await world(many, {}, new Set());

    await rig.store.workHeldBy(['b']).then(none => should(none).deepEqual([]));
    const refused = await rig.store.workHeldBy(['a']).catch((error: unknown) => error);

    should((refused as { detail?: string }).detail).containEql('more than 64 projects');
  });

  it('should keep a ferret live in P with an ARCHIVED failed task in Q: Q is full, F3 stalls and nothing is resumed', async () => {
    const { planner, archive } = await world(
      [named('F1', {}, { assignee: 'a' }), inQ(named('F2', { stage: 'failed' }, { assignee: 'a' })), inQ(named('F3'))],
      perProject,
      new Set(['a']),
    );
    await archive('F2');

    const preview = await planner.preview();
    const tick = await planner.tick();

    should(preview.plan?.assign).deepEqual([]);
    should(tick.plan?.stalled.map(each => each.card)).deepEqual(['F3']);
    should(tick.stalled).deepEqual(['F3']);
    should(tick.resumed).deepEqual([]);
  });

  it('should keep both projects full when both holdings are archived, and count the ferret once on the machine', async () => {
    const { planner, archive } = await world(
      [
        named('F1', { stage: 'failed' }, { assignee: 'a' }),
        inQ(named('F2', { stage: 'failed' }, { assignee: 'a' })),
        inQ(named('F3')),
        named('F4'),
      ],
      perProject,
      new Set(['a']),
    );
    await archive('F1');
    await archive('F2');

    const preview = await planner.preview();

    should(preview.plan?.assign).deepEqual([]);
    should(preview.plan?.stalled.map(each => each.card)).deepEqual(['F3', 'F4']);
  });

  it('should free both projects once the ferret stops', async () => {
    const live = new Set(['a']);
    const { planner, archive } = await world(
      [
        named('F1', { stage: 'failed' }, { assignee: 'a' }),
        inQ(named('F2', { stage: 'failed' }, { assignee: 'a' })),
        inQ(named('F3')),
      ],
      perProject,
      live,
    );
    await archive('F1');
    await archive('F2');
    live.delete('a');

    should((await planner.preview()).plan?.assign.map(each => each.card)).deepEqual(['F3']);
  });
});

describe('ONE roster snapshot feeds every capacity read of a tick', () => {
  const held = () => [named('F1', { stage: 'failed' }, { assignee: 'a' }), named('F2')];

  it('should read the roster once per tick and plan on it, however the live set changes between reads', async () => {
    const answers = [new Set(['a']), new Set<string>()];
    let reads = 0;
    const { planner, archive, needs } = await world(held(), caps(1), new Set(), {
      ferrets: {
        list: async () =>
          (answers[Math.min(reads++, 1)] as Set<string>)
            .values()
            .toArray()
            .map(id => ({ id })) as never,
      },
    });
    await archive('F1');

    const first = await planner.preview();

    should(reads).equal(1);
    // a was live in that snapshot: its slot is held and F2 waits (the old two-read plan assigned F2 here)
    should(first.plan?.assign).deepEqual([]);
    should(first.plan?.stalled.map(each => each.card)).deepEqual(['F2']);

    const second = await workPlanner(needs).preview();
    should(reads).equal(2);
    should(second.plan?.assign.map(each => each.card)).deepEqual(['F2']);
  });

  it('should plan nothing, and say the roster is unknown, when the roster read fails', async () => {
    const { planner, rig } = await world(held(), caps(1), new Set(), {
      ferrets: {
        list: async () => {
          throw new Error('ferrets is down');
        },
      },
    });

    const tick = await planner.tick();

    should(tick.plan).equal(null);
    should(tick.problem).containEql('roster unknown');
    should(tick).containDeep({ stalled: [], resumed: [], failed: [] });
    should((await rig.store.get('F2' as TaskId))?.work?.stage).equal('work');
  });
});

const reopen = async (rig: BoardDbRig, id: string): Promise<void> => {
  await rig.store.write(id as TaskId, async current => ({
    task: { ...current!, work: { ...current!.work!, stage: 'work' } } as Task,
    result: null,
  }));
};

/** A store whose `write` lets `race` commit after the decision was made from its snapshot and before the write commits. */
const racing = (store: BoardDbRig['store'], race: () => Promise<void>): BoardDbRig['store'] =>
  Object.create(store, {
    write: {
      value: async (id: TaskId, decide: Parameters<typeof store.write>[1], ...rest: unknown[]) =>
        await (store.write as (...all: unknown[]) => Promise<unknown>)(
          id,
          async (current: Task | undefined, reserved: readonly TaskId[]) => {
            const decision = await decide(current, reserved);
            await race();
            return decision;
          },
          ...rest,
        ),
    },
  }) as BoardDbRig['store'];

describe('a deadline overrides every wait, on the real store', () => {
  const dependency = [{ task: { id: 'F1' }, until: 'done-after' }] as never;

  it('should fail an overdue task whose dependency was REOPENED after the plan was read (GPT #1 probe)', async () => {
    const { rig, needs } = await world(
      [named('F1', { stage: 'done' }), named('F2', { deadline: NOW }, { dependsOn: dependency })],
      {},
      new Set(),
    );
    // F1 reopens AFTER the write read its row and BEFORE the write commits
    const store = racing(rig.store, async () => await reopen(rig, 'F1'));

    const report = await workPlanner({ ...needs, store }).tick();

    should(report.failed).deepEqual(['F2']);
    should(report.refused).deepEqual([]);
    should((await rig.store.get('F2' as TaskId))?.work?.stage).equal('failed');
  });

  it('should fail an overdue task that waits on an OPEN dependency, with a row-only note', async () => {
    const { planner, rig } = await world(
      [named('F1'), named('F2', { deadline: NOW }, { dependsOn: dependency })],
      {},
      new Set(),
    );

    should((await planner.tick()).failed).deepEqual(['F2']);
    const note = (await rig.store.get('F2' as TaskId))?.history.at(-1) as { text: string };
    should(note.text).equal(`Deadline ${NOW} passed; failed as of ${LATER}.`);
  });

  it('should carry no board counter in a fail: its own row version is all it commits against', async () => {
    const { planner, rig } = await world([named('F1', { deadline: NOW })], {}, new Set());

    should((await planner.tick()).failed).deepEqual(['F1']);

    should(rig.calls.find(sql => sql.includes('sqlite_sequence'))).equal(undefined);
    should(rig.calls.find(sql => sql.includes('SET version = version'))).equal(undefined);
  });
});

describe('a stall or a resume commits only while the board is at the counter its decision read', () => {
  it('should refuse a write whose board moved after it was read, and store nothing of it', async () => {
    const { rig } = await world([named('F1', { stage: 'done' }), named('F2')], {}, new Set());
    const before = (await rig.store.get('F2' as TaskId))?.history.length;
    const at = await rig.store.version();

    const refused = await racing(rig.store, async () => await reopen(rig, 'F1'))
      .write(
        'F2' as TaskId,
        async current => ({ task: { ...current!, title: 'changed' } as Task, result: null }),
        undefined,
        undefined,
        {
          revision: at,
        },
      )
      .catch((error: unknown) => error);

    should((refused as { code?: string }).code).equal('version-conflict');
    should((await rig.store.get('F2' as TaskId))?.title).not.equal('changed');
    should((await rig.store.get('F2' as TaskId))?.history.length).equal(before);
  });

  it('should commit while the board has not moved, and name the counter it left so the next write can stand on it', async () => {
    const { rig } = await world([named('F1'), named('F2')], {}, new Set());
    const left: number[] = [];
    const guarded = async (id: string, title: string) =>
      await rig.store.write(
        id as TaskId,
        async current => ({ task: { ...current!, title } as Task, result: null }),
        undefined,
        undefined,
        {
          revision: left.at(-1) ?? (await rig.store.version()),
          committed: revision => left.push(revision),
        },
      );

    await guarded('F1', 'first');
    await guarded('F2', 'second');

    should(left).have.length(2);
    should(left[1]).equal(await rig.store.version());
    should(left[0]).be.below(left[1]!);
    should((await rig.store.get('F2' as TaskId))?.title).equal('second');
    should(rig.calls.find(sql => sql.includes('sqlite_sequence'))).containEql("WHERE name = 'changes'");
  });

  it('should leave F2 stalled when F1 is assigned to the live ferret between the decision and the commit (GPT #5 probe)', async () => {
    const { rig, needs } = await world(
      [named('F1', { stage: 'parked' }), named('F2', { stage: 'stalled', resumeTo: 'work' })],
      caps(1),
      new Set(['a']),
    );
    const store = racing(rig.store, async () => {
      await rig.store.write('F1' as TaskId, async current => ({
        task: { ...current!, assignee: 'a' } as Task,
        result: null,
      }));
    });

    const report = await workPlanner({ ...needs, store }).tick();

    should(report.resumed).deepEqual([]);
    should((await rig.store.get('F2' as TaskId))?.work?.stage).equal('stalled');
    // a fresh preview agrees: F1 holds the one slot, F2 waits for it
    should((await workPlanner(needs).preview()).plan?.stalled.map(each => each.card)).deepEqual(['F2']);
  });

  it('should correct a roster change no commit shows on the NEXT tick: F1 resumed over the cap is stalled again', async () => {
    const live = new Set<string>();
    const { rig, needs } = await world(
      [
        named('F1', { stage: 'stalled', resumeTo: 'work' }, { createdAt: '2026-10-01T00:00:00.000Z' as never }),
        named('F2', {}, { assignee: 'b' }),
      ],
      caps(1),
      live,
    );
    // ferret b starts after the roster was read: no board commit, so the counter still matches and the resume lands
    const store = racing(rig.store, async () => {
      live.add('b');
    });

    const first = await workPlanner({ ...needs, store }).tick();
    should(first.resumed).deepEqual(['F1']);
    const second = await workPlanner(needs).tick();

    should(second.stalled).deepEqual(['F1']);
    should((await rig.store.get('F1' as TaskId))?.work?.stage).equal('stalled');
    should((await workPlanner(needs).tick()).stalled).deepEqual([]);
  });

  it('should carry the counter predicate in a stall, and chain the next stall on the counter the first left', async () => {
    const { planner, rig } = await world([named('F1'), named('F2'), named('F3')], caps(1), new Set());

    const report = await planner.tick();

    should(report.stalled).deepEqual(['F2', 'F3']);
    should(rig.calls.filter(sql => sql.includes('sqlite_sequence'))).have.length(2);
  });
});

describe("a dependency is read in ITS project's lanes, whatever that project is", () => {
  const dependency = [{ task: { id: 'F1' }, until: 'done-after' }] as never;
  const inQ = (task: Task): Task => ({ ...task, projectId: OTHER_PROJECT as never });

  it('should assign F2 in P when it waits done-after on a closed LEGACY task in Q (no Work there)', async () => {
    const legacy = { ...inQ(named('F1')), work: undefined, laneId: 'closed' } as Task;
    const { planner } = await world([legacy, named('F2', {}, { dependsOn: dependency })], caps(2), new Set());

    const preview = await planner.preview();
    const tick = await planner.tick();

    should(preview.plan?.assign).deepEqual([{ card: 'F2', to: 'helper' }]);
    should(tick.plan?.assign).deepEqual([{ card: 'F2', to: 'helper' }]);
  });

  it("should still fail a late F2 whose legacy dependency in Q is done, deciding again in Q's lanes inside the write", async () => {
    const legacy = { ...inQ(named('F1')), work: undefined, laneId: 'closed' } as Task;
    const { planner, rig } = await world(
      [legacy, named('F2', { deadline: NOW }, { dependsOn: dependency })],
      {},
      new Set(),
    );

    const report = await planner.tick();

    should(report.failed).deepEqual(['F2']);
    should((await rig.store.get('F2' as TaskId))?.work?.stage).equal('failed');
  });
});

describe("the roster picks a ferret's task and reads it in ONE statement", () => {
  const inQ = (task: Task): Task => ({ ...task, projectId: OTHER_PROJECT as never });

  it('should keep ferret a on the roster when its representative is reassigned right after it was picked', async () => {
    const { planner, rig, archive } = await world(
      [
        named('F1', { stage: 'failed' }, { assignee: 'a' }),
        named('F2', { stage: 'failed' }, { assignee: 'a' }),
        named('F3'),
      ],
      caps(1),
      new Set(['a']),
    );
    await archive('F1');
    await archive('F2');
    let raced = false;
    rig.hooks.afterRead = async sql => {
      if (raced || !sql.includes('min(id)')) return;
      raced = true;
      await rig.store.write('F1' as TaskId, async current => ({
        task: { ...current!, assignee: 'b' } as Task,
        result: null,
      }));
    };

    const tick = await planner.tick();

    should(raced).be.true();
    should(tick.problem).equal(undefined);
    // a still holds its slot (F2 is assigned to it throughout): nothing is assigned past the cap
    should(tick.plan?.assign).deepEqual([]);
    should(tick.stalled).deepEqual(['F3']);
  });

  it('should read the pick and its row from one statement, and answer a task per ferret per project with its version', async () => {
    const { rig } = await world(
      [named('F1', {}, { assignee: 'a' }), inQ(named('F2', {}, { assignee: 'a' }))],
      {},
      new Set(),
    );
    const start = rig.calls.length;

    const held = await rig.store.workHeldBy(['a']);

    should(held.map(task => task.id)).deepEqual(['F1', 'F2']);
    const statements = rig.calls.slice(start).filter(sql => sql.includes('FROM tasks WHERE id IN'));
    should(statements).have.length(1);
    should(statements[0]).containEql('min(id)');
  });

  it('should answer a roster too large for one read by halving the ferrets, never the projects', async () => {
    const tasks = Array.from({ length: 4 }, (_, n) => named(`F${n + 1}`, {}, { assignee: `f${n}` }));
    const { rig } = await world(tasks, {}, new Set());
    const read = rig.db.read.bind(rig.db);
    let refused = 0;
    (rig.db as { read: typeof rig.db.read }).read = (async (
      sql: string,
      params: readonly unknown[],
      options: never,
    ) => {
      if (sql.includes('min(id)') && params.length > 1 && refused++ < 1)
        return { ok: false, error: { kind: 'too-large', bytes: 2, cap: 1 } };
      return await read(sql, params, options);
    }) as never;

    const held = await rig.store.workHeldBy(['f0', 'f1', 'f2', 'f3']);

    should(held).have.length(4);
    should(refused).equal(3);
  });

  it('should refuse, not cut short, a single ferret whose rows are too large for one read', async () => {
    const { rig } = await world([named('F1', {}, { assignee: 'a' })], {}, new Set());
    (rig.db as { read: typeof rig.db.read }).read = (async () => ({
      ok: false,
      error: { kind: 'too-large', bytes: 2, cap: 1 },
    })) as never;

    const refused = await rig.store.workHeldBy(['a']).catch((error: unknown) => error);

    should((refused as { detail?: string }).detail).containEql('too large to read');
  });
});

describe('the lane sets a plan used never decide a fail', () => {
  const dependency = [{ task: { id: 'F1' }, until: 'done-after' }] as never;
  const FILE = manifest.data.state.find(file => file.name === 'boards') as StateFileDef<string, BoardFile>;
  const inQ = (task: Task): Task => ({ ...task, projectId: OTHER_PROJECT as never });

  /** Real lane-set files for P and Q: the planner reads them through the same files an owner's edit writes. */
  const lanesWorld = async () => {
    const folder = new MemoryStateFolder();
    const files = new BoardFiles(folder.port([FILE]), FILE);
    const store = new LaneSetFiles(files);
    for (const project of [PROJECT, OTHER_PROJECT])
      await store.transact(project as BoardProjectId, () => ({ next: lanes(project as BoardProjectId), result: null }));
    const edit = async (project: string) =>
      await store.transact(project as BoardProjectId, current => ({
        // the owner keeps F1's lane id, makes it Verify and adds a new closed lane: nothing moves, the version rises
        next: {
          ...current!,
          version: current!.version + 1,
          lanes: [
            ...current!.lanes.map(lane => (lane.id === 'closed' ? { ...lane, category: 'verify' as const } : lane)),
            { id: 'finished', name: 'Finished', category: 'closed' as const, ownerGate: true },
          ],
          doneLane: 'finished',
        },
        result: null,
      }));
    const laneSetsFor = async (projects: readonly string[]) =>
      new Map(
        (
          await Promise.all(
            projects.map(async project => [project, await store.read(project as BoardProjectId)] as const),
          )
        ).filter(([, set]) => set !== null) as never,
      );
    return { files, folder, edit, over: { service: { laneSetsFor } as never } };
  };

  const legacyDone = (): Task => ({ ...inQ(named('F1')), work: undefined, laneId: 'closed' }) as Task;

  it("should fail an overdue task whose dependency's lane set was edited after the plan read it, and a lane file damaged then (GPT #3 probe)", async () => {
    const { edit, folder, over } = await lanesWorld();
    const { rig, needs } = await world(
      [legacyDone(), named('F2', { deadline: NOW }, { dependsOn: dependency }), named('F3', { deadline: NOW })],
      {},
      new Set(),
      over,
    );
    // the owner edits Q's lanes, and P's file is damaged, after the plan and before the commits
    let raced = false;
    const store = racing(rig.store, async () => {
      if (raced) return;
      raced = true;
      await edit(OTHER_PROJECT);
      folder.plant(FILE, '{ not json', PROJECT);
    });

    const report = await workPlanner({ ...needs, store }).tick();

    should(report.failed).deepEqual(['F2', 'F3']);
    should(report.refused).deepEqual([]);
    should((await rig.store.get('F2' as TaskId))?.work?.stage).equal('failed');
  });

  it('should plan on beside a project whose lane file is DAMAGED: P fails its overdue task, Q is left alone, fails its own and is named once', async () => {
    const { folder, over } = await lanesWorld();
    folder.plant(FILE, '{ not json', OTHER_PROJECT);
    const { planner, rig, warnings } = await world(
      [named('F1', { deadline: NOW }), inQ(named('F9', { deadline: NOW })), inQ(named('F7'))],
      {},
      new Set(),
      over,
    );

    const report = await planner.tick();

    should(report.failed).deepEqual(['F1', 'F9']);
    should(report.problem).equal(undefined);
    should((await rig.store.get('F1' as TaskId))?.work?.stage).equal('failed');
    should((await rig.store.get('F9' as TaskId))?.work?.stage).equal('failed');
    should((await rig.store.get('F7' as TaskId))?.work?.stage).equal('work');
    should(report.closed.map(each => each.project)).deepEqual([OTHER_PROJECT]);
    should(report.plan?.assign).deepEqual([]);
    should(warnings.filter(line => line.includes(OTHER_PROJECT))).have.length(1);
  });

  it('should fail a running F2 and a merely waiting F3 whose LEGACY dependency sits in a damaged project', async () => {
    const { folder, over } = await lanesWorld();
    folder.plant(FILE, '{ not json', OTHER_PROJECT);
    const running = named('F2', { deadline: NOW }, { assignee: 'a', dependsOn: dependency });
    const waiting = named('F3', { deadline: NOW }, { dependsOn: dependency });
    const { planner, rig } = await world([legacyDone(), running, waiting], {}, new Set(['a']), over);

    const report = await planner.tick();

    should(report.failed).deepEqual(['F2', 'F3']);
    should(report.refused).deepEqual([]);
    should((await rig.store.get('F3' as TaskId))?.work?.stage).equal('failed');
  });

  it('should keep the slot of a damaged project: an emergency in P is stalled, not given the slot Q holds (Opus probe A on real files)', async () => {
    const { folder, over } = await lanesWorld();
    folder.plant(FILE, '{ not json', OTHER_PROJECT);
    const { planner, rig } = await world(
      [named('F1', { emergency: true }), inQ(named('F9', {}, { assignee: 'a' }))],
      { capacity: { machine: { maxRunning: 1 } } },
      new Set(['a']),
      over,
    );

    const report = await planner.tick();

    should(report.plan?.assign).deepEqual([]);
    should(report.plan?.preempt).deepEqual([]);
    should(report.stalled).deepEqual(['F1']);
    should((await rig.store.get('F1' as TaskId))?.work?.stage).equal('stalled');
  });
});

describe('a stopped ferret changes no fail', () => {
  const dependency = [{ task: { id: 'F1' }, until: 'done-after' }] as never;

  it('should fail an overdue F2 whose live ferret a is removed after the decision and before the commit (GPT #1 / Opus probe B)', async () => {
    const live = new Set(['a']);
    const { rig, needs } = await world(
      [named('F1'), named('F2', { deadline: NOW }, { assignee: 'a', dependsOn: dependency })],
      {},
      live,
    );
    const store = racing(rig.store, async () => {
      live.delete('a');
    });

    const report = await workPlanner({ ...needs, store }).tick();

    should(report.failed).deepEqual(['F2']);
    should((await rig.store.get('F2' as TaskId))?.work?.stage).equal('failed');
  });
});

describe('every limit the config accepts is one the scheduler holds', () => {
  const FIGURE = 1_000_000_000;

  it('should refuse a usdPerDay of 10000000000 at the config, with a sentence', () => {
    const parsed = BoardConfigSchema.safeParse({ work: { capacity: { machine: { usdPerDay: 10_000_000_000 } } } });

    should(parsed.success).be.false();
    should(JSON.stringify(parsed.error?.issues)).containEql('a money figure may be at most 1,000,000,000 USD');
  });

  it('should still process deadlines with the largest accepted machine, project and minimum-cost figures', async () => {
    const { planner, rig } = await world(
      [named('F1', { deadline: NOW })],
      {
        capacity: { machine: { usdPerDay: FIGURE }, projects: { [PROJECT]: { usdPerDay: FIGURE } } },
        minCostUsd: FIGURE,
      },
      new Set(),
    );

    const report = await planner.tick();

    should(report.problem).equal(undefined);
    should(report.failed).deepEqual(['F1']);
    should((await rig.store.get('F1' as TaskId))?.work?.stage).equal('failed');
  });
});

describe('a dependency list of any supported size fits the write', () => {
  it('should fail an overdue task with six done dependencies of 61,440-character CJK briefs', async () => {
    const brief = '界'.repeat(61_440);
    const done = Array.from({ length: 6 }, (_, n) => named(`F${n + 1}`, { stage: 'done' }, { brief }));
    const { planner, rig } = await world(
      [
        ...done,
        named(
          'F7',
          { deadline: NOW },
          { dependsOn: done.map(task => ({ task: { id: task.id }, until: 'done-after' })) as never },
        ),
      ],
      {},
      new Set(),
    );

    const report = await planner.tick();

    should(report.failed).deepEqual(['F7']);
    should(report.refused).deepEqual([]);
    should((await rig.store.get('F7' as TaskId))?.work?.stage).equal('failed');
    // no write read a dependency's body again: the commit carries versions only
    should(
      rig.calls.filter(sql => sql.includes('WHERE id IN') && sql.includes('body') && sql.includes('spec_markdown')),
    ).deepEqual([]);
  });
});

describe('a roster of more than one batch is one snapshot', () => {
  const ferrets = Array.from({ length: 26 }, (_, n) => `f${String(n).padStart(2, '0')}`);

  it('should keep the slot of a task reassigned between two batches: 26 live ferrets, caps 1/1', async () => {
    const { planner, rig, archive } = await world(
      [named('F1', { stage: 'failed' }, { assignee: 'f25' }), named('F2')],
      caps(1),
      new Set(ferrets),
    );
    await archive('F1');
    let raced = false;
    rig.hooks.afterRead = async sql => {
      if (raced || !sql.includes('min(id)')) return;
      raced = true;
      // the reviewer's probe: right after the first 25 ferrets were read, F1 moves to f00 (live throughout)
      await rig.store.write('F1' as TaskId, async current => ({
        task: { ...current!, assignee: 'f00' } as Task,
        result: null,
      }));
    };

    const tick = await planner.tick();

    should(raced).be.true();
    should(tick.problem).equal(undefined);
    should(tick.plan?.assign).deepEqual([]);
    should(tick.stalled).deepEqual(['F2']);
  });

  it('should refuse a roster that keeps changing while it is read, and plan nothing', async () => {
    const { planner, rig, archive } = await world(
      [named('F1', { stage: 'failed' }, { assignee: 'f25' }), named('F2')],
      caps(1),
      new Set(ferrets),
    );
    await archive('F1');
    let turn = 0;
    rig.hooks.afterRead = async sql => {
      if (!sql.includes('min(id)')) return;
      turn += 1;
      await rig.store.write('F1' as TaskId, async current => ({
        task: { ...current!, assignee: turn % 2 === 0 ? 'f25' : 'f00' } as Task,
        result: null,
      }));
    };

    const tick = await planner.tick();

    should(tick.plan).equal(null);
    should(tick.problem).containEql('roster unknown');
    should(tick).containDeep({ stalled: [], resumed: [], failed: [] });
  });

  it('should refuse the roster itself when the board keeps changing, and answer it when it does not', async () => {
    const { rig } = await world([named('F1', {}, { assignee: 'f25' })], {}, new Set());
    let turn = 0;
    rig.hooks.afterRead = async sql => {
      if (!sql.includes('min(id)')) return;
      turn += 1;
      await rig.store.write('F1' as TaskId, async current => ({
        task: { ...current!, title: `t${turn}` } as Task,
        result: null,
      }));
    };

    const refused = await rig.store.workHeldBy(ferrets).catch((error: unknown) => error);

    should((refused as { detail?: string }).detail).equal('the roster kept changing while it was read');
    rig.hooks.afterRead = undefined;
    should((await rig.store.workHeldBy(ferrets)).map(task => task.id)).deepEqual(['F1']);
  });
});

describe('a deadline fail on the ASSEMBLED store and the real files (GPT r9 #1-#4)', () => {
  const FILE = manifest.data.state.find(file => file.name === 'boards') as StateFileDef<string, BoardFile>;
  const down = (what: string) => async (): Promise<never> => {
    throw new Error(`${what} down`);
  };

  /**
   * The store as the daemon assembles it: the SAME category function the wiring installs (`storedCategory`), reading the project's
   * lane set from real lane-set files that a test can damage, over the rig's real sqlite file.
   */
  const assembled = async (
    tasks: readonly Task[],
    config: unknown,
    live: Set<string>,
    over: Partial<WorkPlannerNeeds> = {},
  ) => {
    const folder = new MemoryStateFolder();
    const laneFiles = new LaneSetFiles(new BoardFiles(folder.port([FILE]), FILE));
    for (const project of [PROJECT, OTHER_PROJECT])
      await laneFiles.transact(project as BoardProjectId, () => ({
        next: lanes(project as BoardProjectId),
        result: null,
      }));
    const base = await world(tasks, config, live);
    const store = new SqliteTaskStore({
      db: base.rig.db,
      serial: new KeyedSerial(),
      diagnostics: { warn: () => undefined },
      machineId: () => MACHINE,
      now: () => LATER,
      categoryOf: async task => await storedCategory(task, async project => await laneFiles.read(project)),
    });
    const laneSetsFor = async (projects: readonly string[]) =>
      new Map(
        (
          await Promise.all(
            projects.map(async project => [project, await laneFiles.read(project as BoardProjectId)] as const),
          )
        ).filter(([, set]) => set !== null) as never,
      );
    const needs: WorkPlannerNeeds = { ...base.needs, store, service: { laneSetsFor } as never, ...over };
    const damage = (project: string) => folder.plant(FILE, '{ not json', project);
    return { ...base, store, needs, damage, planner: workPlanner(needs) };
  };
  const stageIn = async (store: SqliteTaskStore, id: string) => (await store.get(id as TaskId))?.work?.stage;

  it('should fail an overdue F1 whose OWN project lane file was already damaged', async () => {
    const { planner, store, damage } = await assembled([named('F1', { deadline: NOW })], {}, new Set());
    damage(PROJECT);

    const report = await planner.tick();

    should(report.failed).deepEqual(['F1']);
    should(report.refused).deepEqual([]);
    should(await stageIn(store, 'F1')).equal('failed');
  });

  it('should fail an overdue F1 whose own lane file is damaged BETWEEN the plan and the commit', async () => {
    const { needs, store, damage } = await assembled([named('F1', { deadline: NOW })], {}, new Set());
    const racingStore = racing(store as never, async () => damage(PROJECT));

    const report = await workPlanner({ ...needs, store: racingStore as never }).tick();

    should(report.failed).deepEqual(['F1']);
    should(report.refused).deepEqual([]);
    should(await stageIn(store, 'F1')).equal('failed');
  });

  it('should still read a lane set for a task with no work block: a damaged file refuses ITS write', async () => {
    const { store, damage } = await assembled([], {}, new Set());
    damage(PROJECT);
    const legacy = { ...named('F5'), work: undefined } as Task;

    const refused = await store
      .write('F5' as TaskId, async () => ({ task: legacy, result: null }))
      .catch((e: unknown) => e);

    should(refused).be.an.Error();
  });

  it('should fail F1 when ONLY the roster read (ferrets.list) throws', async () => {
    const { planner, store } = await assembled([named('F1', { deadline: NOW }), named('F2')], caps(1), new Set(['a']), {
      ferrets: { list: down('ferrets') } as never,
    });

    const report = await planner.tick();

    should(report.plan).equal(null);
    should(report.failed).deepEqual(['F1']);
    should(await stageIn(store, 'F1')).equal('failed');
    should(await stageIn(store, 'F2')).equal('work');
  });

  it('should fail F1 when ONLY the asks read throws', async () => {
    const { planner, store } = await assembled([named('F1', { deadline: NOW })], {}, new Set(), {
      obligations: { openAll: down('asks') },
    });

    const report = await planner.tick();

    should(report.plan).equal(null);
    should(report.failed).deepEqual(['F1']);
    should(await stageIn(store, 'F1')).equal('failed');
  });

  it('should fail F1 when the holding scan (workHeldBy) fails', async () => {
    const { needs, store } = await assembled(
      [named('F1', { deadline: NOW }), named('F2', {}, { assignee: 'a' })],
      {},
      new Set(['a']),
    );
    const scanless = Object.create(store, { workHeldBy: { value: down('holding scan') } }) as typeof store;

    const report = await workPlanner({ ...needs, store: scanless }).tick();

    should(report.plan).equal(null);
    should(report.problem).containEql('roster unknown');
    should(report.failed).deepEqual(['F1']);
    should(await stageIn(store, 'F1')).equal('failed');
  });

  it('should fail a stalled F1 past its deadline whatever it returns to, and leave the resume of a stall within its deadline alone', async () => {
    const { planner, store } = await assembled(
      [
        named('F1', { stage: 'stalled', resumeTo: 'spec', deadline: NOW }),
        named('F2', { stage: 'stalled', resumeTo: 'plans', deadline: NOW }),
        named('F3', { stage: 'stalled', resumeTo: 'work', deadline: NOW }),
        named('F4', { stage: 'stalled', resumeTo: 'spec' }),
      ],
      {},
      new Set(),
    );

    const report = await planner.tick();

    should(report.failed).deepEqual(['F1', 'F2', 'F3']);
    should(await stageIn(store, 'F4')).equal('stalled');
    should(report.resumed).deepEqual([]);
    should(((await store.get('F1' as TaskId)) as Task).work?.resumeTo).equal(undefined);
  });

  it('should fail F1 with 64 open world blocks of 48 characters: the bounded note is stored', async () => {
    const worldBlocks = Array.from({ length: 64 }, (_, i) => ({
      kind: `${'a'.repeat(46)}${String(i + 10)}`,
      on: null,
      freedBy: 'by-hand',
      since: NOW,
      note: 'x',
    }));
    const { planner, store } = await assembled(
      [named('F1', { deadline: NOW }, { worldBlocks } as unknown as Partial<Task>)],
      {},
      new Set(),
    );

    const report = await planner.tick();

    should(report.failed).deepEqual(['F1']);
    should(report.refused).deepEqual([]);
    const note = ((await store.get('F1' as TaskId)) as Task).history.at(-1) as { text: string };
    should(note.text.length).be.belowOrEqual(2048);
    should(note.text).equal(`Deadline ${NOW} passed; failed as of ${LATER}.`);
  });
});

describe('a closed project holds its slots and lends none (GPT r9 #5, on the real store and files)', () => {
  const FILE = manifest.data.state.find(file => file.name === 'boards') as StateFileDef<string, BoardFile>;
  const inQ = (task: Task): Task => ({ ...task, projectId: OTHER_PROJECT as never });
  const lanesFor = async (damagedQ: boolean) => {
    const folder = new MemoryStateFolder();
    const store = new LaneSetFiles(new BoardFiles(folder.port([FILE]), FILE));
    for (const project of [PROJECT, OTHER_PROJECT])
      await store.transact(project as BoardProjectId, () => ({ next: lanes(project as BoardProjectId), result: null }));
    if (damagedQ) folder.plant(FILE, '{ not json', OTHER_PROJECT);
    return {
      service: {
        laneSetsFor: async (projects: readonly string[]) =>
          new Map(
            (
              await Promise.all(
                projects.map(async project => [project, await store.read(project as BoardProjectId)] as const),
              )
            ).filter(([, set]) => set !== null) as never,
          ),
      } as never,
    };
  };
  // Q's live lead a holds parent F9; P's F1 is an emergency child of F9 that already waits (stalled, back to work); the machine holds ONE
  const cross = () => [
    named('F1', { emergency: true, stage: 'stalled', resumeTo: 'work' }, { parent: { id: 'F9' } as never }),
    inQ(named('F9', {}, { assignee: 'a' })),
  ];
  const capOne = { capacity: { machine: { maxRunning: 1 } } };

  it('should keep the emergency child of a CLOSED project lead stalled under cap 1: no assign, no resume, no pause', async () => {
    const { planner, rig } = await world(cross(), capOne, new Set(['a']), await lanesFor(true));

    const report = await planner.tick();

    should(report.plan?.assign).deepEqual([]);
    should(report.plan?.preempt).deepEqual([]);
    should(report.resumed).deepEqual([]);
    should((await rig.store.get('F1' as TaskId))?.work?.stage).equal('stalled');
  });

  it('should still lend the lead slot when Q is open: the emergency child starts and is resumed', async () => {
    const { planner, rig } = await world(cross(), capOne, new Set(['a']), await lanesFor(false));

    const report = await planner.tick();

    should(report.plan?.assign).deepEqual([{ card: 'F1', to: 'helper' }]);
    should(report.resumed).deepEqual(['F1']);
    should((await rig.store.get('F1' as TaskId))?.work?.stage).equal('work');
  });
});
