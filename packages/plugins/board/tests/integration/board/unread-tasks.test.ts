/** What the owner has not read, on the real store and a real file: found first in its lane, kept out of the archive, and the lines of the road found over the whole story. */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { FindQuerySchema, type Task, type TaskId, UNREAD_KIND } from '../../../contract/index.ts';
import { DUE_CARDS_SQL, SqliteRetentionStore } from '../../../daemon/adapters/store/retention-db.ts';
import { LINE_AT_SQL, LINE_LIKE_SQL, StoryLines } from '../../../daemon/adapters/store/story-lines.ts';
import { UNREAD_IN_LANE_SQL, UNREAD_SQL, UnreadTasks } from '../../../daemon/adapters/store/unread-tasks.ts';
import { FindReader } from '../../../daemon/find/index.ts';
import { FindViews } from '../../../daemon/lib/board/index.ts';
import { FakeProjects, findPorts, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const AT = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const unread = (minute: number) => ({
  worldBlocks: [{ kind: UNREAD_KIND, on: null, freedBy: 'by-hand', since: AT(minute), note: 'x' }] as never,
});

const open = async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const ports = world({ store: rig.store as never, projects: new FakeProjects() });
  const views = new FindViews({ ...findPorts(ports), store: rig.store });
  const found = new UnreadTasks(rig.db);
  const find = new FindReader({
    store: rig.store,
    viewsOf: async tasks => await views.viewsOf(tasks),
    unread: async lane => await found.in(lane),
  });
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  return { rig, find, found, seed };
};

const plan = async (rig: BoardDbRig, sql: string, params: readonly unknown[]): Promise<string> => {
  const rows = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
  if (!rows.ok) throw new Error(rows.error.kind);
  return rows.value.map(row => row.detail).join(' | ');
};

describe('a task with something the owner has not read', () => {
  it('should stand on the first page of its lane however far down it is, once, and in its own place when it was read', async () => {
    const { find, found, seed } = await open();
    for (let at = 1; at <= 6; at += 1)
      await seed(workTask({ stage: 'done' }, { id: `F${String(at)}`, owner: 'lead', order: at }));
    const deep = workTask({ stage: 'done' }, { id: 'F9', owner: 'lead', order: 9, ...unread(5) });
    await seed(deep);
    await seed(workTask({ stage: 'done' }, { id: 'F8', owner: 'lead', order: 8, ...unread(3) }));
    await seed(workTask({ stage: 'built' }, { id: 'F7', owner: 'lead', ...unread(1) }));
    const pageOf = async (cursor?: string, state = 'closed') =>
      await find.page(
        FindQuerySchema.parse({
          project: PROJECT,
          lane: 'done',
          state,
          limit: 3,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
    const first = await pageOf();
    should(first.tasks.map(task => task.id)).eql(['F8', 'F9', 'F1', 'F2', 'F3']);
    should(first.tasks[0]?.badges).eql(['needs-you']);
    const second = await pageOf(first.next ?? undefined);
    should(second.tasks.map(task => task.id)).eql(['F4', 'F5', 'F6']);
    // The filters of the page hold for them as well.
    should((await pageOf(undefined, 'open')).tasks).eql([]);
    should(await found.all()).eql(['F7', 'F8', 'F9']);

    await seed({ ...deep, worldBlocks: [] });
    should((await pageOf()).tasks.map(task => task.id)).eql(['F8', 'F1', 'F2', 'F3']);
    should(await found.all()).eql(['F7', 'F8']);
  });

  it('should not be put away by its age before it was read', async () => {
    const { rig, seed } = await open();
    await seed(workTask({ stage: 'done' }, { id: 'F1', owner: 'lead' }));
    const task = workTask({ stage: 'done' }, { id: 'F2', owner: 'lead', ...unread(1) });
    await seed(task);
    const due = async () =>
      (await new SqliteRetentionStore(rig.db).dueToArchive('2999-01-01T00:00:00.000Z', 10)).map(each => each.id);
    should(await due()).eql(['F1']);
    await seed({ ...task, worldBlocks: [] });
    should(await due()).eql(['F1', 'F2']);
  });

  it('should come out of the archive when something to read is put on it, and stand on the first page of its lane', async () => {
    const { rig, find, seed } = await open();
    const task = workTask({ stage: 'done' }, { id: 'F1', owner: 'lead' });
    await seed(task);
    await new SqliteRetentionStore(rig.db).archiveCard({ id: 'F1', at: AT(9) });
    const shown = async () =>
      (await find.page(FindQuerySchema.parse({ project: PROJECT, lane: 'done', state: 'closed', limit: 3 }))).tasks.map(
        each => each.id,
      );
    should(await shown()).eql([]);
    // Any other line leaves it where it is.
    await seed({ ...task, title: 'Another title' });
    should(await shown()).eql([]);
    await seed({ ...task, ...unread(10) });
    should(await shown()).eql(['F1']);
  });

  it('should find a line of the daemon’s with any number of notes after it, from an instant on, and no line of a ferret', async () => {
    const { rig, seed } = await open();
    const note = (seq: number, text: string, actor: object = { kind: 'daemon' }) => ({
      type: 'note',
      seq,
      at: AT(seq),
      actor,
      text,
    });
    const later = Array.from({ length: 12 }, (_, at) => note(at + 6, `line ${String(at)}`));
    await seed(
      workTask(
        { stage: 'done' },
        {
          id: 'F1',
          owner: 'lead',
          history: [
            { type: 'created', seq: 1, at: AT(0), actor: { kind: 'daemon' }, laneId: 'new' },
            note(2, 'told Nova: an older thing'),
            note(3, 'told Nova: it', { kind: 'ferret', name: 'Nova', ferret: 'f1' }),
            note(4, 'told Nova: it'),
            note(5, 'told Nova: it'),
            ...later,
          ] as never,
        },
      ),
    );
    const story = new StoryLines(rig.db);
    const F1 = 'F1' as TaskId;
    should(await story.at(F1, 'told Nova: it', AT(0))).equal(Date.parse(AT(4)));
    should(await story.at(F1, 'told Nova: it', AT(5))).equal(Date.parse(AT(5)));
    should(await story.at(F1, 'told Nova: it', AT(6))).be.undefined();
    should(await story.has(F1, { begins: 'told ', ends: ': it' }, AT(0))).be.true();
    should(await story.has(F1, { begins: 'told ', ends: ': an older thing' }, AT(3))).be.false();
    should(await story.has(F1, { begins: 'told Nova', ends: '' }, AT(0))).be.true();
    should(await story.has(F1, { begins: 'asked Nova', ends: '' }, AT(0))).be.false();
    should(await story.has('F2' as TaskId, { begins: 'told ', ends: ': it' }, AT(0))).be.false();
  });

  it('should be read by an index and never by a walk over the board or its history', async () => {
    const { rig } = await open();
    for (const [sql, params, index] of [
      [UNREAD_SQL, [], 'card_links_state'],
      [UNREAD_IN_LANE_SQL, [PROJECT, 'done', 'public'], 'card_links_state'],
      [LINE_AT_SQL, ['F1', AT(0), 'x'], 'card_events'],
      [LINE_LIKE_SQL, ['F1', AT(0), 'a', 'a', 'b', 'b'], 'card_events'],
      [DUE_CARDS_SQL(false), ['closed', AT(0), 10], 'tasks_archive'],
    ] as const) {
      const steps = await plan(rig, sql, params);
      should(steps).containEql(index);
      should(steps).not.match(/\bSCAN\b/u);
    }
  });

  it('should say that a store that cannot be read is not readable, and not that nothing is there', async () => {
    const down = { read: async () => ({ ok: false, error: { kind: 'busy' } }) } as never;
    await should(new UnreadTasks(down).all()).be.rejected();
    await should(new StoryLines(down).at('F1' as TaskId, 'x', AT(0))).be.rejected();
  });
});
