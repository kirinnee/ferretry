/**
 * The project-wide history on the real store: two projects, a topic with a child and a grandchild, a private step, the pile of
 * notes and an archived task. Newest first across tasks, keyset paging across equal instants, the topic and project filters, and
 * the plan of every statement (an index named at every step: no table is scanned).
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import {
  type ProjectHistoryScope,
  projectHistorySql,
  readProjectHistory,
} from '../../../daemon/adapters/store/project-history.ts';
import { ProjectHistoryReader } from '../../../daemon/find/project-history.ts';
import { ProjectHistoryQuerySchema } from '../../../contract/index.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { OTHER_PROJECT, PROJECT, boardTask, ferretActor } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

const lead = ferretActor('lead');
const T = (minute: number) => `2026-12-19T10:${String(minute).padStart(2, '0')}:00.000Z`;
const created = (seq: number, at: string) => ({ seq, at, actor: lead, type: 'created' as const, laneId: 'todo' });
const note = (seq: number, at: string) => ({ seq, at, actor: lead, type: 'note' as const, text: `note ${seq}` });
const moved = (seq: number, at: string) => ({
  seq,
  at,
  actor: lead,
  type: 'moved' as const,
  from: 'todo',
  to: 'doing',
  backward: false,
  reason: null,
});

interface Put {
  readonly project?: string;
  readonly title?: string;
  readonly topic?: { ferret: string; id: string };
  readonly parent?: string;
  readonly history: readonly object[];
}
const put = async (rig: BoardDbRig, id: string, spec: Put): Promise<void> => {
  const base = spec.topic === undefined ? boardTask() : workTask({ stage: 'work', topic: spec.topic });
  await rig.store.write(id as TaskId, async () => ({
    task: {
      ...base,
      id,
      projectId: spec.project ?? PROJECT,
      // A task under another is a private step unless somebody chose otherwise: these are chosen public.
      visibility: 'public',
      title: spec.title ?? `title of ${id}`,
      parent: spec.parent === undefined ? null : { id: spec.parent },
      history: spec.history,
    } as unknown as Task,
    result: null,
  }));
};
const sql = async (rig: BoardDbRig, text: string): Promise<void> => {
  const done = await rig.db.mutate({
    request: { caller: 'test', requestId: `r-${text}`, digest: 'x', result: '{}' },
    statements: [{ sql: text, params: [] }],
  });
  should(done.ok).equal(true);
};

/** Every page of the listing, newest first, by the real reader and cursor. */
const pagesOf = async (rig: BoardDbRig, input: object, limit: number) => {
  const reader = new ProjectHistoryReader({
    read: (scope, after, size) => readProjectHistory(rig.db, scope, after, size),
  });
  const pages: Awaited<ReturnType<ProjectHistoryReader['page']>>[] = [];
  let before: string | undefined;
  do {
    const page = await reader.page(
      ProjectHistoryQuerySchema.parse({ ...input, limit, ...(before === undefined ? {} : { before }) }),
    );
    pages.push(page);
    before = page.next ?? undefined;
  } while (before !== undefined && pages.length < 50);
  return pages;
};
const flat = (pages: Awaited<ReturnType<typeof pagesOf>>) =>
  pages.flatMap(page => page.entries.map(entry => `${entry.task}#${entry.event.seq}`));

describe('the project-wide history on the real store', () => {
  it('should list every public task of every project newest first, structural events only', async () => {
    const rig = await open();
    await put(rig, 'F1', { history: [created(1, T(1)), note(2, T(9)), moved(3, T(5))] });
    await put(rig, 'F2', { project: OTHER_PROJECT, history: [created(1, T(2)), note(2, T(8))] });
    const [page] = await pagesOf(rig, {}, 25);
    should(page?.entries.map(entry => `${entry.task}#${entry.event.seq}@${entry.at}`)).deepEqual([
      `F1#3@${T(5)}`,
      `F2#1@${T(2)}`,
      `F1#1@${T(1)}`,
    ]);
    should(page?.entries[0]?.title).equal('title of F1');
    should(page?.entries[0]?.event.type).equal('moved');
    should(page?.next).equal(null);
  });

  it('should leave out a private step and an archived task, and keep a dropped one', async () => {
    const rig = await open();
    await put(rig, 'F1', { history: [created(1, T(1))] });
    await put(rig, 'F2', { history: [created(1, T(2))] });
    await put(rig, 'F3', { history: [created(1, T(3))] });
    await put(rig, 'F4', { history: [created(1, T(4))] });
    await sql(rig, "UPDATE tasks SET visibility = 'private' WHERE id = 'F2'");
    await sql(rig, "UPDATE tasks SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = 'F3'");
    await sql(rig, "UPDATE tasks SET dropped = 1 WHERE id = 'F4'");
    should(flat(await pagesOf(rig, {}, 25))).deepEqual(['F4#1', 'F1#1']);
  });

  it('should page newest first with a cursor, across equal instants, each event once and none missed', async () => {
    const rig = await open();
    // Six tasks with an event at the SAME instant, and a second event each at distinct instants: a page boundary falls inside a tie.
    for (const id of ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'])
      await put(rig, id, {
        history: [
          created(1, T(1)),
          moved(2, T(30)),
          { ...moved(3, T(31)), from: 'doing', to: 'todo', backward: true, reason: 'again' },
        ],
      });
    const everything = flat(await pagesOf(rig, {}, 50));
    should(everything).have.length(18);
    for (const limit of [1, 2, 4, 7]) {
      const pages = await pagesOf(rig, {}, limit);
      should(flat(pages)).deepEqual(everything);
      should(new Set(flat(pages)).size).equal(18);
      should(pages.at(-1)?.next).equal(null);
      for (const page of pages.slice(0, -1)) should(page.entries).have.length(limit);
    }
    // Newest first, ties by task id then sequence, both newest first.
    should(everything.slice(0, 6)).deepEqual(['F6#3', 'F5#3', 'F4#3', 'F3#3', 'F2#3', 'F1#3']);
  });

  it('should list only one project’s tasks when asked, and no other', async () => {
    const rig = await open();
    await put(rig, 'F1', { history: [created(1, T(1))] });
    await put(rig, 'F2', { project: OTHER_PROJECT, history: [created(1, T(2))] });
    await put(rig, 'F3', { project: OTHER_PROJECT, history: [created(1, T(3))] });
    should(flat(await pagesOf(rig, { project: OTHER_PROJECT }, 25))).deepEqual(['F3#1', 'F2#1']);
    should(flat(await pagesOf(rig, { project: PROJECT }, 25))).deepEqual(['F1#1']);
    should(flat(await pagesOf(rig, { project: 'unfiled' }, 25))).deepEqual([]);
  });

  describe('a topic', () => {
    const seed = async (rig: BoardDbRig) => {
      await put(rig, 'F1', { topic: { ferret: 'lead', id: 'A7' }, history: [created(1, T(1)), moved(2, T(6))] });
      await put(rig, 'F2', { parent: 'F1', history: [created(1, T(2)), note(2, T(20))] });
      await put(rig, 'F3', { parent: 'F2', project: OTHER_PROJECT, history: [created(1, T(3))] });
      await put(rig, 'F4', { topic: { ferret: 'lead', id: 'A8' }, history: [created(1, T(4))] });
      await put(rig, 'F5', { history: [created(1, T(5))] });
      await put(rig, 'F6', { parent: 'F4', history: [created(1, T(7))] });
    };

    it('should be the top task that carries it and everything below it, nothing else', async () => {
      const rig = await open();
      await seed(rig);
      should(flat(await pagesOf(rig, { topic: 'A7' }, 25))).deepEqual(['F1#2', 'F3#1', 'F2#1', 'F1#1']);
      should(flat(await pagesOf(rig, { topic: '^A8' }, 25))).deepEqual(['F6#1', 'F4#1']);
      should(flat(await pagesOf(rig, { topic: 'A70' }, 25))).deepEqual([]);
    });

    it('should hold the project filter and the paging too, and still leave a private step out', async () => {
      const rig = await open();
      await seed(rig);
      should(flat(await pagesOf(rig, { topic: 'A7', project: PROJECT }, 25))).deepEqual(['F1#2', 'F2#1', 'F1#1']);
      should(flat(await pagesOf(rig, { topic: 'A7' }, 1))).deepEqual(['F1#2', 'F3#1', 'F2#1', 'F1#1']);
      await sql(rig, "UPDATE tasks SET visibility = 'private' WHERE id = 'F2'");
      await sql(rig, "UPDATE tasks SET archived_at = '2026-12-01T00:00:00.000Z' WHERE id = 'F3'");
      should(flat(await pagesOf(rig, { topic: 'A7' }, 25))).deepEqual(['F1#2', 'F1#1']);
    });

    it('should name its children by the ask id whichever ferret wrote the topic key', async () => {
      const rig = await open();
      await put(rig, 'F1', { topic: { ferret: 'some/other-ferret', id: 'A7' }, history: [created(1, T(1))] });
      should(flat(await pagesOf(rig, { topic: 'A7' }, 25))).deepEqual(['F1#1']);
    });
  });

  it('should refuse a cursor that names another listing, and one for a topic page used on the whole', async () => {
    const rig = await open();
    await put(rig, 'F1', { history: [created(1, T(1)), moved(2, T(2))] });
    const [first] = await pagesOf(rig, { project: PROJECT }, 1);
    const reader = new ProjectHistoryReader({
      read: (scope, after, size) => readProjectHistory(rig.db, scope, after, size),
    });
    let refused: unknown;
    try {
      await reader.page(ProjectHistoryQuerySchema.parse({ before: first?.next }));
    } catch (error) {
      refused = error;
    }
    should(refused).be.instanceOf(Error);
  });
});

describe('a page the database cannot give whole, or an event it cannot read', () => {
  const tooLarge = { ok: false, error: { kind: 'too-large', bytes: 300_000, cap: 262_144 } } as const;

  it('should halve a page the database says is too large, and read it again', async () => {
    const rig = await open();
    for (const id of ['F1', 'F2', 'F3', 'F4']) await put(rig, id, { history: [created(1, T(Number(id.slice(1))))] });
    const asked: string[] = [];
    let refusals = 2;
    const db = {
      page: async (text: string, params?: readonly unknown[]) => {
        asked.push(text.match(/LIMIT (\d+)/u)?.[1] ?? '');
        return refusals-- > 0 ? tooLarge : await rig.db.page(text, params);
      },
    } as unknown as Parameters<typeof readProjectHistory>[0];
    const page = await readProjectHistory(db, {}, undefined, 4);
    should(asked).deepEqual(['5', '3', '2']);
    should(page.entries.map(entry => entry.task)).deepEqual(['F4']);
    should(page.more).equal(true);
  });

  it('should refuse by the database’s own sentence when it fails some other way', async () => {
    const db = { page: async () => ({ ok: false, error: { kind: 'busy' } }) } as unknown as Parameters<
      typeof readProjectHistory
    >[0];
    let refused: { detail?: string } | undefined;
    try {
      await readProjectHistory(db, {}, undefined, 4);
    } catch (error) {
      refused = error as { detail?: string };
    }
    should(refused?.detail).equal('the board database is busy');
  });

  it('should name an event that does not parse, and not skip it', async () => {
    const rig = await open();
    await put(rig, 'F1', { history: [created(1, T(1))] });
    await sql(rig, "UPDATE card_events SET data = '{not json' WHERE card_id = 'F1'");
    let refused: { detail?: string } | undefined;
    try {
      await readProjectHistory(rig.db, {}, undefined, 4);
    } catch (error) {
      refused = error as { detail?: string };
    }
    should(refused?.detail).equal('event 1 of F1 does not parse');
  });
});

describe('the plan of every statement of the history', () => {
  const SCOPES: readonly ProjectHistoryScope[] = [
    {},
    { project: PROJECT },
    { topic: 'A7' },
    { topic: 'A7', project: PROJECT },
  ];

  it('should name an index at every step, with and without a cursor: no table is scanned', async () => {
    const rig = await open();
    await put(rig, 'F1', { topic: { ferret: 'lead', id: 'A7' }, history: [created(1, T(1))] });
    for (const scope of SCOPES) {
      for (const after of [undefined, { at: T(1), task: 'F1', seq: 1 }]) {
        const { sql: text, params } = projectHistorySql(scope, after, 26);
        const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${text}`, params as unknown[]);
        should(plan.ok).equal(true);
        const details = plan.ok ? plan.value.map(row => row.detail) : [];
        // Every step on a table names the index (or key) it walks; only the topic's own walk (`under`) is scanned.
        for (const detail of details.filter(step => /^(SCAN|SEARCH) (e|k|t|tasks|card_events)\b/u.test(step)))
          should(detail).match(/ USING (COVERING )?INDEX | USING PRIMARY KEY /u);
        should(details.join('\n')).match(
          scope.topic === undefined ? /card_events_at/u : /tasks_topic_ask[\s\S]*card_events_core/u,
        );
        if (scope.topic !== undefined) should(details.join('\n')).match(/tasks_parent/u);
      }
    }
  });
});
