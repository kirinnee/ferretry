/**
 * B2 fix round 1 (review rv1): the cases the first round did not have.
 *
 *   H1  a card's history is never read whole: one card with 489 × 2 KiB notes beside ten others, and the board, the open
 *       scan, the snapshot, a move and the card view all work; the child page pages the pile by bytes.
 *   M1  a retried create (the same request id) is one card and burns one id.
 *   M2  a whole-board scan pages on an index (plan checked) and its worker calls grow with the cards, not faster.
 *   M3  the frozen schema carries what B3/B4 read by (`closed_at`, `ferret`, the archive and step indexes).
 *   M4  the same watcher edge applied twice is one move.
 *   M5  a reopen / done message is an outbox row written with the move, delivered once, retried when it fails.
 *   M6  a stored request answer is small.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  CardActionRequestSchema,
  CardCreateRequestSchema,
  type PrLink,
  type Task,
  type TaskId,
} from '../../../contract/index.ts';
import { scanSql } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { BoardService, type PrUpdate } from '../../../daemon/lib/board/index.ts';
import { boardTask, FakeDone, FakeLanes, FakeReopen, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

const owner = { kind: 'owner' } as const;
const lead = { kind: 'ferret', ferret: 'lead' } as const;
const move = (to: string, reason?: string) =>
  CardActionRequestSchema.parse({ action: 'move', to, ...(reason === undefined ? {} : { reason }) });
const note = (text: string) => CardActionRequestSchema.parse({ action: 'note', text });
const create = () =>
  CardCreateRequestSchema.parse({ kind: 'feature', title: 'Retried', ask: { text: 'once', source: 'owner' } });

const count = async (rig: BoardDbRig, sql: string, ...params: unknown[]): Promise<number> => {
  const rows = await rig.db.read<{ n: number }>(sql, params);
  if (!rows.ok) throw new Error(JSON.stringify(rows.error));
  return rows.value[0]?.n ?? -1;
};

const put = async (rig: BoardDbRig, task: Task) =>
  await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));

const serviceOver = (rig: BoardDbRig, overrides: Parameters<typeof world>[0] = {}) => {
  const ports = world({ store: rig.store as never, lanes: new FakeLanes(), ...overrides });
  return { ports, service: new BoardService(ports) };
};

/** Appends `notes` 2 KiB notes to a card straight into the file (seq from 2), as a busy v4 card would have them. */
async function pile(rig: BoardDbRig, id: string, notes: number): Promise<void> {
  const answer = await rig.db.mutate(
    {
      request: { caller: 'test', requestId: `pile-${id}`, digest: 'pile', result: 'null' },
      statements: [
        {
          sql: `WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ${notes + 1})
                INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data)
                SELECT ?, i, '2026-10-30T10:00:00.000Z', 'lead', 'note', 1, '',
                       '{"seq":' || i || ',"at":"2026-10-30T10:00:00.000Z","actor":{"kind":"ferret","name":"lead","ferret":"lead"},"type":"note","text":"' || replace(hex(zeroblob(1000)), '0', 'a') || '"}'
                FROM n`,
          params: [id],
          expectChanges: notes,
        },
      ],
    },
    { deadlineMs: 30_000 },
  );
  if (!answer.ok) throw new Error(JSON.stringify(answer.error));
}

describe('H1: a busy card does not take the board down', () => {
  it('should read the board, the open scan, the snapshot, a move and the card view beside ten other cards', async () => {
    // Arrange: F1 with 489 × 2 KiB notes (the review's card), ten ordinary cards beside it.
    const rig = await open();
    await put(rig, boardTask({ id: 'F1' }));
    for (let n = 2; n <= 11; n += 1) await put(rig, boardTask({ id: `F${n}` }));
    await pile(rig, 'F1', 489);
    const { service } = serviceOver(rig);

    // Act
    const board = await service.board({ project: undefined, state: 'open', limit: 50 } as never);
    const scan = await rig.store.read('open');
    const snapshot = await service.snapshot();
    const moved = await service.act('F1', move('plan'), owner);
    const view = await service.card('F1' as TaskId);

    // Assert
    should(board.cards.map(card => card.id)).containEql('F1');
    should(board.cards).have.length(11);
    should(board.quarantined).eql([]);
    should(scan.cards).have.length(11);
    should(scan.quarantined).eql([]);
    should(snapshot.cards).have.length(11);
    should(moved.card.laneId).equal('plan');
    // The card carries its newest events and a cursor, never the pile.
    should(view.card.history.length).be.below(80);
    should(view.card.history.at(-1)?.type).equal('moved');
    should(view.card.historyBefore).be.above(1);
    should(rig.warnings).eql([]);
  });

  it('should page the whole history of that card in pages that fit their cap', async () => {
    // Arrange
    const rig = await open();
    await put(rig, boardTask({ id: 'F1' }));
    await pile(rig, 'F1', 489);

    // Act
    const seen: number[] = [];
    let before: number | undefined;
    let pages = 0;
    for (;;) {
      const page = await rig.store.cardEvents('F1' as TaskId, {
        limit: 100,
        ...(before === undefined ? {} : { before }),
      });
      pages += 1;
      seen.push(...page.events.map(event => event.seq));
      if (page.before === null) break;
      before = page.before;
    }

    // Assert: every event, newest first, each page one bounded read.
    should(seen).have.length(490);
    should(seen[0]).equal(490);
    should(seen.at(-1)).equal(1);
    should(pages).be.above(3);
  });

  it('should leave one unreadable card out of a scan instead of failing the board', async () => {
    // Arrange: a card whose stored task no longer parses sits beside a good one.
    const rig = await open();
    await put(rig, boardTask({ id: 'F1' }));
    await put(rig, boardTask({ id: 'F2' }));
    const broken = await rig.db.mutate({
      request: { caller: 'test', requestId: 'break', digest: 'd', result: 'null' },
      statements: [{ sql: "UPDATE tasks SET body = '{ not json' WHERE id = 'F2'", expectChanges: 1 }],
    });
    should(broken.ok).equal(true);

    // Act
    const scan = await rig.store.read('open');

    // Assert
    should(scan.cards.map(card => card.id)).eql(['F1']);
    should(scan.quarantined.map(card => card.id)).eql(['F2']);
  });
});

describe('M1: a retried create is one card', () => {
  it('should answer the first create to the same request id and burn no second id', async () => {
    // Arrange
    const rig = await open();
    const { service } = serviceOver(rig);

    // Act
    const first = await service.create(create(), lead, 'create-1');
    const again = await service.create(create(), lead, 'create-1');
    const next = await service.create(create(), lead, 'create-2');

    // Assert
    should(again.card.id).equal(first.card.id);
    should(await count(rig, 'SELECT count(*) AS n FROM tasks')).equal(2);
    should(next.card.id).not.equal(first.card.id);
    should(Number(next.card.id.slice(1))).equal(Number(first.card.id.slice(1)) + 1);
  });

  it('should refuse the same request id with another body', async () => {
    // Arrange
    const rig = await open();
    const { service } = serviceOver(rig);
    await service.create(create(), lead, 'create-1');

    // Act
    const error = await service
      .create(
        CardCreateRequestSchema.parse({ kind: 'feature', title: 'Other', ask: { text: 'x', source: 'owner' } }),
        lead,
        'create-1',
      )
      .catch((thrown: unknown) => thrown);

    // Assert
    should(error).be.instanceOf(Error);
    should(await count(rig, 'SELECT count(*) AS n FROM tasks')).equal(1);
  });
});

describe('M2: a whole-board scan pages on an index', () => {
  const seed = async (rig: BoardDbRig, cards: number): Promise<void> => {
    const template = boardTask({ id: 'F1' });
    const { history, ...bodyOf } = template;
    const created = JSON.stringify(history[0]);
    const answer = await rig.db.mutate(
      {
        request: { caller: 'test', requestId: `seed-${cards}`, digest: 'seed', result: 'null' },
        statements: [
          {
            sql: `WITH RECURSIVE n(i) AS (SELECT 10 UNION ALL SELECT i + 1 FROM n WHERE i < ${cards + 9})
                  INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped, title,
                                     summary, created_at, updated_at, version, body)
                  SELECT 'F' || i, 'F' || printf('%09d', i), ?, 'closed', 'closed', 2147483647, 'public', 'lead', NULL, 'lead', NULL, 0, 'seeded',
                         '', ?, ?, 1, replace(?, '"id":"F1"', '"id":"F' || i || '"')
                  FROM n`,
            params: [template.projectId, template.createdAt, template.createdAt, JSON.stringify(bodyOf)],
            expectChanges: cards,
          },
          {
            sql: `WITH RECURSIVE n(i) AS (SELECT 10 UNION ALL SELECT i + 1 FROM n WHERE i < ${cards + 9})
                  INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data)
                  SELECT 'F' || i, 1, ?, 'lead', 'created', 0, '', ? FROM n`,
            params: [template.createdAt, created],
            expectChanges: cards,
          },
        ],
      },
      { deadlineMs: 60_000 },
    );
    if (!answer.ok) throw new Error(JSON.stringify(answer.error));
  };

  it('should plan both scans on an index, with nothing to sort', async () => {
    // Arrange
    const rig = await open();
    await put(rig, boardTask({ id: 'F1' }));

    // Act
    const plans = await Promise.all(
      (['all', 'open'] as const).map(async scope => {
        const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${scanSql(scope, 25)}`, ['']);
        return plan.ok ? plan.value.map(row => row.detail).join('\n') : '';
      }),
    );

    // Assert
    should(plans[0]).containEql('tasks_idk');
    should(plans[1]).containEql('tasks_open');
    for (const plan of plans) {
      should(plan).not.match(/\bSCAN tasks\b(?! USING)/u);
      should(plan).not.containEql('TEMP B-TREE');
    }
  });

  it('should make worker calls in proportion to the cards: four times the cards, at most four times the calls', async () => {
    // Arrange
    const small = await open();
    await seed(small, 2_000);
    const big = await open();
    await seed(big, 8_000);
    small.calls.length = 0;
    big.calls.length = 0;

    // Act
    const few = await small.store.read('all');
    const many = await big.store.read('all');

    // Assert
    should(few.cards).have.length(2_000);
    should(many.cards).have.length(8_000);
    should(big.calls.length / small.calls.length).be.belowOrEqual(4.2);
  }, 120_000);
});

describe('M3: the frozen schema carries what the next PRs read by', () => {
  it('should hold closed_at, ferret and the archive, step and idk indexes', async () => {
    // Arrange
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', assignee: 'child' }));
    const { service } = serviceOver(rig);

    // Act: close it, then write it again (a note): the close instant is kept.
    await service.act('F1', move('closed'), owner);
    const closedAt = async () =>
      await rig.db.read<{ closed_at: string | null }>('SELECT closed_at FROM tasks WHERE id = ?', ['F1']);
    const first = await closedAt();
    await service.act('F1', note('after'), owner);
    const second = await closedAt();
    const ferret = await rig.db.read<{ ferret: string }>('SELECT ferret FROM tasks WHERE id = ?', ['F1']);
    const planOf = async (sql: string) => {
      const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, []);
      return plan.ok ? plan.value.map(row => row.detail).join('\n') : '';
    };

    // Assert
    should(first.ok && first.value[0]?.closed_at).be.a.String();
    should(second.ok && second.value[0]?.closed_at).equal(first.ok && first.value[0]?.closed_at);
    should(ferret.ok && ferret.value[0]?.ferret).equal('child');
    should(
      await planOf(
        "SELECT id FROM tasks WHERE category = 'closed' AND archived_at IS NULL AND closed_at < '2027' LIMIT 500",
      ),
    ).containEql('tasks_archive');
    should(await planOf("SELECT id FROM tasks WHERE ferret = 'child' AND visibility = 'private' LIMIT 500")).containEql(
      'tasks_ferret',
    );
    should(await planOf("SELECT id FROM tasks WHERE parent = 'F1' LIMIT 500")).containEql('tasks_parent');
  });
});

describe('M4: the same watcher edge twice is one move', () => {
  const pr: PrLink = {
    url: 'https://github.com/acme/widgets/pull/7',
    number: 7,
    repo: 'acme/widgets',
    state: 'unknown',
    draft: false,
    checks: 'none',
    mergedAt: null,
    mergeSha: null,
    releasedIn: null,
    polledAt: null,
  };
  const update: PrUpdate = {
    link: [],
    observed: [{ url: pr.url, state: 'open', draft: false, checks: 'pending', mergedAt: null, mergeSha: null }],
    releases: [],
    runningVersion: null,
  };

  it('should move the card once when the same update from the same read is applied twice', async () => {
    // Arrange
    const rig = await open();
    await put(
      rig,
      boardTask({
        id: 'F1',
        laneId: 'implement',
        workflow: 'quick',
        links: { prs: [pr], branch: null, commits: [], docs: [] },
      }),
    );
    let moving = 0;
    const { service } = serviceOver(rig, {
      moving: async () => {
        moving += 1;
        return { allow: true };
      },
    });

    // Act
    const first = await service.recordPullRequests('F1' as TaskId, update, 1);
    const events = await count(rig, 'SELECT count(*) AS n FROM card_events WHERE card_id = ?', 'F1');
    const again = await service.recordPullRequests('F1' as TaskId, update, 1);

    // Assert
    should(first.task?.laneId).equal('review');
    should(again.task).equal(null);
    should(moving).equal(1);
    should(await count(rig, 'SELECT count(*) AS n FROM card_events WHERE card_id = ?', 'F1')).equal(events);
    should(await count(rig, "SELECT count(*) AS n FROM requests WHERE caller = 'daemon'")).equal(1);
  });

  it('should name a daemon write with no event by the card and the version it moves from', async () => {
    // Arrange
    const rig = await open();
    await put(rig, boardTask({ id: 'F1' }));
    const { service } = serviceOver(rig);

    // Act: a trigger with no cause is the daemon's own write.
    await service.trigger('F1' as TaskId, 'work.started', { reason: 'it started' });
    const ids = await rig.db.read<{ request_id: string }>("SELECT request_id FROM requests WHERE caller = 'self'", []);

    // Assert
    should(ids.ok && ids.value.map(row => row.request_id)).containEql('write:F1:v2');
  });
});

describe('M5: what a write tells a ferret rides the outbox', () => {
  const sentBack = () => boardTask({ id: 'F1', laneId: 'merged', assignee: 'child', owner: 'lead' });

  it('should write the reopen with the move, deliver it once and forget it', async () => {
    // Arrange
    const rig = await open();
    await put(rig, sentBack());
    const reopen = new FakeReopen();
    const { service } = serviceOver(rig, { reopen });

    // Act
    await service.act('F1', move('implement', 'not good: the button is gone'), owner, undefined, 'req-reopen');
    await service.act('F1', move('implement', 'not good: the button is gone'), owner, undefined, 'req-reopen');

    // Assert
    should(reopen.notices).have.length(1);
    should(await count(rig, 'SELECT count(*) AS n FROM outbox')).equal(0);
  });

  it('should keep a failed delivery, retry it on the next drain and tell the ferret once', async () => {
    // Arrange
    const rig = await open();
    await put(rig, sentBack());
    let failing = true;
    const delivered: string[] = [];
    const reopen = {
      reopened: async (notice: { readonly task: Task; readonly seq?: number }) => {
        if (failing) throw new Error('nobody to tell');
        delivered.push(`board-reopen-${notice.task.id}-${notice.seq}`);
      },
    };
    const { service, ports } = serviceOver(rig, {
      reopen: reopen as never,
      clock: { now: () => '2020-01-01T00:00:00.000Z' },
    });

    // Act
    await service.act('F1', move('implement', 'not good: the button is gone'), owner);
    const pending = await rig.db.read<{ effect_id: string; attempts: number }>(
      'SELECT effect_id, attempts FROM outbox',
      [],
    );
    failing = false;
    const drained = await service.drainEffects();
    const after = await count(rig, 'SELECT count(*) AS n FROM outbox');

    // Assert
    should(pending.ok && pending.value.map(row => row.effect_id)).eql(['board-reopen-F1-2']);
    should(drained).equal(1);
    should(after).equal(0);
    should(delivered).eql(['board-reopen-F1-2']);
    should(ports.warnings.some(line => line.includes('could not deliver board-reopen-F1-2'))).equal(true);
  });

  it('should tell the ferret the owner closed its card, once', async () => {
    // Arrange
    const rig = await open();
    await put(rig, boardTask({ id: 'F1', laneId: 'tested', assignee: 'child' }));
    const done = new FakeDone();
    const { service } = serviceOver(rig, { done });

    // Act
    await service.act('F1', move('closed'), owner);
    await service.drainEffects();

    // Assert
    should(done.notices).have.length(1);
    should(done.notices[0]?.by).equal('owner');
    should(await count(rig, 'SELECT count(*) AS n FROM outbox')).equal(0);
  });
});

describe('M6: a stored request answer is small', () => {
  it('should store the card id and version, not the card, even on a busy card', async () => {
    // Arrange
    const rig = await open();
    await put(rig, boardTask({ id: 'F1' }));
    await pile(rig, 'F1', 200);
    const { service } = serviceOver(rig);

    // Act
    await service.act('F1', note('one more'), lead, undefined, 'req-1');
    const stored = await rig.db.read<{ result: string }>("SELECT result FROM requests WHERE request_id = 'req-1'", []);

    // Assert
    should(stored.ok && stored.value[0]?.result).equal('{"id":"F1","version":2}');
  });
});
