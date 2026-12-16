/**
 * Work wiring E1, fix round 3, on the real store and a real file: one test per case the third review named. Pages that
 * mix legacy and Work rows read whatever the rows weigh, a Work task's release comes from a linked release alone, an old
 * deep tree still gives its topic, a full triage with its tracked list stores, a project-lane relocation leaves Work
 * tasks where they stand, and spec text with a lone surrogate is refused.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  type BoardProjectId,
  CardActionRequestSchema,
  FindQuerySchema,
  type Task,
  type TaskId,
  workSpecOf,
  WorkSpecSchema,
} from '../../../contract/index.ts';
import { FindReader } from '../../../daemon/find/index.ts';
import { MAX_TASK_ROW_BYTES } from '../../../daemon/adapters/store/row-budget.ts';
import { BoardError, BoardService, FindViews } from '../../../daemon/lib/board/index.ts';
import { FakeLanes, PROJECT, world, boardTask, lanes } from '../../support/board.ts';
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

/** The default board with its release lane (entered on release.published) named "built": the id a Work lane is also called. */
const releaseBuilt = (): FakeLanes => {
  const base = lanes(PROJECT as BoardProjectId);
  const rename = (id: string): string => (id === 'released' ? 'built' : id);
  return new FakeLanes(
    new Map([
      [
        PROJECT as BoardProjectId,
        {
          ...base,
          lanes: base.lanes.map(lane => ({ ...lane, id: rename(lane.id) })),
          variants: Object.fromEntries(Object.entries(base.variants).map(([name, ids]) => [name, ids.map(rename)])),
        } as typeof base,
      ],
    ]),
  );
};

const open = async (laneSource: FakeLanes = new FakeLanes()) => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const ports = world({ store: rig.store as never, lanes: laneSource });
  const service = new BoardService(ports);
  const views = new FindViews({ ...ports, store: rig.store }, async projects => await service.laneSetsFor(projects));
  const find = new FindReader({
    store: rig.store,
    laneSetOf: async project => (await service.laneSetsFor([project])).get(project) ?? null,
    viewsOf: async tasks => await views.viewsOf(tasks),
  });
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  return { rig, service, find, seed, ports };
};

const refusal = async (write: Promise<unknown>): Promise<Error | undefined> =>
  await write.then(
    () => undefined,
    (error: unknown) => error as Error,
  );

describe('a page that mixes legacy rows and Work rows reads whatever the rows weigh', () => {
  const seedMixed = async (seed: (task: Task) => Promise<unknown>) => {
    await seed(boardTask({ id: 'F100', owner: 'lead' }));
    // 18 legacy rows of a 40,000-byte brief, then 32 Work rows of a 12,500-byte brief: each alone is fine, 50 together pass 1 MiB
    for (let n = 1; n <= 18; n += 1)
      await seed(
        boardTask({ id: `F${n}`, owner: 'lead', parent: { id: 'F100' }, laneId: 'doing', brief: 'x'.repeat(40_000) }),
      );
    for (let n = 19; n <= 50; n += 1)
      await seed(
        workTask(
          { stage: 'work' },
          {
            id: `F${n}`,
            owner: 'lead',
            assignee: 'worker',
            parent: { id: 'F100' },
            laneId: 'doing',
            brief: 'y'.repeat(12_500),
          },
        ),
      );
  };
  const ids = (cards: readonly { readonly id: string }[]) => cards.map(card => card.id);
  const expected = Array.from({ length: 50 }, (_, n) => `F${n + 1}`).sort();

  it('should read the lane page, the child page and the ferret page of 50 in order, with the cursor intact', async () => {
    // Arrange
    const { rig, seed } = await open();
    await seedMixed(seed);

    // Act
    const children = await rig.store.childPage('F100' as TaskId, { limit: 50 });
    const lane = await rig.store.lanePage(
      { project: PROJECT, category: 'active', lane: 'doing', visibility: 'private' } as never,
      {
        limit: 50,
      },
    );
    const smallLane = await rig.store.lanePage(
      { project: PROJECT, category: 'active', lane: 'doing', visibility: 'private' } as never,
      {
        limit: 20,
      },
    );
    const rest = await rig.store.lanePage(
      { project: PROJECT, category: 'active', lane: 'doing', visibility: 'private' } as never,
      {
        limit: 20,
        ...(smallLane.next === null ? {} : { after: smallLane.next }),
      },
    );
    const ferret = await rig.store.ferretPage(['lead'], { limit: 50 });

    // Assert: every row, in the order one big read would give, and the next page where it was
    should(ids(children.cards)).eql(expected);
    should(children.next).be.null();
    should(lane.cards).have.length(50);
    should(lane.next).be.null();
    should(smallLane.cards).have.length(20);
    should(smallLane.next).not.be.null();
    should(ids(rest.cards)).eql(ids(lane.cards).slice(20, 40));
    should(ids(ferret.cards)).eql([...expected, 'F100'].sort().slice(0, 50));
    should(ferret.next).equal('F8');
  });

  it('should read the same mixed page through Find', async () => {
    // Arrange
    const { seed, find } = await open();
    await seedMixed(seed);

    // Act
    const children = await find.page(FindQuerySchema.parse({ parent: 'F100', limit: 50 }));
    const lead = await find.page(FindQuerySchema.parse({ ferrets: 'lead', limit: 50 }));

    // Assert
    should(ids(children.tasks)).eql(expected);
    should(lead.tasks).have.length(50);
    should(lead.next).not.be.null();
  });
});

describe('a Work task is released by a linked release alone', () => {
  const RELEASE = { version: '1.2.3', tag: 'v1.2.3', at: '2026-10-30T09:30:00.000Z' };
  const waiting = () =>
    boardTask({ id: 'F1', owner: 'lead', dependsOn: [{ task: { id: 'F2' as TaskId }, until: 'released' }] });

  it('should not read a task as released because it sits in a lane id that a release moves tasks into', async () => {
    // Arrange: the project lane "built" is entered on release.published; Work F2 is only SHOWN in the Work lane of that id
    const { service, seed } = await open(releaseBuilt());
    await seed(workTask({ stage: 'built', milestones: BUILT }, { id: 'F2', owner: 'lead' }));
    await seed(waiting());

    // Act
    const first = await service.card('F1' as TaskId);
    const second = await service.card('F2' as TaskId);

    // Assert
    should(first.card.blockedBy).eql([{ id: 'F2' }]);
    should(second.card.shippedIn).be.null();
  });

  it('should free the dependent once a release is linked to the Work task', async () => {
    // Arrange
    const { service, seed } = await open(releaseBuilt());
    const pr = {
      url: 'https://github.com/kirinnee/ferretry/pull/930',
      number: 930,
      repo: 'kirinnee/ferretry',
      state: 'merged',
      draft: false,
      checks: 'passing',
      mergedAt: BUILT.builtAt,
      mergeSha: 'a'.repeat(40),
      releasedIn: RELEASE,
      polledAt: BUILT.builtAt,
    } as const;
    await seed(
      workTask(
        { stage: 'built', milestones: BUILT },
        { id: 'F2', owner: 'lead', links: { prs: [pr], branch: null, commits: [], docs: [] } },
      ),
    );
    await seed(waiting());

    // Act / Assert
    should((await service.card('F1' as TaskId)).card.blockedBy).eql([]);
    should((await service.card('F2' as TaskId)).card.shippedIn).not.be.null();
  });
});

describe('an old deep tree still gives its topic to a task far below its top', () => {
  it('should resolve the topic of a task 65 levels down in a point read and a child read', async () => {
    // Arrange: the pre-E1 shape F1 ← F2 ← … ← F66, all legacy, written without the depth guard (as an old board holds it)
    const { rig, service, find, seed } = await open();
    for (let n = 1; n <= 66; n += 1) await seed(boardTask({ id: `F${n}`, owner: 'lead' }));
    for (let n = 2; n <= 66; n += 1) {
      const parent = JSON.stringify({ id: `F${n - 1}` });
      const moved = await rig.db.mutate({
        request: { caller: 'self', requestId: `deep:${n}`, digest: `deep:${n}`, result: 'null' },
        statements: [
          {
            sql: "UPDATE tasks SET parent = ?, body = json_set(body, '$.parent', json(?)) WHERE id = ?",
            params: [`F${n - 1}`, parent, `F${n}`],
          },
        ],
      });
      should(moved.ok).be.true();
    }

    // Act: a Work stage and a topic on the top task
    await rig.store.write('F1' as TaskId, async current => ({
      task: { ...(current as Task), work: { kind: 'make', stage: 'work', topic: TOPIC } },
      result: null,
    }));
    const point = await service.card('F66' as TaskId);
    const child = await find.page(FindQuerySchema.parse({ parent: 'F65' }));

    // Assert
    should(point.card.effectiveTopic).deepEqual(TOPIC);
    should(child.tasks.map(task => [task.id, task.effectiveTopic])).deepEqual([['F66', TOPIC]]);
  });

  it('should give no topic to a task whose parent chain loops, and stop', async () => {
    // Arrange: F1 ← F2 ← F1
    const { rig, service, seed } = await open();
    await seed(workTask({ topic: TOPIC }, { id: 'F1', owner: 'lead' }));
    await seed(boardTask({ id: 'F2', owner: 'lead' }));
    for (const [id, parent] of [
      ['F1', 'F2'],
      ['F2', 'F1'],
    ] as const)
      await rig.db.mutate({
        request: { caller: 'self', requestId: `loop:${id}`, digest: `loop:${id}`, result: 'null' },
        statements: [
          {
            sql: "UPDATE tasks SET parent = ?, body = json_set(body, '$.parent', json(?)) WHERE id = ?",
            params: [parent, JSON.stringify({ id: parent }), id],
          },
        ],
      });

    // Act
    const point = await service.card('F2' as TaskId);

    // Assert
    should(point.card.effectiveTopic).be.null();
  });
});

describe('a full triage and its tracked list always store', () => {
  const wide = (n: number) => ({ text: `${String(n).padStart(2, '0')}${'界'.repeat(78)}`, blocking: false });
  const assumptions = Array.from({ length: 48 }, (_, n) => wide(n));

  it('should store a partly clear triage of 48 wide-Unicode assumptions, track them and enter Discovery', async () => {
    // Arrange
    const { rig, seed } = await open();
    const stored = triage({
      clarity: clarity({ approachKnown: false }),
      discovery: ['survey'],
      assumptions,
    });
    await seed(workTask({ stage: 'triage', triage: stored }, { id: 'F1', owner: 'lead' }));

    // Act: the tracked list is triage's 48, none of them new
    const discovery = { outcome: null, assumptions: assumptions.map(each => ({ ...each, status: 'open' as const })) };
    await rig.store.write('F1' as TaskId, async current => ({
      task: { ...(current as Task), work: { ...(current as Task).work!, stage: 'discovery', discovery } },
      result: null,
    }));

    // Assert
    const back = await rig.store.get('F1' as TaskId);
    should(back?.work?.stage).equal('discovery');
    should(back?.work?.discovery?.assumptions).have.length(48);
    const row = await rig.db.read<{ body: string }>('SELECT body FROM tasks WHERE id = ?', ['F1']);
    should(row.ok && Buffer.byteLength(JSON.stringify(row.value[0]), 'utf8')).be.below(MAX_TASK_ROW_BYTES);
  });
});

describe('a project-lane relocation leaves Work tasks where they stand', () => {
  it('should move only the legacy task, and report nothing the second time', async () => {
    // Arrange: Work F1 (stage work, assignee worker: its lane is derived) and legacy F2, both with the stored lane "doing"
    const { rig, service, seed } = await open();
    await seed(workTask({ stage: 'work' }, { id: 'F1', owner: 'lead', assignee: 'worker', laneId: 'doing' }));
    await seed(boardTask({ id: 'F2', owner: 'lead', laneId: 'doing' }));

    // Act
    const first = await service.relocate(PROJECT as never, { doing: 'implement' }, undefined, owner);
    const second = await service.relocate(PROJECT as never, { doing: 'implement' }, undefined, owner);

    // Assert
    should(first).eql(['F2']);
    should(second).eql([]);
    const work = await rig.store.get('F1' as TaskId);
    should(work?.history.filter(event => event.type === 'moved')).have.length(0);
    should((await rig.store.get('F2' as TaskId))?.laneId).equal('implement');
  });
});

describe('a spec is well-formed Unicode', () => {
  it('should refuse spec text with a lone surrogate by a sentence, and store nothing', async () => {
    // Arrange
    const { rig, seed } = await open();
    const text = 'before\uD800after';

    // Act
    const parsed = WorkSpecSchema.safeParse({
      version: 1,
      bytes: new TextEncoder().encode(text).length,
      markdown: text,
    });
    const refused = await refusal(
      seed(workTask({ stage: 'spec', spec: workSpecOf({ version: 1, markdown: text }) }, { id: 'F1' })),
    );

    // Assert
    should(parsed.success).be.false();
    should(parsed.error?.issues[0]?.message).containEql('unpaired surrogate');
    should(refused).be.an.Error();
    should(refused instanceof BoardError || refused?.name === 'ZodError').be.true();
    should(await rig.store.get('F1' as TaskId)).be.undefined();
  });

  it('should keep well-formed text, emoji included, byte for byte', async () => {
    // Arrange
    const { rig, seed } = await open();
    const text = 'a 🦊 b';

    // Act
    await seed(workTask({ stage: 'spec', spec: workSpecOf({ version: 1, markdown: text }) }, { id: 'F1' }));

    // Assert
    should((await rig.store.get('F1' as TaskId))?.work?.spec?.markdown).equal(text);
  });
});

void act;
