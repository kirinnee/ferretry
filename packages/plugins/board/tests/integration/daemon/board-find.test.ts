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
  ferretPageSql,
  LANE_COUNTS_SQL,
  lanePageSql,
} from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { SqliteRetentionStore } from '../../../daemon/adapters/store/retention-db.ts';
import { CountsReader, FindReader, MAX_BATCHES } from '../../../daemon/find/index.ts';
import { BoardError, BoardService, FindViews } from '../../../daemon/lib/board/index.ts';
import { boardTask, FakeLanes, PROJECT, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const open = async (): Promise<{ rig: BoardDbRig; find: FindReader; service: BoardService; counts: CountsReader }> => {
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

describe('a lane page', () => {
  it('should hold at most 25 tasks and walk every task of the lane once, a write between pages included', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 60, n => (n % 10 === 0 ? { order: n } : {}));

    // Act
    const first = await find.page(query({ lane: 'plan' }));
    // A card leaves the lane between two pages: the walk neither repeats nor skips one that stayed.
    await rig.store.write('F57' as TaskId, async current => ({
      task: { ...(current as Task), laneId: 'todo' },
      result: null,
    }));
    const second = await find.page(query({ lane: 'plan', ...(first.next === null ? {} : { cursor: first.next }) }));
    const third = await find.page(query({ lane: 'plan', ...(second.next === null ? {} : { cursor: second.next }) }));

    // Assert
    should(first.tasks).have.length(25);
    should(first.next).not.equal(null);
    should(first.category).equal('active');
    should(ids(first).slice(0, 6)).eql(['F10', 'F20', 'F30', 'F40', 'F50', 'F60']); // manual order first
    const walked = [...ids(first), ...ids(second), ...ids(third)];
    should(new Set(walked).size).equal(walked.length);
    should(walked).have.length(59);
    should(walked).not.containEql('F57');
    should(third.next).equal(null);
  });

  it('should refuse a cursor made for another lane or another filter', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 30);
    const first = await find.page(query({ lane: 'plan' }));

    // Act
    const otherLane = await find.page(query({ lane: 'todo', cursor: first.next ?? '' })).catch((e: unknown) => e);
    const otherFilter = await find
      .page(query({ lane: 'plan', state: 'all', cursor: first.next ?? '' }))
      .catch((e: unknown) => e);
    const forged = await find.page(query({ lane: 'plan', cursor: 'bm90LW9uZQ' })).catch((e: unknown) => e);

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
    const page = await find.page(query({ lane: 'plan', prState: 'merged', limit: 10 }));

    // Assert
    should(page.tasks).have.length(0);
    should(page.next).not.equal(null);
    const laneReads = rig.calls.slice(calls).filter(sql => sql.includes('ORDER BY ord_key'));
    should(laneReads).have.length(MAX_BATCHES);
  });

  it('should say a lane that does not exist is not found', async () => {
    const { find } = await open();
    const error = await find.page(query({ lane: 'nowhere' })).catch((e: unknown) => e);
    should((error as BoardError).code).equal('not-found');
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
    const page = await find.page(query({ lane: 'plan' }));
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
    const mine = await find.page(query({ lane: 'plan', ferret: 'ferret-a' }));
    const small = await find.page(query({ lane: 'plan', ferret: 'ferret-a', limit: 1 }));
    const crossed = await find
      .page(query({ lane: 'plan', ferret: 'ferret-b', limit: 1, cursor: small.next ?? '' }))
      .catch((e: unknown) => e);

    // Assert
    should(ids(mine).sort()).eql(['F2', 'F4', 'F6']);
    should(crossed).be.instanceOf(BoardError);
  });

  it('should leave another ferret’s changes out of a delta', async () => {
    // Arrange
    const { rig, find } = await open();
    await owned(rig);
    const base = await find.page(query({ lane: 'plan' }));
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
  it('should answer exactly what changed, and an archived card as gone', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 6);
    await rig.store.write('F9' as TaskId, async () => ({
      task: boardTask({ id: 'F9', laneId: 'closed' }),
      result: null,
    }));
    const base = await find.page(query({ lane: 'plan' }));

    // Act
    await rig.store.write('F2' as TaskId, async current => ({
      task: { ...(current as Task), title: 'renamed' },
      result: null,
    }));
    await rig.store.write('F3' as TaskId, async current => ({
      task: { ...(current as Task), laneId: 'todo' },
      result: null,
    }));
    await new SqliteRetentionStore(rig.db).archiveCard({ id: 'F9', at: '2026-12-09T00:00:00.000Z' });
    const delta = await find.delta(FindQuerySchema.parse({ project: PROJECT, since: base.version }));
    const quiet = await find.delta(FindQuerySchema.parse({ project: PROJECT, since: delta.version }));

    // Assert
    should(delta.reset).equal(false);
    should(ids(delta).sort()).eql(['F2', 'F3']);
    should(delta.tasks.find(task => task.id === 'F2')?.title).equal('renamed');
    should(delta.gone).eql(['F9']);
    should(delta.version).be.above(base.version);
    should(quiet).eql({ v: 1, tasks: [], gone: [], reset: false, version: delta.version });
  });

  it('should answer a write to an archived card as gone, never as a live task', async () => {
    // Arrange
    const { rig, find } = await open();
    await seed(rig, 2);
    await rig.store.write('F9' as TaskId, async () => ({
      task: boardTask({ id: 'F9', laneId: 'closed' }),
      result: null,
    }));
    await new SqliteRetentionStore(rig.db).archiveCard({ id: 'F9', at: '2026-12-09T00:00:00.000Z' });
    const base = await find.page(query({ lane: 'plan' }));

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
    const base = await find.page(query({ lane: 'plan' }));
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
    should(first.lanes[PROJECT]).eql({ plan: 7, todo: 1 });
    // A write moves the version: the answer is made again at once, not 30 s later.
    should(second.lanes[PROJECT]).eql({ plan: 8, todo: 1 });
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
    // The sorts that remain are the named ones: a ferret's few ids united (a project's lanes are grouped in index order).
    for (const name of [
      'lane page',
      'lane page, first',
      'children',
      'children, first',
      'delta rows',
      'delta archived',
      'delta ids',
      'lane counts',
    ])
      should({ name, sorts: /TEMP B-TREE/u.test(used[name] ?? '') }).eql({ name, sorts: false });
  });
});
