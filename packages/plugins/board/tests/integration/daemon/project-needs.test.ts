/**
 * What waits on the owner in one project is counted by the daemon over EVERY task and ask (review a2/a3/b2 of PJ-4): a
 * to-test lane longer than one page still counts in full, and an ask a counted task stands for counts once however deep
 * in the lane that task sits. Real store on a real worker; Asks is a fake list.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type AskRef, type BoardProjectId, type Task, type TaskId } from '../../../contract/index.ts';
import { FindReader } from '../../../daemon/find/index.ts';
import {
  BoardService,
  FindViews,
  MAX_LANE_PAGES,
  type OwnerAskRow,
  ProjectNeedsReader,
  type TaskAskLinkSource,
} from '../../../daemon/lib/board/index.ts';
import { SqliteTaskStore } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { boardTask, FakeLanes, lanes, MACHINE, OTHER_PROJECT, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const linked = (open: Readonly<Record<string, readonly AskRef[]>>): TaskAskLinkSource => ({
  asksFor: async tasks =>
    new Map(tasks.map(task => [task.id, { open: open[task.id] ?? [], asking: open[task.id] ?? [] }] as const)),
});

const ask = (ferret: string, id: string): AskRef => ({ ferret, id }) as AskRef;

const open = async (options: {
  readonly tasks: readonly Partial<Task>[];
  readonly links?: Readonly<Record<string, readonly AskRef[]>>;
  readonly owner?: readonly OwnerAskRow[];
  readonly ferretProject?: Readonly<Record<string, string>>;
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
  for (const made of options.tasks)
    await seeding.write(made.id as TaskId, async () => ({ task: boardTask(made), result: null }));
  const ports = world({ store: rig.store as never, lanes: new FakeLanes(), asks: linked(options.links ?? {}) });
  const service = new BoardService(ports);
  const views = new FindViews({ ...ports, store: rig.store }, async projects => await service.laneSetsFor(projects));
  const find = new FindReader({
    store: rig.store,
    laneSetOf: async project => (await service.laneSetsFor([project])).get(project) ?? null,
    viewsOf: async tasks => await views.viewsOf(tasks),
  });
  return new ProjectNeedsReader({
    laneSet: async project => (await service.laneSetsFor([project])).get(project) ?? null,
    lanePage: async query => await find.page(query),
    ownerAsks: async () => options.owner ?? [],
    projectOf: async ferret => options.ferretProject?.[ferret] ?? PROJECT,
  });
};

const waiting = (count: number, extra: (n: number) => Partial<Task> = () => ({})) =>
  Array.from({ length: count }, (_, index) => ({
    id: `F${index + 1}` as TaskId,
    laneId: 'tested',
    ...extra(index + 1),
  }));

describe('the needs of a project', () => {
  it('should count every task of a to-test lane longer than one page, not the first page', async () => {
    // Arrange: 130 tasks wait; a lane page holds at most 50
    const reader = await open({ tasks: waiting(130) });

    // Act
    const needs = await reader.read(PROJECT as BoardProjectId, true);

    // Assert
    should(needs.tasks).equal(130);
    should(needs.asks).equal(0);
    // The tap opens the board on the lane that holds them.
    should(needs.goesTo).eql({ kind: 'tasks', lane: 'tested' });
    should(MAX_LANE_PAGES * 50).be.aboveOrEqual(5000);
  });

  it('should count an ask a task deep in the lane stands for once, whether or not that task was on a first page', async () => {
    // Arrange: the ask of F120 belongs to a task past two pages
    const reader = await open({
      tasks: waiting(130),
      links: { F120: [ask('f1', 'A7')] },
      owner: [{ ferret: 'f1', id: 'A7' }],
    });

    // Act
    const needs = await reader.read(PROJECT as BoardProjectId, true);

    // Assert
    should(needs.tasks).equal(130);
    should(needs.asks).equal(0);
  });

  it('should count asks no task stands for, once each, and only of this project’s ferrets', async () => {
    // Arrange
    const reader = await open({
      tasks: waiting(2),
      owner: [
        { ferret: 'f1', id: 'A1' },
        { ferret: 'f1', id: 'A1' },
        { ferret: 'f2', id: 'A2' },
        { ferret: 'elsewhere', id: 'A3' },
      ],
      ferretProject: { elsewhere: OTHER_PROJECT },
    });

    // Act
    const needs = await reader.read(PROJECT as BoardProjectId, true);

    // Assert
    should(needs.tasks).equal(2);
    should(needs.asks).equal(2);
    should(needs.goesTo).eql({ kind: 'asks' });
  });

  it('should send one tap to the single task, or to the single ask', async () => {
    // Arrange
    const oneTask = await open({ tasks: waiting(1) });
    const oneAsk = await open({ tasks: [], owner: [{ ferret: 'f1', id: 'A4' }] });

    // Act / Assert
    should((await oneTask.read(PROJECT as BoardProjectId, true)).goesTo).eql({ kind: 'task', id: 'F1' });
    should((await oneAsk.read(PROJECT as BoardProjectId, true)).goesTo).eql({ kind: 'ask', ferret: 'f1', id: 'A4' });
  });

  it('should leave the asks out, and say so, when the caller may not read them', async () => {
    // Arrange
    const reader = await open({ tasks: waiting(1), owner: [{ ferret: 'f1', id: 'A4' }] });

    // Act
    const needs = await reader.read(PROJECT as BoardProjectId, false);

    // Assert
    should(needs).eql({
      projectId: PROJECT,
      tasks: 1,
      asks: 0,
      asksLeftOut: true,
      goesTo: { kind: 'task', id: 'F1' },
    });
  });

  it('should count nothing for a project with no lanes of its own to test', async () => {
    // Arrange
    const reader = await open({ tasks: waiting(3, () => ({ projectId: OTHER_PROJECT as BoardProjectId })) });

    // Act
    const needs = await reader.read('99999999-9999-4999-8999-999999999999' as BoardProjectId, true);

    // Assert
    should(needs.tasks).equal(0);
    should(needs.goesTo).eql({ kind: 'tasks' });
  });
});
