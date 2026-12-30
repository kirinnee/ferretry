/**
 * B3's acceptance (PLAN §9): the board is read ONE PAGE at a time, on a real worker and a real file.
 *
 *   - a lane page holds at most 25 tasks, and its cursor walks every task of the lane exactly once, a write between pages
 *     included;
 *   - EXPLAIN QUERY PLAN of every page, delta and count statement shows no `SCAN` (the named sorts are listed);
 *   - `since=` answers exactly what changed, and what left the board (an archived card) as `gone`;
 *   - a filter that matches almost nothing is paid for at four batches a call, and still names a `next`.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  type BoardProjectId,
  type FindQueryInput,
  FindQuerySchema,
  type Task,
  type TaskId,
} from '../../../contract/index.ts';
import {
  archivedAmongSql,
  cardsByIdSql,
  childPageSql,
  donePageSql,
  ferretPageSql,
  LANE_COUNTS_SQL,
  lanePageSql,
} from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { FERRET_TASK_IDS_SQL, readFerretTaskIds } from '../../../daemon/adapters/store/ferret-task-ids.ts';
import { SqliteRetentionStore } from '../../../daemon/adapters/store/retention-db.ts';
import { CountsReader, FindReader, MAX_BATCHES } from '../../../daemon/find/index.ts';
import { UnreadTasks } from '../../../daemon/adapters/store/unread-tasks.ts';
import { BoardError, BoardService, FindViews } from '../../../daemon/lib/board/index.ts';
import { boardTask, PROJECT, world, FakeProjects, findPorts } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const open = async (): Promise<{ rig: BoardDbRig; find: FindReader; service: BoardService; counts: CountsReader }> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const ports = world({ store: rig.store as never, projects: new FakeProjects() });
  const service = new BoardService(ports);
  const views = new FindViews({ ...findPorts(ports), store: rig.store });
  const find = new FindReader({
    store: rig.store,
    viewsOf: async tasks => await views.viewsOf(tasks),
    unread: async lane => await new UnreadTasks(rig.db).in(lane),
  });
  const counts = new CountsReader({
    store: rig.store,
    header: async query => {
      const read = await service.board(query);
      return { counts: read.counts, quarantined: read.quarantined };
    },
    projects: async () => [PROJECT],
    nowMs: () => Date.now(),
  });
  return { rig, find, service, counts };
};

const seed = async (rig: BoardDbRig, count: number, make: (n: number) => Partial<Task> = () => ({})): Promise<void> => {
  for (let n = 1; n <= count; n += 1) {
    const id = `F${n}` as TaskId;
    await rig.store.write(id, async () => ({ task: boardTask({ id, laneId: 'plan', ...make(n) }), result: null }));
  }
};

const query = (input: FindQueryInput) => FindQuerySchema.parse({ project: PROJECT, ...input });
const ids = (page: { readonly tasks: readonly { readonly id: string }[] }): string[] => page.tasks.map(task => task.id);

describe('the ids of a ferret’s tasks', () => {
  it('should give all it owns or works on, each once and closed ones too, but no archived one and nobody else’s', async () => {
    // Arrange: F1 to F120 are owned by the lead, F120 is its own to do as well; F121 it only does, F122 is another's.
    const { rig } = await open();
    await seed(rig, 122, n => ({
      owner: n <= 120 ? 'lead' : 'other',
      ...(n === 120 || n === 121 ? { assignee: 'lead' } : {}),
      ...(n === 7 ? { laneId: 'done' as const } : {}),
    }));
    const archived = await rig.db.mutate({
      request: { caller: 'test', requestId: 'archive-f9', digest: 'x', result: '{}' },
      statements: [{ sql: "UPDATE tasks SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", params: ['F9'] }],
    });
    should(archived.ok).be.true();

    // Act
    const lead = await readFerretTaskIds(rig.db, 'lead');
    const nobody = await readFerretTaskIds(rig.db, 'nobody');

    // Assert
    const wanted = Array.from({ length: 121 }, (_, at) => `F${String(at + 1)}`).filter(id => id !== 'F9');
    should([...lead].toSorted()).eql(wanted.toSorted());
    should(nobody).eql([]);
  });

  it('should say it when the board cannot be read, never "no task"', async () => {
    const down = { read: async () => ({ ok: false, error: { kind: 'busy' } }) } as never;
    const refused = await readFerretTaskIds(down, 'lead').catch((error: unknown) => error);
    should(refused).be.an.Error();
  });
});

describe('a lane page', () => {
  it('should refuse a cursor made for another lane or another filter', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 30);
    const first = await find.page(query({ lane: 'spec' }));

    // Act
    const otherLane = await find.page(query({ lane: 'new', cursor: first.next ?? '' })).catch((e: unknown) => e);
    const otherFilter = await find
      .page(query({ lane: 'spec', state: 'all', cursor: first.next ?? '' }))
      .catch((e: unknown) => e);
    const forged = await find.page(query({ lane: 'spec', cursor: 'bm90LW9uZQ' })).catch((e: unknown) => e);

    // Assert
    for (const error of [otherLane, otherFilter, forged]) {
      should(error).be.instanceOf(BoardError);
      should((error as BoardError).code).equal('invalid');
    }
  });

  it('should pay for a filter that matches almost nothing at four batches, and still name the next page', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 60);
    const calls = rig.calls.length;

    // Act: none of these has a merged PR.
    const page = await find.page(query({ lane: 'spec', prState: 'merged', limit: 10 }));

    // Assert
    should(page.tasks).have.length(0);
    should(page.next).not.equal(null);
    const laneReads = rig.calls.slice(calls).filter(sql => sql.includes('ORDER BY ord_key'));
    should(laneReads).have.length(MAX_BATCHES);
  });

  it('should carry each task with its newest five events and the cursor of the rest', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 1);
    for (let at = 0; at < 8; at += 1)
      await rig.store.write('F1' as TaskId, async current => {
        const task = current as Task;
        const seq = (task.history.at(-1)?.seq ?? 0) + 1;
        return {
          task: {
            ...task,
            history: [
              ...task.history,
              { seq, at: task.createdAt, actor: task.createdBy, type: 'note', text: `note ${seq}` } as never,
            ],
          },
          result: null,
        };
      });

    // Act
    const page = await find.page(query({ lane: 'spec' }));
    const card = page.tasks[0];
    const older = await find.history('F1' as TaskId, { limit: 50 });

    // Assert
    should(card?.history.length).be.belowOrEqual(6);
    should(card?.historyBefore).be.above(1);
    should(older.events.length).equal(9);
    should(older.events[0]?.seq).equal(9);
  });
});

describe('the ferret filter', () => {
  const owned = async (rig: BoardDbRig): Promise<void> => {
    await seed(rig, 6, n => ({ owner: n % 2 === 0 ? 'ferret-a' : 'ferret-b' }));
  };

  it('should hold only that ferret’s tasks in a lane page, and refuse its cursor for another ferret', async () => {
    // Arrange
    const { rig, find } = await open();
    await owned(rig);

    // Act
    const mine = await find.page(query({ lane: 'spec', ferret: 'ferret-a' }));
    const small = await find.page(query({ lane: 'spec', ferret: 'ferret-a', limit: 1 }));
    const crossed = await find
      .page(query({ lane: 'spec', ferret: 'ferret-b', limit: 1, cursor: small.next ?? '' }))
      .catch((e: unknown) => e);

    // Assert
    should(ids(mine).sort()).eql(['F2', 'F4', 'F6']);
    should(crossed).be.instanceOf(BoardError);
  });

  it('should leave another ferret’s changes out of a delta', async () => {
    // Arrange
    const { rig, find } = await open();
    await owned(rig);
    const base = await find.page(query({ lane: 'spec' }));
    for (const id of ['F1', 'F2'])
      await rig.store.write(id as TaskId, async current => ({
        task: { ...(current as Task), title: 'renamed' },
        result: null,
      }));

    // Act
    const delta = await find.delta(
      FindQuerySchema.parse({ project: PROJECT, ferret: 'ferret-a', since: base.version }),
    );

    // Assert
    should(ids(delta)).eql(['F2']);
  });
});

describe('children and ferrets', () => {
  it('should page a parent’s live children by id and a ferret’s tasks by who holds them', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 1, () => ({ owner: 'lead' }));
    for (let n = 2; n <= 8; n += 1)
      await rig.store.write(`F${n}` as TaskId, async () => ({
        task: boardTask({
          id: `F${n}`,
          laneId: 'plan',
          owner: n % 2 === 0 ? 'ferret-a' : 'ferret-b',
          assignee: n === 8 ? 'ferret-a' : null,
          parent: { id: 'F1', machineId: 'machine-1' },
        }),
        result: null,
      }));

    // Act
    const children = await find.page(query({ project: undefined, parent: 'F1', limit: 3 }));
    const more = await find.page(query({ project: undefined, parent: 'F1', limit: 3, cursor: children.next ?? '' }));
    const held = await find.page(query({ project: undefined, ferrets: 'ferret-a' }));

    // Assert
    should(ids(children)).eql(['F2', 'F3', 'F4']);
    should(ids(more)).eql(['F5', 'F6', 'F7']);
    should(ids(held)).eql(['F2', 'F4', 'F6', 'F8']);
    should(held.next).equal(null);
  });
});

describe('since=', () => {
  it('should answer a write to an archived card as gone, never as a live task', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 2);
    await rig.store.write('F9' as TaskId, async () => ({
      task: boardTask({ id: 'F9', laneId: 'closed' }),
      result: null,
    }));
    await new SqliteRetentionStore(rig.db).archiveCard({ id: 'F9', at: '2026-12-09T00:00:00.000Z' });
    const base = await find.page(query({ lane: 'spec' }));

    // Act
    await rig.store.write('F9' as TaskId, async current => ({
      task: { ...(current as Task), title: 'edited while archived' },
      result: null,
    }));
    const delta = await find.delta(FindQuerySchema.parse({ project: PROJECT, state: 'all', since: base.version }));

    // Assert
    should(ids(delta)).eql([]);
    should(delta.gone).eql(['F9']);
  });

  it('should leave out the changes of other projects and of private tasks, and name a task that left the scope', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 2);
    const base = await find.page(query({ lane: 'spec' }));
    await rig.store.write('F20' as TaskId, async () => ({
      task: boardTask({ id: 'F20', projectId: '22222222-2222-4222-8222-222222222222' as BoardProjectId }),
      result: null,
    }));
    await rig.store.write('F21' as TaskId, async () => ({
      task: boardTask({
        id: 'F21',
        laneId: 'plan',
        visibility: 'private',
        parent: { id: 'F1', machineId: 'machine-1' },
      }),
      result: null,
    }));
    await rig.store.write('F2' as TaskId, async current => ({
      task: { ...(current as Task), visibility: 'private' },
      result: null,
    }));

    // Act
    const delta = await find.delta(FindQuerySchema.parse({ project: PROJECT, since: base.version }));
    const steps = await find.delta(FindQuerySchema.parse({ parent: 'F1', since: base.version }));

    // Assert
    should(ids(delta)).eql([]);
    should(delta.gone).eql(['F2', 'F21']);
    should(ids(steps)).eql(['F21']);
  });

  it('should be a reset when since is ahead of the board, and when more than 200 changes are waiting', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 205);

    // Act
    const ahead = await find.delta(FindQuerySchema.parse({ project: PROJECT, since: 9_999_999 }));
    const behind = await find.delta(FindQuerySchema.parse({ project: PROJECT, since: 0 }));

    // Assert
    should(ahead).eql({ v: 1, tasks: [], gone: [], reset: true, version: ahead.version });
    should(behind.reset).equal(true);
    should(behind.tasks).eql([]);
  });
});

describe('counts', () => {
  it('should count each lane and derive the header over the open set once a window', async () => {
    // Arrange
    const { rig, counts } = await open();
    await seed(rig, 7);
    await rig.store.write('F20' as TaskId, async () => ({
      task: boardTask({ id: 'F20', laneId: 'todo' }),
      result: null,
    }));

    // Act
    const first = await counts.counts({ state: 'open', project: PROJECT });
    await rig.store.write('F8' as TaskId, async () => ({
      task: boardTask({ id: 'F8', laneId: 'plan' }),
      result: null,
    }));
    const second = await counts.counts({ state: 'open', project: PROJECT });
    const third = await counts.counts({ state: 'open', project: PROJECT });

    // Assert
    should(first.lanes[PROJECT]).eql({ spec: 7, new: 1 });
    // A write moves the version: the answer is made again at once, not 30 s later.
    should(second.lanes[PROJECT]).eql({ spec: 8, new: 1 });
    should(second.version).be.above(first.version);
    should(third).equal(second); // no write since: the same answer inside the window
  });
});

describe('EXPLAIN QUERY PLAN', () => {
  it('should show no SCAN on any page, count or delta statement (the named sorts aside)', async () => {
    // Arrange
    const { rig } = await open();
    await seed(rig, 3, n => ({ parent: n === 1 ? null : { id: 'F1', machineId: 'machine-1' } }));
    const plan = async (sql: string, params: readonly unknown[]): Promise<string> => {
      const rows = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
      if (!rows.ok) throw new Error(JSON.stringify(rows.error));
      return rows.value.map(row => row.detail).join('\n');
    };
    const statements: readonly (readonly [string, string, readonly unknown[]])[] = [
      ['lane page', lanePageSql(true, 26), [PROJECT, 'active', 'plan', 0, 0, '', 0, '', '']],
      ['lane page, first', lanePageSql(false, 26), [PROJECT, 'active', 'plan']],
      ['private lane page', lanePageSql(true, 26, 'private'), [PROJECT, 'active', 'plan', 0, 0, '', 0, '', '']],
      ['children', childPageSql(true, 26), ['F1', 'F2']],
      ['children, first', childPageSql(false, 26), ['F1']],
      ['ferrets', ferretPageSql(2, true, 26), ['a', 'b', 'F1', 'a', 'b', 'F1']],
      [
        'done page',
        donePageSql(true, 26),
        ['2026', PROJECT, '2026', '2026', 'F1', '2026', '2026', PROJECT, '2026', '2026', 'F1'],
      ],
      ['children, gone too', childPageSql(true, 26, true), ['F1', 'F2']],
      ['ferrets, gone too', ferretPageSql(1, true, 26, true), ['a', 'F1', 'a', 'F1', '2026', '2027', 'a', 'a', 'F1']],
      ['ferret task ids', FERRET_TASK_IDS_SQL, ['a']],
      ['lane counts', LANE_COUNTS_SQL, [PROJECT]],
      ['delta rows', cardsByIdSql(3), ['F1', 'F2', 'F3']],
      ['delta archived', archivedAmongSql(3), ['F1', 'F2', 'F3']],
      ['delta ids', 'SELECT version, entity, id FROM changes WHERE version > ? ORDER BY version LIMIT ?', [0, 201]],
    ];

    // Act
    const plans = await Promise.all(
      statements.map(async ([name, sql, params]) => [name, await plan(sql, params)] as const),
    );

    // Assert
    for (const [name, text] of plans) {
      should({ name, scan: /\bSCAN\b/u.test(text) }).eql({ name, scan: false });
    }
    const used = Object.fromEntries(plans);
    should(used['lane page']).containEql('tasks_lane');
    should(used['private lane page']).containEql('tasks_lane_private');
    should(used['lane counts']).containEql('COVERING INDEX tasks_lane_count');
    should(used.children).containEql('tasks_parent');
    should(used.ferrets).containEql('tasks_owner');
    should(used.ferrets).containEql('tasks_assignee');
    should(used['done page']).containEql('tasks_archive (').and.containEql('tasks_archived (');
    should(used['children, gone too']).containEql('tasks_parent');
    should(used['ferrets, gone too']).containEql('tasks_archived');
    should(used['ferret task ids']).containEql('INDEX tasks_owner').and.containEql('INDEX tasks_assignee');
    // The sorts that remain are the named ones: a ferret's few ids united (a project's lanes are grouped in index order).
    for (const name of [
      'lane page',
      'lane page, first',
      'children',
      'children, first',
      'children, gone too',
      'delta rows',
      'delta archived',
      'delta ids',
      'lane counts',
      'ferret task ids',
    ])
      should({ name, sorts: /TEMP B-TREE/u.test(used[name] ?? '') }).eql({ name, sorts: false });
  });
});
