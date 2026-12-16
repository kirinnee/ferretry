/**
 * Work wiring E1, fix round 1, on the real store and a real file: the reads and writes that a stored `work` block must
 * survive. One test per case the review named: the spec text kept out of page reads, a topic that lives on the top task
 * only (reparent, delta readers), a bounded tree depth, a proof that is a fact of its own, and the existing drop.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  CardActionRequestSchema,
  FindQuerySchema,
  type Task,
  type TaskId,
  workSpecOf,
} from '../../../contract/index.ts';
import { BoardError, BoardIndex, BoardService, FindViews } from '../../../daemon/lib/board/index.ts';
import { FindReader } from '../../../daemon/find/index.ts';
import { effectiveTopicOf } from '../../../daemon/lib/work/view-facts.ts';
import { FakeLanes, MACHINE, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { TOPIC, workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const OTHER = { ferret: 'lead', id: 'A9' } as const;
const NEWER = { ferret: 'lead', id: 'A10' } as const;
const owner = { kind: 'owner' } as const;
const act = (request: object) => CardActionRequestSchema.parse(request);
/** A max-size spec whose JSON spelling doubles every byte of it (each quote is escaped). */
const QUOTED = '- "a"\n'.repeat(5461);

const open = async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const ports = world({ store: rig.store as never, lanes: new FakeLanes() });
  const service = new BoardService(ports);
  const views = new FindViews({ ...ports, store: rig.store }, async projects => await service.laneSetsFor(projects));
  const find = new FindReader({
    store: rig.store,
    laneSetOf: async project => (await service.laneSetsFor([project])).get(project) ?? null,
    viewsOf: async tasks => await views.viewsOf(tasks),
  });
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  return { rig, service, find, seed };
};

interface StoredRow {
  readonly stage: string | null;
  readonly topic: string | null;
  readonly lane: string;
  readonly category: string | null;
  readonly dropped: number;
  readonly work: { readonly topic?: unknown; readonly spec?: unknown } | undefined;
}
const row = async (rig: BoardDbRig, id: string): Promise<StoredRow> => {
  const rows = await rig.db.read<Omit<StoredRow, 'work'> & { body: string }>(
    'SELECT stage, topic, lane, category, dropped, body FROM tasks WHERE id = ?',
    [id],
  );
  if (!rows.ok) throw new Error(JSON.stringify(rows.error));
  const { body, ...found } = rows.value[0] as Omit<StoredRow, 'work'> & { body: string };
  return { ...found, work: (JSON.parse(body) as { work?: StoredRow['work'] }).work };
};

describe('a spec on the store: its text is a point read only', () => {
  it('should read a default page of tasks holding the largest specs, with the summary and no text', async () => {
    // Arrange
    const { rig, find, seed } = await open();
    for (let n = 1; n <= 30; n += 1)
      await seed(
        workTask({ stage: 'spec', spec: workSpecOf({ version: 1, markdown: QUOTED }) }, { id: `F${n}`, owner: 'lead' }),
      );

    // Act
    const page = await find.page(FindQuerySchema.parse({ ferrets: 'lead' }));
    const point = await rig.store.get('F7' as TaskId);

    // Assert
    should(page.tasks).have.length(25);
    for (const task of page.tasks) {
      should(task.work?.spec?.markdown).be.undefined();
      should(task.work?.spec?.bytes).equal(QUOTED.length);
    }
    should(point?.work?.spec?.markdown).equal(QUOTED);
  });

  it('should read a child page and a lane page of 50 such tasks', async () => {
    // Arrange
    const { rig, find, seed } = await open();
    await seed(workTask({ stage: 'work' }, { id: 'F1', owner: 'lead' }));
    for (let n = 2; n <= 41; n += 1)
      await seed(
        workTask(
          { stage: 'built', spec: workSpecOf({ version: 1, markdown: QUOTED }) },
          { id: `F${n}`, owner: 'lead', parent: { id: 'F1' } },
        ),
      );

    for (let n = 101; n <= 140; n += 1)
      await seed(
        workTask(
          { stage: 'built', spec: workSpecOf({ version: 1, markdown: QUOTED }) },
          { id: `F${n}`, owner: 'lead' },
        ),
      );

    // Act
    const children = await find.page(FindQuerySchema.parse({ parent: 'F1', limit: 50 }));
    const lane = await rig.store.lanePage(
      { project: PROJECT, category: 'shipped', lane: 'built', visibility: 'public' },
      { limit: 50 },
    );

    // Assert
    should(children.tasks).have.length(40);
    should(lane.cards).have.length(40);
    should(lane.cards.every(task => task.work?.spec?.markdown === undefined)).be.true();
  });

  it('should keep the text out of the task row, store a changed spec, and drop it with the spec', async () => {
    // Arrange
    const { rig, seed } = await open();
    await seed(workTask({ stage: 'spec', spec: workSpecOf({ version: 1, markdown: 'one' }) }, { id: 'F1' }));

    // Act
    await rig.store.write('F1' as TaskId, async current => ({
      task: {
        ...(current as Task),
        work: { ...(current as Task).work!, spec: workSpecOf({ version: 2, markdown: 'two' }) },
      },
      result: null,
    }));
    const stored = await row(rig, 'F1');
    const text = await rig.db.read<{ version: number; markdown: string }>(
      'SELECT version, markdown FROM work_specs',
      [],
    );

    // Assert
    should(JSON.stringify(stored.work)).not.containEql('two');
    should(stored.work?.spec).deepEqual({ version: 2, bytes: 3 });
    should(text.ok && text.value).deepEqual([{ version: 2, markdown: 'two' }]);
    await rig.store.write('F1' as TaskId, async current => {
      const { spec: _gone, ...work } = (current as Task).work!;
      return { task: { ...(current as Task), work }, result: null };
    });
    const emptied = await rig.db.read('SELECT task_id FROM work_specs', []);
    should(emptied.ok && emptied.value).deepEqual([]);
  });

  it('should refuse a spec moved to a new version with no text', async () => {
    // Arrange
    const { rig, seed } = await open();
    await seed(workTask({ stage: 'spec', spec: workSpecOf({ version: 1, markdown: 'one' }) }, { id: 'F1' }));

    // Act
    const write = rig.store.write('F1' as TaskId, async current => ({
      task: { ...(current as Task), work: { ...(current as Task).work!, spec: { version: 2, bytes: 3 } } },
      result: null,
    }));

    // Assert
    await write.then(
      () => should.fail(undefined, undefined, 'a version with no text was stored'),
      (error: unknown) => should((error as { detail?: string }).detail).containEql("without the spec's text"),
    );
  });
});

describe('a topic lives on the top task only', () => {
  it('should clear a task’s own topic when it is put under another, and not bring it back when it is lifted out', async () => {
    // Arrange
    const { rig, service, seed } = await open();
    await seed(workTask({ topic: TOPIC }, { id: 'F1', owner: 'lead' }));
    await seed(workTask({ topic: OTHER }, { id: 'F2', owner: 'lead' }));

    // Act
    const under = await service.act('F2', act({ action: 'reparent', parent: { id: 'F1' } }), owner);
    const stored = await row(rig, 'F2');
    const read = await service.card('F2' as TaskId);
    await service.act('F2', act({ action: 'reparent', parent: null }), owner);
    const lifted = await row(rig, 'F2');

    // Assert
    should(under.card.work?.topic).be.undefined();
    should(under.card.effectiveTopic).deepEqual(TOPIC);
    should([stored.topic, stored.work?.topic]).deepEqual([null, undefined]);
    should([read.card.work?.topic, read.card.effectiveTopic]).deepEqual([undefined, TOPIC]);
    should([lifted.topic, lifted.work?.topic]).deepEqual([null, undefined]);
  });

  it('should clear a topic handed over with a child at the storage boundary, whoever wrote it', async () => {
    // Arrange
    const { rig, seed } = await open();
    await seed(workTask({ topic: TOPIC }, { id: 'F1' }));

    // Act
    await seed(workTask({ topic: OTHER }, { id: 'F2', parent: { id: 'F1' } }));

    // Assert
    should((await row(rig, 'F2')).work?.topic).be.undefined();
    should((await rig.store.get('F2' as TaskId))?.work?.topic).be.undefined();
  });

  it('should tell a child-only reader and a ferret reader that a topic moved under them', async () => {
    // Arrange
    const { rig, find, seed } = await open();
    await seed(workTask({ topic: TOPIC }, { id: 'F1', owner: 'lead' }));
    await seed(workTask({}, { id: 'F2', owner: 'helper', parent: { id: 'F1' } }));
    await seed(workTask({}, { id: 'F3', owner: 'helper', parent: { id: 'F2' } }));
    const children = await find.page(FindQuerySchema.parse({ parent: 'F1' }));
    const ferret = await find.page(FindQuerySchema.parse({ ferrets: 'helper' }));
    should(children.tasks[0]?.effectiveTopic).deepEqual(TOPIC);

    // Act: the top task's topic moves
    await rig.store.write('F1' as TaskId, async current => ({
      task: { ...(current as Task), work: { ...(current as Task).work!, topic: NEWER } },
      result: null,
    }));
    const childDelta = await find.delta(FindQuerySchema.parse({ parent: 'F1', since: children.version }));
    const ferretDelta = await find.delta(FindQuerySchema.parse({ ferrets: 'helper', since: ferret.version }));

    // Assert
    should(childDelta.reset).be.false();
    should(childDelta.tasks.map(task => [task.id, task.effectiveTopic])).deepEqual([['F2', NEWER]]);
    should(ferretDelta.tasks.map(task => [task.id, task.effectiveTopic]).sort()).deepEqual([
      ['F2', NEWER],
      ['F3', NEWER],
    ]);
  });

  it('should tell a reader of a task’s children when the task is put under another topic', async () => {
    // Arrange
    const { find, service, seed } = await open();
    await seed(workTask({ topic: TOPIC }, { id: 'F1', owner: 'lead' }));
    await seed(workTask({ topic: OTHER }, { id: 'F2', owner: 'lead' }));
    await seed(workTask({}, { id: 'F3', owner: 'lead', parent: { id: 'F2' } }));
    const children = await find.page(FindQuerySchema.parse({ parent: 'F2' }));
    should(children.tasks[0]?.effectiveTopic).deepEqual(OTHER);

    // Act
    await service.act('F2', act({ action: 'reparent', parent: { id: 'F1' } }), owner);
    const delta = await find.delta(FindQuerySchema.parse({ parent: 'F2', since: children.version }));

    // Assert
    should(delta.tasks.map(task => [task.id, task.effectiveTopic])).deepEqual([['F3', TOPIC]]);
  });

  it('should answer a reset when more tasks sit below a moved topic than a delta carries', async () => {
    // Arrange
    const { rig, find, seed } = await open();
    await seed(workTask({ topic: TOPIC }, { id: 'F1', owner: 'lead' }));
    for (let n = 2; n <= 230; n += 1) await seed(workTask({}, { id: `F${n}`, owner: 'lead', parent: { id: 'F1' } }));
    const page = await find.page(FindQuerySchema.parse({ parent: 'F1' }));

    // Act
    await rig.store.write('F1' as TaskId, async current => ({
      task: { ...(current as Task), work: { ...(current as Task).work!, topic: NEWER } },
      result: null,
    }));
    const delta = await find.delta(FindQuerySchema.parse({ parent: 'F1', since: page.version }));

    // Assert
    should(delta.reset).be.true();
  });
});

describe('a task tree is at most 64 levels deep', () => {
  const chain = async (seed: (task: Task) => Promise<unknown>, length: number) => {
    await seed(workTask({ topic: TOPIC }, { id: 'F1', owner: 'lead' }));
    for (let n = 2; n <= length; n += 1)
      await seed(workTask({}, { id: `F${n}`, owner: 'lead', parent: { id: `F${n - 1}` } }));
  };

  it('should resolve the topic of the deepest task a chain may hold, on a point read', async () => {
    // Arrange
    const { rig, seed } = await open();
    await chain(seed, 65);

    // Act
    const around = await rig.store.neighbourhood('F65' as TaskId);
    const deepest = around.find(task => task.id === 'F65') as Task;

    // Assert
    should(around).have.length(65);
    should(effectiveTopicOf(deepest, new BoardIndex(around, MACHINE))).deepEqual(TOPIC);
  });

  it('should refuse a task one level deeper, saying why', async () => {
    // Arrange
    const { seed } = await open();
    await chain(seed, 65);

    // Act
    const write = seed(workTask({}, { id: 'F66', owner: 'lead', parent: { id: 'F65' } }));

    // Assert
    await write.then(
      () => should.fail(undefined, undefined, 'a task 65 levels down was stored'),
      (error: unknown) => {
        should(error).be.instanceOf(BoardError);
        should((error as BoardError).code).equal('invalid');
        should((error as BoardError).message).containEql('at most 64 levels');
      },
    );
  });

  it('should refuse to move a subtree under a task that leaves it too deep, and allow a move that fits', async () => {
    // Arrange
    const { service, seed } = await open();
    await chain(seed, 64);
    await seed(workTask({ topic: OTHER }, { id: 'F100', owner: 'lead' }));
    await seed(workTask({}, { id: 'F101', owner: 'lead', parent: { id: 'F100' } }));

    // Act
    const tooDeep = await service.act('F100', act({ action: 'reparent', parent: { id: 'F64' } }), owner).then(
      () => undefined,
      (error: unknown) => error as BoardError,
    );
    const fits = await service.act('F101', act({ action: 'reparent', parent: { id: 'F63' } }), owner);

    // Assert
    should(tooDeep?.code).equal('invalid');
    should(tooDeep?.message).containEql('at most 64 levels');
    should(fits.card.parent).deepEqual({ id: 'F63' });
  });
});

describe('a built task is Proving only on a live proof', () => {
  it('should index and read a built task that keeps its builder as Built, and Proving once a proof runs', async () => {
    // Arrange
    const { rig, service, seed } = await open();
    const built = { stage: 'built', milestones: { builtAt: '2026-10-30T09:00:00.000Z' } } as const;
    await seed(workTask(built, { id: 'F1', owner: 'lead', assignee: 'helper' }));

    // Act
    const kept = { row: await row(rig, 'F1'), card: (await service.card('F1' as TaskId)).card };
    await rig.store.write('F1' as TaskId, async current => ({
      task: {
        ...(current as Task),
        work: { ...(current as Task).work!, proof: { via: 'watch', since: '2026-10-30T09:30:00.000Z' } },
      },
      result: null,
    }));
    const proving = { row: await row(rig, 'F1'), card: (await service.card('F1' as TaskId)).card };

    // Assert
    should([kept.row.lane, kept.card.lane]).deepEqual(['built', 'built']);
    should([proving.row.lane, proving.row.category, proving.card.lane]).deepEqual(['proving', 'verify', 'proving']);
  });
});

describe('the existing drop on a Work task', () => {
  it('should write stage dropped, and the response, the row and the listing agree', async () => {
    // Arrange
    const { rig, service, find, seed } = await open();
    await seed(workTask({ stage: 'work' }, { id: 'F2', owner: 'lead' }));

    // Act
    const response = await service.act('F2', act({ action: 'drop', reason: 'no longer needed' }), owner);
    const stored = await row(rig, 'F2');
    const listed = await find.page(FindQuerySchema.parse({ ferrets: 'lead', state: 'all' }));

    // Assert
    should([response.card.lane, response.card.badges, response.card.work?.stage]).deepEqual([
      'done',
      ['dropped'],
      'dropped',
    ]);
    should([stored.stage, stored.lane, stored.category, stored.dropped]).deepEqual(['dropped', 'done', 'closed', 1]);
    should(listed.tasks.map(task => [task.id, task.lane, task.work?.stage])).deepEqual([['F2', 'done', 'dropped']]);
  });

  it('should refuse to move or reopen a Work task by lane, since its lane follows its stage', async () => {
    // Arrange
    const { service, seed } = await open();
    await seed(workTask({ stage: 'work' }, { id: 'F2', owner: 'lead' }));

    // Act
    const moved = service.act('F2', act({ action: 'move', to: 'review' }), owner);

    // Assert
    await moved.then(
      () => should.fail(undefined, undefined, 'a Work task was moved by lane'),
      (error: unknown) => should((error as BoardError).message).containEql('lane follows its stage'),
    );
  });
});
