/**
 * Work wiring E1, fix round 2, on the real store and a real file: one test per case the second review named. The row size
 * one task may take (so no page of valid rows can fail to read), a tree depth that holds against two writes at once, a
 * topic that survives an archived ancestor, a spec summary that always describes its text, and the drop of a finished task.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  CardActionRequestSchema,
  FindQuerySchema,
  type Task,
  type TaskId,
  workSpecOf,
  BoardQuerySchema,
} from '../../../contract/index.ts';
import { DB_LIMITS } from '@ferretry/kernel/worker-db';
import { SqliteRetentionStore } from '../../../daemon/adapters/store/retention-db.ts';
import {
  LARGEST_PAGE_ROWS,
  MAX_TASK_ROW_BYTES,
  PAGE_HEADROOM_BYTES,
} from '../../../daemon/adapters/store/row-budget.ts';
import { FindReader } from '../../../daemon/find/index.ts';
import { BoardError, BoardService, FindViews } from '../../../daemon/lib/board/index.ts';
import { FakeLanes, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { TOPIC, workTask } from '../../support/work.ts';
import { clarity, triage } from '../../unit/work/fixtures.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const owner = { kind: 'owner' } as const;
const act = (request: object) => CardActionRequestSchema.parse(request);
const BUILT = { builtAt: '2026-10-30T09:00:00.000Z' } as const;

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

const refusal = async (write: Promise<unknown>): Promise<BoardError | undefined> =>
  await write.then(
    () => undefined,
    (error: unknown) => error as BoardError,
  );

/** What a refusal says: a persistence refusal keeps its evidence in `detail`, the rest in `message`. */
const said = (error: Error | undefined): string | undefined =>
  (error as { detail?: string } | undefined)?.detail ?? error?.message;

/** An assumption of exactly the longest text, distinct by its index. */
const assumption = (n: number) => ({ text: `a${String(n).padStart(2, '0')}`.padEnd(80, 'x'), blocking: false });
const many = (count: number) => Array.from({ length: count }, (_, n) => assumption(n));

/** The fullest valid record: a full triage and the full tracked list, every assumption the longest text. */
const fullest = () =>
  ({
    kind: 'make',
    stage: 'discovery',
    triage: triage({
      clarity: clarity({ approachKnown: false }),
      discovery: ['survey'],
      assumptions: many(48),
    }),
    discovery: { outcome: null, assumptions: many(64).map(each => ({ ...each, status: 'open' as const })) },
  }) as const;

describe('a task row has one byte maximum, and no page of valid rows can fail to read', () => {
  it('should keep the largest page of rows under the worker read limit with room to spare', () => {
    should(LARGEST_PAGE_ROWS * MAX_TASK_ROW_BYTES).be.below(DB_LIMITS.pointCapBytes);
    should(PAGE_HEADROOM_BYTES).be.above(DB_LIMITS.pointCapBytes / 10);
  });

  it('should refuse the assumption-heavy record of the review on the way in, through the real store', async () => {
    // Arrange: 64 distinct assumptions of 500 bytes in the triage and in the tracked list
    const { rig, seed } = await open();
    const long = (n: number) => ({ text: `${'x'.repeat(500)}${n}`, blocking: false });
    const heavy = (id: string) =>
      workTask(
        {
          stage: 'discovery',
          triage: triage({
            clarity: clarity({ approachKnown: false }),
            discovery: ['survey'],
            assumptions: Array.from({ length: 64 }, (_, n) => long(n)),
          }),
          discovery: {
            outcome: null,
            assumptions: Array.from({ length: 64 }, (_, n) => ({ ...long(n), status: 'open' as const })),
          },
        },
        { id, owner: 'lead' },
      );

    // Act
    const refused = await refusal(seed(heavy('F1')));

    // Assert: nothing was stored, so no page can break
    should(refused).be.an.Error();
    should(await rig.store.get('F1' as TaskId)).be.undefined();
  });

  it('should refuse a row over the maximum with a sentence naming its largest part, and keep what was stored', async () => {
    // Arrange: a ranked-parameters list is the one unbounded field of a triage record
    const { rig, seed } = await open();
    await seed(workTask({ stage: 'spec' }, { id: 'F1', owner: 'lead' }));
    const params = Array.from({ length: 100 }, (_, n) => `${String(n).padStart(3, '0')}${'p'.repeat(200)}`);
    const wide = triage({ performance: { params, mode: 'felt' } });

    // Act
    const created = await refusal(seed(workTask({ stage: 'spec', triage: wide }, { id: 'F2', owner: 'lead' })));
    const updated = await refusal(
      rig.store.write('F1' as TaskId, async current => ({
        task: { ...(current as Task), work: { ...(current as Task).work!, triage: wide } },
        result: null,
      })),
    );

    // Assert
    for (const error of [created, updated]) {
      should(error?.code).equal('invalid');
      should(error?.message).containEql(`over the ${MAX_TASK_ROW_BYTES} bytes one task may take`);
      should(error?.message).containEql('work.triage');
    }
    should(await rig.store.get('F2' as TaskId)).be.undefined();
    should((await rig.store.get('F1' as TaskId))?.work?.triage).be.undefined();
  });

  it('should read lane, child, ferret and find pages of 50 of the fullest valid rows', async () => {
    // Arrange: 51 children, so each page of 50 has another page behind it
    const { rig, find, seed } = await open();
    await seed(workTask({ stage: 'work' }, { id: 'F1', owner: 'lead' }));
    for (let n = 2; n <= 52; n += 1)
      await seed(
        workTask(
          { ...fullest(), stage: 'built', milestones: BUILT },
          { id: `F${n}`, owner: 'lead', parent: { id: 'F1' } },
        ),
      );

    for (let n = 101; n <= 151; n += 1)
      await seed(workTask({ ...fullest(), stage: 'built', milestones: BUILT }, { id: `F${n}`, owner: 'lead' }));

    // Act
    const lane = await rig.store.lanePage(
      { project: PROJECT, category: 'shipped', lane: 'built', visibility: 'public' } as never,
      { limit: 50 },
    );
    const children = await rig.store.childPage('F1' as TaskId, { limit: 50 });
    const ferret = await rig.store.ferretPage(['lead'], { limit: 50 });
    const children50 = await find.page(FindQuerySchema.parse({ parent: 'F1', limit: 50 }));
    const lead50 = await find.page(FindQuerySchema.parse({ ferrets: 'lead', limit: 50 }));

    // Assert
    should(lane.cards).have.length(50);
    should(lane.next).not.be.null();
    should(children.cards).have.length(50);
    should(ferret.cards).have.length(50);
    should(children50.tasks).have.length(50);
    should(lead50.tasks).have.length(50);
  });
});

describe('a task tree stays at most 64 levels deep when two writes arrive together', () => {
  const chain = async (seed: (task: Task) => Promise<unknown>) => {
    await seed(workTask({ topic: TOPIC }, { id: 'F1', owner: 'lead' }));
    for (let n = 2; n <= 63; n += 1)
      await seed(workTask({}, { id: `F${n}`, owner: 'lead', parent: { id: `F${n - 1}` } }));
    await seed(workTask({}, { id: 'F100', owner: 'lead' }));
    await seed(workTask({}, { id: 'F101', owner: 'lead', parent: { id: 'F100' } }));
    await seed(workTask({}, { id: 'F200', owner: 'lead' }));
  };
  const under = (parent: string) => async (current: Task | undefined) => ({
    task: { ...(current as Task), parent: { id: parent } as Task['parent'] },
    result: null,
  });
  const depthOf = async (rig: BoardDbRig, id: string): Promise<number> => {
    const rows = await rig.db.read<{ n: number }>(
      `WITH RECURSIVE up(id, parent, n) AS (SELECT id, parent, 0 FROM tasks WHERE id = ? UNION ALL SELECT t.id, t.parent, up.n + 1 FROM tasks t JOIN up ON t.id = up.parent) SELECT max(n) AS n FROM up`,
      [id],
    );
    return rows.ok ? Number(rows.value[0]?.n) : -1;
  };

  it('should admit exactly one of two moves that together would be 65 levels deep', async () => {
    // Arrange: alone each fits (F100 under F63 makes F101 64 deep; F200 under F101 is 2 deep)
    const { rig, service, seed } = await open();
    await chain(seed);

    // Act
    const results = await Promise.all([
      refusal(rig.store.write('F100' as TaskId, under('F63'))),
      refusal(rig.store.write('F200' as TaskId, under('F101'))),
    ]);

    // Assert
    should(results.filter(error => error !== undefined)).have.length(1);
    should(results.find(error => error !== undefined)?.message).containEql('at most 64 levels');
    should(Math.max(await depthOf(rig, 'F101'), await depthOf(rig, 'F200'))).be.belowOrEqual(64);
    // the topic resolves for whichever task ended deepest
    const deepest = (await depthOf(rig, 'F101')) === 64 ? 'F101' : 'F200';
    should((await service.card(deepest as TaskId)).card.effectiveTopic).deepEqual(deepest === 'F101' ? TOPIC : null);
  });

  it('should admit exactly one of a move and a create that together would be 65 levels deep', async () => {
    // Arrange
    const { rig, seed } = await open();
    await chain(seed);

    // the seeded ids are written by hand, so the counter is moved past them
    await rig.db.mutate({
      request: { caller: 'self', requestId: 'counter', digest: 'counter', result: 'null' },
      statements: [{ sql: 'INSERT INTO counters (prefix, next) VALUES (?, ?)', params: ['F', 300] }],
    });

    // Act
    const results = await Promise.all([
      refusal(rig.store.write('F100' as TaskId, under('F63'))),
      refusal(
        rig.store
          .create('feature', async id => ({
            task: workTask({}, { id, owner: 'lead', parent: { id: 'F101' } }),
            result: null,
          }))
          .then(() => undefined),
      ),
    ]);

    // Assert
    should(results.filter(error => error !== undefined)).have.length(1);
    should(said(results.find(error => error !== undefined))).containEql('at most 64 levels');
    should(await depthOf(rig, 'F101')).be.belowOrEqual(64);
  });

  it('should keep the descendant change marks in the same transaction as the move', async () => {
    // Arrange
    const { rig, find, seed } = await open();
    await seed(workTask({ topic: TOPIC }, { id: 'F1', owner: 'lead' }));
    await seed(workTask({}, { id: 'F2', owner: 'lead' }));
    await seed(workTask({}, { id: 'F3', owner: 'helper', parent: { id: 'F2' } }));
    const page = await find.page(FindQuerySchema.parse({ ferrets: 'helper' }));

    // Act
    await rig.store.write('F2' as TaskId, under('F1'));
    const delta = await find.delta(FindQuerySchema.parse({ ferrets: 'helper', since: page.version }));

    // Assert
    should(delta.tasks.map(task => [task.id, task.effectiveTopic])).deepEqual([['F3', TOPIC]]);
  });
});

describe('an archived ancestor still gives its topic', () => {
  it('should read the same topic for a live child on the open board, the full board and a point read', async () => {
    // Arrange
    const { rig, service, seed } = await open();
    await seed(workTask({ stage: 'done', topic: TOPIC, milestones: BUILT }, { id: 'F1', owner: 'lead' }));
    await seed(workTask({ stage: 'work' }, { id: 'F2', owner: 'lead', parent: { id: 'F1' } }));
    await new SqliteRetentionStore(rig.db).archiveCard({ id: 'F1', at: '2026-12-09T00:00:00.000Z' });

    // Act
    const all = await service.board(BoardQuerySchema.parse({ state: 'all' }));
    const open_ = await service.board(BoardQuerySchema.parse({ state: 'open' }));
    const point = await service.card('F2' as TaskId);

    // Assert: the ancestor gives a topic and is not listed
    should(all.cards.map(card => card.id)).eql(['F2']);
    should(all.cards[0]?.effectiveTopic).deepEqual(TOPIC);
    should(open_.cards.find(card => card.id === 'F2')?.effectiveTopic).deepEqual(TOPIC);
    should(point.card.effectiveTopic).deepEqual(TOPIC);
  });

  it('should resolve a topic through a whole archived chain on a search', async () => {
    // Arrange
    const { rig, service, seed } = await open();
    await seed(workTask({ stage: 'done', topic: TOPIC, milestones: BUILT }, { id: 'F1', owner: 'lead' }));
    await seed(workTask({ stage: 'done', milestones: BUILT }, { id: 'F2', owner: 'lead', parent: { id: 'F1' } }));
    await seed(workTask({ stage: 'work' }, { id: 'F3', owner: 'lead', parent: { id: 'F2' }, title: 'findable leaf' }));
    for (const id of ['F1', 'F2'])
      await new SqliteRetentionStore(rig.db).archiveCard({ id, at: '2026-12-09T00:00:00.000Z' });

    // Act
    const found = await service.board(BoardQuerySchema.parse({ state: 'all', query: 'findable' }));

    // Assert
    should(found.cards.map(card => [card.id, card.effectiveTopic])).deepEqual([['F3', TOPIC]]);
  });
});

describe('a spec summary always describes its text, and is read with it', () => {
  const withSpec = (markdown: string) =>
    workTask({ stage: 'spec', spec: workSpecOf({ version: 1, markdown }) }, { id: 'F1' });

  it('should refuse a summary-only write whose size is not the stored text', async () => {
    // Arrange
    const { rig, seed } = await open();
    await seed(withSpec('abc'));

    // Act
    const refused = await refusal(
      rig.store.write('F1' as TaskId, async current => ({
        task: { ...(current as Task), work: { ...(current as Task).work!, spec: { version: 1, bytes: 10 } } },
        result: null,
      })),
    );

    // Assert
    should(refused?.code).equal('invalid');
    should(refused?.message).containEql('names a spec of 10 bytes');
    const back = await rig.store.get('F1' as TaskId);
    should(back?.work?.spec).deepEqual({ version: 1, bytes: 3, markdown: 'abc' });
  });

  it('should accept a summary-only write that keeps the stored text’s size, such as an approval', async () => {
    // Arrange
    const { rig, seed } = await open();
    await seed(withSpec('abc'));
    const approved = { via: 'lead', at: '2026-12-09T00:00:00.000Z', by: 'lead' } as const;

    // Act
    await rig.store.write('F1' as TaskId, async current => ({
      task: {
        ...(current as Task),
        work: { ...(current as Task).work!, spec: { version: 1, bytes: 3, approved } },
      },
      result: null,
    }));

    // Assert
    should((await rig.store.get('F1' as TaskId))?.work?.spec).deepEqual({
      version: 1,
      bytes: 3,
      markdown: 'abc',
      approved,
    });
  });

  it('should read the row and its text in one statement, so a write between them cannot split them', async () => {
    // Arrange
    const { rig, seed } = await open();
    await seed(withSpec('abc'));
    rig.calls.length = 0;

    // Act
    const back = await rig.store.get('F1' as TaskId);

    // Assert: one read of the task row carries the text; nothing else reads work_specs
    should(back?.work?.spec?.markdown).equal('abc');
    should(rig.calls.filter(sql => sql.includes('work_specs'))).have.length(1);
    should(rig.calls.filter(sql => sql.includes('FROM work_specs') && !sql.includes('FROM tasks'))).have.length(0);
  });

  it('should quarantine a task whose stored text is not the summary’s, never serve them apart', async () => {
    // Arrange
    const { rig, seed } = await open();
    await seed(withSpec('abc'));
    await rig.db.mutate({
      request: { caller: 'self', requestId: 'damage', digest: 'damage', result: 'null' },
      statements: [{ sql: "UPDATE work_specs SET markdown = 'abcdefghij' WHERE task_id = 'F1'" }],
    });

    // Act
    const read = await refusal(rig.store.get('F1' as TaskId) as Promise<unknown>);

    // Assert
    should(said(read)).containEql('quarantined');
  });
});

describe('the existing drop refuses a finished Work task', () => {
  const stages = [
    { stage: 'done', refused: true },
    { stage: 'superseded', refused: true },
    { stage: 'dropped', refused: true },
    { stage: 'failed', refused: false },
    { stage: 'proven', refused: false },
    { stage: 'parked', refused: false },
    { stage: 'stalled', refused: false },
    { stage: 'built', refused: false },
  ] as const;

  it.each(stages)('should decide drop of a task at $stage: refused $refused', async ({ stage, refused }) => {
    // Arrange
    const { rig, service, seed } = await open();
    await seed(
      workTask(
        {
          stage,
          milestones: BUILT,
          ...(stage === 'parked' || stage === 'stalled' ? { resumeTo: 'work' as const } : {}),
        },
        { id: 'F1', owner: 'lead' },
      ),
    );

    // Act
    const error = await refusal(service.act('F1', act({ action: 'drop', reason: 'test' }), owner));
    const back = await rig.store.get('F1' as TaskId);

    // Assert
    if (refused) {
      should(error?.code).equal('invalid');
      should(error?.message).containEql('a finished task is not dropped');
      should(back?.work?.stage).equal(stage);
      should(back?.dropped).be.null();
    } else {
      should(error).be.undefined();
      should(back?.work?.stage).equal('dropped');
      should(back?.dropped?.reason).equal('test');
    }
  });

  it('should not free a dependent by dropping a task that was done', async () => {
    // Arrange
    const { service, seed } = await open();
    await seed(workTask({ stage: 'done', milestones: BUILT }, { id: 'F2', owner: 'lead' }));
    await seed(
      workTask({ stage: 'work' }, { id: 'F1', owner: 'lead', dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
    );

    // Act
    await refusal(service.act('F2', act({ action: 'drop', reason: 'test' }), owner));
    const view = await service.card('F1' as TaskId);

    // Assert
    should(view.card.blockedBy).eql([]);
  });
});
