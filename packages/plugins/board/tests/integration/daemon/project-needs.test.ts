/**
 * What waits on the owner in one project is COUNTED by the daemon from the board's own indexes and Asks' list of the owner's
 * asks, never by walking pages (review rounds 2 to 4 of PJ-4). The tasks are in a real store on a real worker and are read by
 * the shipped `WaitingTasks`; Asks, the ask-to-task links and the ferrets' projects are fakes that count how often they are read.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { BoardProjectId, Task, TaskId } from '../../../contract/index.ts';
import {
  BoardService,
  OwnerAsksByProject,
  type OwnerAsk,
  type OwnerAsksSource,
  ProjectNeedsIncomplete,
  ProjectNeedsReader,
  type ProjectNeedsPorts,
  askKey,
} from '../../../daemon/lib/board/index.ts';
import { WaitingTasks } from '../../../daemon/adapters/store/waiting-tasks.ts';
import { SqliteTaskStore } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { boardTask, FakeLanes, lanes, MACHINE, OTHER_PROJECT, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

/** An ask on the owner's turn, as Asks' `in: me` gives it: raised by `from`, about `about` (a ferret), or neither. */
interface OwnerRow {
  readonly id: string;
  readonly from?: string;
  readonly about?: string;
}

const project = (id: string) => id as BoardProjectId;

const open = async (options: {
  readonly tasks?: readonly Task[];
  /** Per ask (by id): the task ids that carry it. */
  readonly links?: Readonly<Record<string, readonly string[]>>;
  /** `false`: the read of the asks' links was incomplete. */
  readonly linksComplete?: boolean;
  readonly owner?: readonly OwnerRow[];
  /** Per ferret: the project it works in; a ferret not named is in none. */
  readonly works?: Readonly<Record<string, string>>;
  readonly asksFail?: boolean;
  readonly revision?: () => string;
}) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  // The rig files every card as `active`: seed through a store that files each one under its real lane category.
  const seeding = new SqliteTaskStore({
    db: rig.db,
    serial: new KeyedSerial(),
    diagnostics: { warn: () => undefined },
    machineId: () => MACHINE,
    now: () => new Date().toISOString(),
    categoryOf: async task => lanes(task.projectId).lanes.find(lane => lane.id === task.laneId)?.category,
  });
  for (const made of options.tasks ?? []) await seeding.write(made.id, async () => ({ task: made, result: null }));
  const ports = world({ store: rig.store as never, lanes: new FakeLanes() });
  const service = new BoardService(ports);
  const reads = { asks: 0, ferrets: 0, linkReads: 0, statements: 0 };
  const waiting = new WaitingTasks(
    {
      read: async (sql, params, how) => {
        reads.statements += 1;
        return await rig.db.read(sql, params, how);
      },
    },
    () => Date.now(),
  );
  const source: OwnerAsksSource = {
    rows: async () => {
      reads.asks += 1;
      if (options.asksFail === true) throw new Error('asks are down');
      return (options.owner ?? []).map(row => {
        const ferrets = [
          ...(row.from === undefined ? [] : [row.from]),
          ...(row.about === undefined ? [] : [row.about]),
        ];
        return { id: row.id, from: row.from, ferret: ferrets[0] ?? '', ferrets } satisfies OwnerAsk & {
          readonly ferrets: readonly string[];
        };
      });
    },
    projectsRevision: async () => options.revision?.() ?? 'r1',
    projectsOf: async ferrets => {
      reads.ferrets += ferrets.length;
      return new Map(ferrets.map(ferret => [ferret, options.works?.[ferret] ?? 'unfiled']));
    },
  };
  const owners = new OwnerAsksByProject(source);
  const portsOf: ProjectNeedsPorts = {
    laneSet: async id => (await service.laneSetsFor([id])).get(id) ?? null,
    waitingIn: async (id, inLanes) => await waiting.counts(id, inLanes),
    waitingOne: async (id, inLanes) => await waiting.one(id, inLanes),
    waitingAmong: async (id, inLanes, ids) => await waiting.among(id, inLanes, ids),
    ownerAsks: async id => await owners.of(id),
    linkedTasks: async asks => {
      reads.linkReads += 1;
      if (options.linksComplete === false) return undefined;
      return new Map(
        asks.flatMap(ask => {
          const linked = options.links?.[ask.id];
          return linked === undefined ? [] : [[askKey(ask), linked as readonly TaskId[]] as const];
        }),
      );
    },
  };
  return { reader: new ProjectNeedsReader(portsOf), owners, reads, rig };
};

/** One statement on the stored rows, past the store: a damaged row, or thousands of rows at once. */
const change = async (rig: BoardDbRig, sql: string, params: readonly unknown[] = []): Promise<void> => {
  const made = await rig.db.mutate({
    request: { caller: 'test', requestId: `${sql} ${params.join()}`, digest: 'd', result: 'null' },
    statements: [{ sql, params }],
  });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
};

/** Copies a stored task as F<after + 1> to F<after + count>, each body naming its own id. */
const copies = async (rig: BoardDbRig, from: string, after: number, count: number): Promise<void> => {
  const columns =
    'project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title, summary, created_at, updated_at, closed_at, archived_at, version, stage, topic';
  await change(
    rig,
    `WITH RECURSIVE n(i) AS (SELECT ? + 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO tasks (id, idk, body, ${columns}) SELECT 'F' || i, 'F' || i, json_set(body, '$.id', 'F' || i), ${columns} FROM tasks, n WHERE id = ?`,
    [after, after + count, from],
  );
};

const waiting = (count: number, extra: (n: number) => Partial<Task> = () => ({})): Task[] =>
  Array.from({ length: count }, (_, index) =>
    boardTask({ id: `F${index + 1}` as TaskId, laneId: 'tested', ...extra(index + 1) }),
  );

describe('the tasks that wait on the owner in a project', () => {
  it('should count the to-test lanes from the indexed counts, without reading a page of tasks', async () => {
    // Arrange: 130 tasks wait; a lane page holds at most 50
    const { reader, reads } = await open({ tasks: waiting(130) });

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.tasks).eql({ count: 130, lane: 'tested' });
    should(reads.statements).equal(1);
  });

  it('should count more than 5,000 waiting tasks among more than 5,000 parked ones, in one statement', async () => {
    // Arrange: 5,101 wait and 5,101 are snoozed in the same lane
    const { reader, reads, rig } = await open({
      tasks: [
        boardTask({ id: 'F1' as TaskId, laneId: 'tested' }),
        boardTask({
          id: 'F2' as TaskId,
          laneId: 'tested',
          snoozed: { laneId: 'tested', until: '2999-01-01T00:00:00.000Z' },
        } as Partial<Task>),
      ],
    });
    await copies(rig, 'F1', 10_000, 5_100);
    await copies(rig, 'F2', 20_000, 5_100);

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.tasks.count).equal(5_101);
    should(reads.statements).equal(1);
  });

  it('should name the one task that waits, never a parked one that sorts before it', async () => {
    // Arrange: F1 is first in the lane and snoozed; F2's snooze has ended, so it waits
    const { reader } = await open({
      tasks: [
        boardTask({
          id: 'F1' as TaskId,
          laneId: 'tested',
          order: 1,
          snoozed: { laneId: 'tested', until: '2999-01-01T00:00:00.000Z' },
        } as Partial<Task>),
        boardTask({
          id: 'F2' as TaskId,
          laneId: 'tested',
          order: 2,
          snoozed: { laneId: 'tested', until: '2020-01-01T00:00:00.000Z' },
        } as Partial<Task>),
      ],
      links: { A1: ['F1'], A2: ['F2'] },
      owner: [
        { id: 'A1', from: 'f1' },
        { id: 'A2', from: 'f1' },
      ],
      works: { f1: PROJECT },
    });

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert: and the ask of the parked task still counts, for no counted task stands for it
    should(needs.tasks).eql({ count: 1, only: 'F2', lane: 'tested' });
    should(needs.asks).eql({ count: 1, only: { ferret: 'f1', id: 'A1' } });
  });

  it('should count a Work task in Proving, which the project’s own lane set does not name', async () => {
    // Arrange: one Work task whose proof is live
    const proving = workTask(
      { stage: 'built', proof: { via: 'watch', since: '2026-10-30T09:30:00.000Z' } },
      { id: 'F9' as TaskId, laneId: 'doing' },
    );
    const { reader } = await open({ tasks: [proving] });

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.tasks).eql({ count: 1, only: 'F9', lane: 'proving' });
  });

  it('should leave out a snoozed task, which reads as Parked, and other projects’ tasks', async () => {
    // Arrange
    const { reader } = await open({
      tasks: [
        boardTask({ id: 'F1' as TaskId, laneId: 'tested' }),
        boardTask({
          id: 'F2' as TaskId,
          laneId: 'tested',
          snoozed: { laneId: 'tested', until: '2999-01-01T00:00:00.000Z' },
        } as Partial<Task>),
        boardTask({ id: 'F3' as TaskId, laneId: 'tested', projectId: OTHER_PROJECT as BoardProjectId }),
      ],
    });

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.tasks).eql({ count: 1, only: 'F1', lane: 'tested' });
  });

  it('should give a project with no lane set no tasks, and still its asks', async () => {
    // Arrange: a project the lane source has no set for
    const none = '99999999-9999-4999-8999-999999999999';
    const { reader } = await open({
      tasks: waiting(3),
      owner: [{ id: 'A1', from: 'f1' }],
      works: { f1: none },
    });

    // Act
    const needs = await reader.read(project(none), true);

    // Assert
    should(needs.tasks).eql({ count: 0 });
    should(needs.asks).eql({ count: 1, only: { ferret: 'f1', id: 'A1' } });
  });

  it('should leave the asks out, and say so with null, when the caller may not read them', async () => {
    // Arrange
    const { reader, reads } = await open({
      tasks: waiting(1),
      owner: [{ id: 'A4', from: 'f1' }],
      works: { f1: PROJECT },
    });

    // Act
    const needs = await reader.read(project(PROJECT), false);

    // Assert
    should(needs.asks).equal(null);
    should(needs.tasks.count).equal(1);
    should(reads.asks).equal(0);
  });
});

describe('the tasks that wait, when the board store cannot answer', () => {
  it('should fail with the store’s reason, never count or name a task, when the read is refused', async () => {
    // Arrange: a store that refuses every read (a busy worker)
    const refused = new WaitingTasks(
      { read: async () => ({ ok: false as const, error: { kind: 'busy' as const } }) },
      () => 0,
    );

    // Act + Assert: each of the three reads fails loudly, naming the reason
    await should(refused.counts(PROJECT, ['tested'])).be.rejectedWith('the tasks that wait could not be read: busy');
    await should(refused.one(PROJECT, ['tested'])).be.rejectedWith('the tasks that wait could not be read: busy');
    await should(refused.among(PROJECT, ['tested'], ['F1' as TaskId])).be.rejectedWith(
      'the tasks that wait could not be read: busy',
    );
  });
});

describe('the owner’s asks in a project', () => {
  it('should count an ask on the board of a ferret of this project, from it or about it, once by id', async () => {
    // Arrange: A1 raised by f1, A2 raised by nobody but about f2 (the Warden's move approval), A3 about a ferret of another project
    const { reader } = await open({
      owner: [
        { id: 'A1', from: 'f1' },
        { id: 'A2', about: 'f2' },
        { id: 'A3', from: 'elsewhere' },
        { id: 'A1', from: 'f1' },
      ],
      works: { f1: PROJECT, f2: PROJECT, elsewhere: OTHER_PROJECT },
    });

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.asks).eql({ count: 2 });
  });

  it('should count an ask raised by one ferret about another once for each project, and the ask of a ferret in no project for none', async () => {
    // Arrange
    const { reader } = await open({
      owner: [
        { id: 'A1', from: 'f1', about: 'f2' },
        { id: 'A2', from: 'ghost' },
      ],
      works: { f1: PROJECT, f2: OTHER_PROJECT },
    });

    // Act / Assert
    should((await reader.read(project(PROJECT), true)).asks).eql({ count: 1, only: { ferret: 'f1', id: 'A1' } });
    should((await reader.read(project(OTHER_PROJECT), true)).asks).eql({ count: 1, only: { ferret: 'f1', id: 'A1' } });
  });

  it('should not count an ask a counted task stands for, however far down the lane that task is', async () => {
    // Arrange: 130 tasks wait and the ask of F120 belongs to one; A2 belongs to a task of another project's lane
    const { reader } = await open({
      tasks: [
        ...waiting(130),
        boardTask({ id: 'F500' as TaskId, laneId: 'tested', projectId: OTHER_PROJECT as BoardProjectId }),
      ],
      links: { A1: ['F120'], A2: ['F500'] },
      owner: [
        { id: 'A1', from: 'f1' },
        { id: 'A2', from: 'f1' },
      ],
      works: { f1: PROJECT },
    });

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.tasks.count).equal(130);
    should(needs.asks).eql({ count: 1, only: { ferret: 'f1', id: 'A2' } });
  });

  it('should not count an ask a Work task in Proving stands for', async () => {
    // Arrange
    const proving = workTask(
      { stage: 'built', proof: { via: 'watch', since: '2026-10-30T09:30:00.000Z' } },
      { id: 'F9' as TaskId, laneId: 'doing' },
    );
    const { reader } = await open({
      tasks: [proving],
      links: { A1: ['F9'] },
      owner: [{ id: 'A1', from: 'f1' }],
      works: { f1: PROJECT },
    });

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.tasks.count).equal(1);
    should(needs.asks).eql({ count: 0 });
  });

  it('should count an ask whose task is not in a counted lane', async () => {
    // Arrange: F1 is still in Todo
    const { reader } = await open({
      tasks: [boardTask({ id: 'F1' as TaskId, laneId: 'todo' })],
      links: { A1: ['F1'] },
      owner: [{ id: 'A1', from: 'f1' }],
      works: { f1: PROJECT },
    });

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.asks).eql({ count: 1, only: { ferret: 'f1', id: 'A1' } });
  });

  it('should fail, never give a partial total, when the link between asks and tasks was not read in full', async () => {
    // Arrange
    const { reader } = await open({
      tasks: waiting(1),
      linksComplete: false,
      owner: [{ id: 'A1', from: 'f1' }],
      works: { f1: PROJECT },
    });

    // Act / Assert
    let failure: unknown;
    await reader.read(project(PROJECT), true).catch((error: unknown) => (failure = error));
    should(failure).be.instanceOf(ProjectNeedsIncomplete);
  });

  it('should fail when Asks cannot be read, and read it again for the next caller', async () => {
    // Arrange
    const { reader, reads } = await open({
      asksFail: true,
      owner: [{ id: 'A1', from: 'f1' }],
      works: { f1: PROJECT },
    });

    // Act
    const first = await reader.read(project(PROJECT), true).catch((error: unknown) => error);
    await reader.read(project(PROJECT), true).catch(() => undefined);

    // Assert: a failed read is not kept
    should(first).be.instanceOf(ProjectNeedsIncomplete);
    should(reads.asks).equal(2);
  });

  it('should read Asks once and each ferret once for every project and caller, and nothing per ask', async () => {
    // Arrange: 2,000 asks over 100 ferrets in 3 projects
    const projects = [PROJECT, OTHER_PROJECT, '33333333-3333-4333-8333-333333333333'];
    const owner = Array.from({ length: 2000 }, (_, n) => ({ id: `A${n + 1}`, from: `f${n % 100}` }));
    const works = Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`f${n}`, projects[n % 3] as string]));
    let revision = 'r1';
    const { reader, owners, reads } = await open({ owner, works, revision: () => revision });

    // Act: every project, twice (two callers)
    const answers = [];
    for (let round = 0; round < 2; round += 1)
      for (const each of projects) answers.push(await reader.read(project(each), true));

    // Assert: 100 ferrets over 3 projects, 2,000 asks: every ask is on exactly one project
    should(answers.slice(0, 3).reduce((sum, each) => sum + (each.asks?.count ?? 0), 0)).equal(2000);
    should(reads.asks).equal(1);
    should(reads.ferrets).equal(100);
    // One count a call, and no task is looked up for asks that no task carries; each project reads its links once a call.
    should(reads.statements).equal(6);
    should(reads.linkReads).equal(6);
    // And an Asks change reads it all again, once.
    owners.invalidate();
    await reader.read(project(PROJECT), true);
    should(reads.asks).equal(2);
    // So does a change of the project list: an ask is never left filed under a project that moved or went away.
    revision = 'r2';
    await reader.read(project(PROJECT), true);
    should(reads.ferrets).equal(300);
  });

  it('should find which of 2,000 linked tasks are counted in one statement, on every refresh', async () => {
    // Arrange: 2,000 asks, each about its own task; every second task waits, the others are still in Todo
    const { reader, reads, rig } = await open({
      tasks: [boardTask({ id: 'F1' as TaskId, laneId: 'tested' }), boardTask({ id: 'F2' as TaskId, laneId: 'todo' })],
      owner: Array.from({ length: 2000 }, (_, n) => ({ id: `A${n + 1}`, from: `f${n % 100}` })),
      links: Object.fromEntries(
        Array.from({ length: 2000 }, (_, n) => [
          `A${n + 1}`,
          [`F${(n % 2 === 0 ? 10_001 : 20_001) + Math.floor(n / 2)}`],
        ]),
      ),
      works: Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`f${n}`, PROJECT])),
    });
    await copies(rig, 'F1', 10_000, 1_000);
    await copies(rig, 'F2', 20_000, 1_000);

    // Act
    const first = await reader.read(project(PROJECT), true);
    const second = await reader.read(project(PROJECT), true);

    // Assert: two statements a read (the count, and which linked tasks it counted), whatever the number of asks
    should(first.tasks.count).equal(1_001);
    should(first.asks?.count).equal(1_000);
    should(second).eql(first);
    should(reads.statements).equal(4);
    should(reads.asks).equal(1);
  });

  it('should never let a damaged task stand for an ask, nor be the one a tap opens', async () => {
    // Arrange: F1's stored body is not JSON any more, so the board keeps it as evidence and cannot open it
    const { reader, rig } = await open({
      tasks: waiting(1),
      links: { A1: ['F1'] },
      owner: [{ id: 'A1', from: 'f1' }],
      works: { f1: PROJECT },
    });
    await change(rig, "UPDATE tasks SET body = '{ this is not a card' WHERE id = 'F1'");

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert: the ask is there, and the task is a lane to look at
    should(needs.asks).eql({ count: 1, only: { ferret: 'f1', id: 'A1' } });
    should(needs.tasks).eql({ count: 1, lane: 'tested' });
  });

  it('should count, name and match a snoozed task alike when its lane was closed and opened again', async () => {
    // Arrange: the row still says `closed`, from the time its lane was
    const { reader, rig } = await open({
      tasks: [
        boardTask({
          id: 'F1' as TaskId,
          laneId: 'tested',
          snoozed: { laneId: 'tested', until: '2999-01-01T00:00:00.000Z' },
        } as Partial<Task>),
      ],
      links: { A1: ['F1'] },
      owner: [{ id: 'A1', from: 'f1' }],
      works: { f1: PROJECT },
    });
    await change(rig, "UPDATE tasks SET category = 'closed' WHERE id = 'F1'");

    // Act
    const needs = await reader.read(project(PROJECT), true);

    // Assert
    should(needs.tasks).eql({ count: 1, only: 'F1', lane: 'tested' });
    should(needs.asks).eql({ count: 0 });
  });
});
