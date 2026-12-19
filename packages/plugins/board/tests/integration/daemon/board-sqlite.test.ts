/**
 * B2's acceptance (PLAN §9): the board's cards live in `board.sqlite` on a real worker thread.
 *
 *   - a move = ONE `card_events` row + ONE card update (+ one `changes` mark), in one mutation;
 *   - GET one card ≤ 50 ms at 100 000 seeded cards;
 *   - boot reads no card (nothing is loaded, nothing is held);
 *   - a retried move (same request id) answers the stored result and decides nothing twice;
 *   - a stale-version move is a conflict and writes nothing.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { CardActionRequestSchema, type Task, type TaskId } from '../../../contract/index.ts';
import { lanePageSql } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { BoardError, BoardService, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { boardTask, FakeLanes, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (home?: string): Promise<BoardDbRig> => {
  const rig = await boardDbRig(home);
  rigs.push(rig);
  return rig;
};

const owner = { kind: 'owner' } as const;
const move = (to: string) => CardActionRequestSchema.parse({ action: 'move', to });

const count = async (rig: BoardDbRig, sql: string, ...params: unknown[]): Promise<number> => {
  const rows = await rig.db.read<{ n: number }>(sql, params);
  if (!rows.ok) throw new Error(JSON.stringify(rows.error));
  return rows.value[0]?.n ?? -1;
};
const events = (rig: BoardDbRig, id = 'F1') =>
  count(rig, 'SELECT count(*) AS n FROM card_events WHERE card_id = ?', id);
const marks = (rig: BoardDbRig) => count(rig, 'SELECT count(*) AS n FROM changes');
const version = (rig: BoardDbRig, id = 'F1') => count(rig, 'SELECT version AS n FROM tasks WHERE id = ?', id);

/** A service over the real store, holding one card `F1` in Todo. */
async function serviceOver(rig: BoardDbRig, overrides: Parameters<typeof world>[0] = {}) {
  const ports = world({ store: rig.store as never, lanes: new FakeLanes(), ...overrides });
  await rig.store.write('F1' as TaskId, async () => ({ task: boardTask(), result: null }));
  return { ports, service: new BoardService(ports) };
}

describe('a move on board.sqlite', () => {
  it('should write one event row and one card update, in one mutation', async () => {
    // Arrange
    const rig = await open();
    const { service } = await serviceOver(rig);
    const before = { events: await events(rig), version: await version(rig), marks: await marks(rig) };
    rig.calls.length = 0;

    // Act
    const response = await service.act('F1', move('plan'), owner);

    // Assert
    should(response.card.laneId).equal('plan');
    should(await events(rig)).equal(before.events + 1);
    should(await version(rig)).equal(before.version + 1);
    should(await marks(rig)).equal(before.marks + 1);
    const mutations = rig.calls.filter(sql => sql.includes('UPDATE tasks'));
    should(mutations).have.length(1);
    should(mutations[0]?.match(/INSERT INTO card_events/gu)).have.length(1);
    should(mutations[0]).not.containEql('card_links');
  });

  it('should keep the card row free of its history and the history in order', async () => {
    // Arrange
    const rig = await open();
    const { service } = await serviceOver(rig);

    // Act
    await service.act('F1', move('plan'), owner);
    const stored = await rig.store.get('F1' as TaskId);
    const body = await rig.db.read<{ body: string }>('SELECT body FROM tasks WHERE id = ?', ['F1']);

    // Assert
    should(stored?.history.map(event => event.seq)).eql([1, 2]);
    should(body.ok && JSON.parse(body.value[0]?.body ?? '{}')).not.have.property('history');
  });
});

describe('exactly once', () => {
  it('should answer a retried move from the first write and decide nothing twice', async () => {
    // Arrange
    const rig = await open();
    let moving = 0;
    const { ports, service } = await serviceOver(rig, {
      moving: async () => {
        moving += 1;
        return { allow: true };
      },
    });
    await service.act('F1', move('plan'), owner, undefined, 'req-1');
    const written = { events: await events(rig), version: await version(rig), marks: await marks(rig) };

    // Act
    const again = await service.act('F1', move('plan'), owner, undefined, 'req-1');

    // Assert
    should(again.card.laneId).equal('plan');
    should(moving).equal(1);
    should({ events: await events(rig), version: await version(rig), marks: await marks(rig) }).eql(written);
    should(ports.changes.events).have.length(1);
  });

  it('should refuse the same request id with another body', async () => {
    // Arrange
    const rig = await open();
    const { service } = await serviceOver(rig);
    await service.act('F1', move('plan'), owner, undefined, 'req-1');

    // Act
    const error = await service.act('F1', move('todo'), owner, undefined, 'req-1').catch((thrown: unknown) => thrown);

    // Assert
    should(error).be.instanceOf(BoardError);
    should((error as BoardError).code).equal('invalid');
    should((await rig.store.get('F1' as TaskId))?.laneId).equal('plan');
  });

  it('should scope a request id to the caller who sent it', async () => {
    // Arrange
    const rig = await open();
    const { service } = await serviceOver(rig);
    await service.act('F1', move('plan'), owner, undefined, 'req-1');

    // Act: another caller's "req-1" is a different request, not a replay.
    const answer = await service
      .act('F1', move('todo'), { kind: 'daemon' }, undefined, 'req-1')
      .catch((e: unknown) => e);

    // Assert
    should(answer).not.be.instanceOf(BoardUnavailableError);
    should(await events(rig)).be.aboveOrEqual(2);
  });
});

describe('a stale write', () => {
  it('should be a conflict and write nothing', async () => {
    // Arrange
    const rig = await open();
    await serviceOver(rig);
    const before = { events: await events(rig), version: await version(rig), marks: await marks(rig) };

    // Act: someone else bumps the card between this write's read and its commit.
    const error = await rig.store
      .write('F1' as TaskId, async current => {
        await rig.db.mutate({
          request: { caller: 'other', requestId: 'sneaky', digest: 'd', result: 'null' },
          statements: [
            { sql: 'UPDATE tasks SET version = version + 1 WHERE id = ?', params: ['F1'], expectChanges: 1 },
          ],
        });
        const task = current as Task;
        const moved = {
          ...task,
          laneId: 'plan',
          history: [
            ...task.history,
            {
              seq: 2,
              at: task.createdAt,
              actor: task.createdBy,
              type: 'moved',
              from: 'todo',
              to: 'plan',
              backward: false,
              reason: null,
            },
          ],
        } as Task;
        return { task: moved, result: null };
      })
      .catch((thrown: unknown) => thrown);

    // Assert
    should(error).be.instanceOf(BoardError);
    should((error as BoardError).code).equal('version-conflict');
    should(await events(rig)).equal(before.events);
    should(await version(rig)).equal(before.version + 1);
    should(await marks(rig)).equal(before.marks);
    should((await rig.store.get('F1' as TaskId))?.laneId).equal('todo');
  });
});

describe('boot', () => {
  it('should read no card, and hold none', async () => {
    // Arrange: a board with cards on disk.
    const first = await open();
    await serviceOver(first);

    // Act: a daemon starts over the same file, builds the store and the service.
    const next = first.reopen();
    const quiet = await open(first.home);
    new BoardService(world({ store: quiet.store as never }));
    void next;

    // Assert: nothing reached the database: no worker was even started, and no card was read.
    should(quiet.calls).eql([]);
    should(await quiet.store.get('F1' as TaskId)).have.property('id', 'F1');
    should(quiet.calls.filter(sql => /FROM tasks\b/u.test(sql) && !/WHERE id/u.test(sql))).eql([]);
  });

  it('should carry on above the ids it issued, never reusing one', async () => {
    // Arrange
    const rig = await open();
    should(await rig.store.allocateId('feature')).equal('F1');
    should(await rig.store.allocateId('feature')).equal('F2');
    should(await rig.store.allocateId('bug')).equal('B1');

    // Act
    const again = await open(rig.home);

    // Assert
    should(await again.store.allocateId('feature')).equal('F3');
  });
});

describe('reads', () => {
  it('should refuse to overwrite, and report, a card that no longer parses', async () => {
    // Arrange
    const rig = await open();
    await serviceOver(rig);
    await rig.db.mutate({
      request: { caller: 'test', requestId: 'break', digest: 'd', result: 'null' },
      statements: [{ sql: "UPDATE tasks SET body = '{ not json' WHERE id = 'F1'", expectChanges: 1 }],
    });

    // Act
    const snapshot = await rig.store.read();
    const error = await rig.store
      .write('F1' as TaskId, async () => ({ task: boardTask(), result: null }))
      .catch((thrown: unknown) => thrown);

    // Assert
    should(snapshot.cards).eql([]);
    should(snapshot.quarantined.map(each => each.id)).eql(['F1']);
    should(error).be.instanceOf(BoardUnavailableError);
  });

  it('should scan the open cards only, in pages', async () => {
    // Arrange: 60 open cards and 7 closed ones.
    const rig = await open();
    for (let n = 1; n <= 67; n += 1)
      await rig.store.write(`F${n}` as TaskId, async () => ({
        task: boardTask({
          id: `F${n}`,
          laneId: n > 60 ? 'closed' : 'todo',
          history: [
            {
              seq: 1,
              at: '2026-12-09T00:00:00.000Z',
              actor: boardTask().createdBy,
              type: 'created',
              laneId: n > 60 ? 'closed' : 'todo',
            },
          ],
        }),
        result: null,
      }));

    // Act
    const open$ = await rig.store.read('open');
    const all = await rig.store.read();

    // Assert
    should(open$.cards).have.length(60);
    should(all.cards).have.length(67);
    should(open$.cards[9]?.id).equal('F10'); // board order, not text order
  });

  it('should give a card its neighbourhood: ancestors, live descendants, dependencies and dependents', async () => {
    // Arrange
    const rig = await open();
    const put = (task: Task) => rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
    await put(boardTask({ id: 'F1' }));
    await put(boardTask({ id: 'F2', parent: { id: 'F1' } }));
    await put(boardTask({ id: 'F3', parent: { id: 'F2' } }));
    await put(boardTask({ id: 'F4', dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }));
    await put(boardTask({ id: 'F5', dependsOn: [{ task: { id: 'F9' }, until: 'shipped' }] }));
    await put(boardTask({ id: 'F9' }));
    await put(boardTask({ id: 'F8' }));

    // Act
    const around = (await rig.store.neighbourhood('F2' as TaskId)).map(task => task.id).sort();

    // Assert
    should(around).eql(['F1', 'F2', 'F3', 'F4']);
  });

  it('should page a lane from its index with no table scan', async () => {
    // Arrange
    const rig = await open();
    for (let n = 1; n <= 30; n += 1)
      await rig.store.write(`F${n}` as TaskId, async () => ({
        task: boardTask({
          id: `F${n}`,
          visibility: 'public',
          order: n % 2 === 0 ? n : null,
          history: [
            {
              seq: 1,
              at: `2026-12-09T00:${String(n).padStart(2, '0')}:00.000Z`,
              actor: boardTask().createdBy,
              type: 'created',
              laneId: 'todo',
            },
          ],
        }),
        result: null,
      }));
    const lane = { project: boardTask().projectId, category: 'backlog', lane: 'todo' } as const;

    // Act
    const first = await rig.store.lanePage(lane, { limit: 25 });
    const second = await rig.store.lanePage(lane, { limit: 25, ...(first.next === null ? {} : { after: first.next }) });
    const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${lanePageSql(true, 26)}`, [
      lane.project,
      lane.category,
      lane.lane,
      0,
      0,
      '',
      0,
      '',
      '',
    ]);

    // Assert
    should(first.cards).have.length(25);
    should(first.next).not.equal(null);
    should(second.cards).have.length(5);
    should(second.next).equal(null);
    should(first.cards.slice(0, 3).map(task => task.id)).eql(['F2', 'F4', 'F6']); // manual order first
    should([...first.cards, ...second.cards].map(task => task.id)).have.length(30);
    should(plan.ok && plan.value.map(row => row.detail).join('\n')).containEql('tasks_lane');
    should(plan.ok && plan.value.some(row => /\bSCAN\b/u.test(row.detail))).equal(false);
  });

  it('should page a card’s events newest first', async () => {
    // Arrange
    const rig = await open();
    const { service } = await serviceOver(rig);
    await service.act('F1', move('plan'), owner);
    await service.act('F1', move('todo'), { kind: 'owner' } as never).catch(() => undefined);

    // Act
    const newest = await rig.store.cardEvents('F1' as TaskId, { limit: 1 });
    const older = await rig.store.cardEvents('F1' as TaskId, { limit: 5, before: newest.events[0]?.seq ?? 0 });

    // Assert
    should(newest.events[0]?.seq).be.above(older.events[0]?.seq ?? 0);
    should(older.events.at(-1)?.type).equal('created');
  });
});

describe('at 100 000 cards', () => {
  it('should answer one card in 50 ms or less', async () => {
    // Arrange: one real card, one parent with children, and 100 000 closed ones behind them.
    const rig = await open();
    const { service } = await serviceOver(rig);
    const put = (task: Task) => rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
    await put(boardTask({ id: 'F2', parent: { id: 'F1' } }));
    await put(boardTask({ id: 'F3', parent: { id: 'F1' } }));
    const template = boardTask({ id: 'F1', laneId: 'closed' });
    const { history, ...bodyOf } = template;
    const created = JSON.stringify(history[0]);
    const seeded = await rig.db.mutate(
      {
        request: { caller: 'test', requestId: 'seed', digest: 'seed', result: 'null' },
        statements: [
          {
            sql: `WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i + 1 FROM n WHERE i < 100100)
                  INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title,
                                     summary, created_at, updated_at, archived_at, version, body)
                  SELECT 'F' || i, 'F' || printf('%09d', i), ?, 'closed', 'closed', 2147483647, 'private', 'lead', NULL, 'lead', NULL, 0, 'seeded',
                         '', ?, ?, ?, 1, replace(?, '"id":"F1"', '"id":"F' || i || '"')
                  FROM n`,
            params: [
              template.projectId,
              template.createdAt,
              template.createdAt,
              template.createdAt,
              JSON.stringify(bodyOf),
            ],
            expectChanges: 100_001,
          },
          {
            sql: `WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i + 1 FROM n WHERE i < 100100)
                  INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data)
                  SELECT 'F' || i, 1, ?, 'lead', 'created', 0, '', ? FROM n`,
            params: [template.createdAt, created],
            expectChanges: 100_001,
          },
        ],
      },
      { deadlineMs: 120_000 },
    );
    should(seeded.ok).equal(true);
    should(await count(rig, 'SELECT count(*) AS n FROM tasks')).be.aboveOrEqual(100_000);
    await service.card('F1' as TaskId); // the worker and the lane sets are warm

    // Act
    const times: number[] = [];
    for (let run = 0; run < 40; run += 1) {
      const started = performance.now();
      const response = await service.card(run % 2 === 0 ? ('F1' as TaskId) : ('F5000' as TaskId));
      times.push(performance.now() - started);
      should(response.card.id).equal(run % 2 === 0 ? 'F1' : 'F5000');
    }
    times.sort((left, right) => left - right);
    const p95 = times[Math.floor(times.length * 0.95)] ?? Number.POSITIVE_INFINITY;
    console.log(
      `GET one card at 100k: p50 ${times[20]?.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${times.at(-1)?.toFixed(1)} ms`,
    );

    // Assert
    should(p95).be.below(50);
    should((await service.card('F1' as TaskId)).card.rollup.children).equal(2);
  }, 180_000);
});
