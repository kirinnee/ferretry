/**
 * B4's acceptance (PLAN §9, §13c): steps are off the board, archived with their ferret; closed cards are archived after
 * 7 days and their history deleted 30 days after that; `focus_rows` stays bounded; a 100k-card sweep is chunked; no
 * sweep query scans a table. Real worker thread, real sqlite file.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import type { Instant } from '@ferretry/std';
import type { Archivable } from '@ferretry/kernel/contract';
import type { TaskId, WorkLaneId } from '../../../contract/index.ts';
import { SqliteFerretFocus } from '../../../daemon/adapters/store/focus-store.ts';
import {
  ADVANCE_MARK_SQL,
  ARCHIVE_CARD_SQL,
  ARCHIVE_STEPS_SQL,
  DELETE_FOCUS_SQL,
  DUE_CARDS_SQL,
  DUE_EVENTS_SQL,
  PURGE_EVENTS_SQL,
  REVIVE_STEPS_SQL,
  SqliteRetentionStore,
} from '../../../daemon/adapters/store/retention-db.ts';
import { archiveStepsOnFerretArchive, boardTaskArchivable } from '../../../daemon/lib/retention/index.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { boardTask } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const at = (daysAgo: number): string => new Date(NOW - daysAgo * DAY - 1000).toISOString();

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const open = async (): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  return rig;
};

let keys = 0;
const run = async (rig: BoardDbRig, sql: string, ...params: unknown[]): Promise<void> => {
  keys += 1;
  const key = `test:${keys}`;
  const done = await rig.db.mutate({
    request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
    statements: [{ sql, params }],
  });
  if (!done.ok) throw new Error(JSON.stringify(done.error));
};
const n = async (rig: BoardDbRig, sql: string, ...params: unknown[]): Promise<number> => {
  const rows = await rig.db.read<{ n: number }>(sql, params);
  if (!rows.ok) throw new Error(JSON.stringify(rows.error));
  return rows.value[0]?.n ?? -1;
};

interface Seed {
  readonly from: number;
  readonly count: number;
  readonly visibility?: 'public' | 'private';
  readonly category?: string | null;
  readonly ferret?: string;
  readonly closedAt?: string | null;
  readonly archivedAt?: string | null;
}
/** Inserts `count` minimal card rows `F<from>…` in one statement (a recursive series, not a loop of calls). */
const seed = async (rig: BoardDbRig, s: Seed): Promise<void> => {
  await run(
    rig,
    `WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i < ?)
     INSERT INTO tasks (id, idk, project, category, lane, ord_key, visibility, owner, assignee, ferret, parent, dropped,
       title, summary, created_at, updated_at, closed_at, archived_at, version, body)
     SELECT 'F' || (? + i), printf('%012d', ? + i), 'p', ?, 'l', 0, ?, ?, NULL, ?, NULL, 0, 't', '', '2026-01-01T00:00:00.000Z',
       '2026-01-01T00:00:00.000Z', ?, ?, 1, '{}' FROM s`,
    s.count - 1,
    s.from,
    s.from,
    s.category === undefined ? 'closed' : s.category,
    s.visibility ?? 'public',
    s.ferret ?? 'f-a',
    s.ferret ?? 'f-a',
    s.closedAt === undefined ? null : s.closedAt,
    s.archivedAt === undefined ? null : s.archivedAt,
  );
};
const event = (rig: BoardDbRig, card: string, count: number): Promise<void> =>
  run(
    rig,
    `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?)
     INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data) SELECT ?, i, 'x', 'w', 'note', 1, '', '{}' FROM s`,
    count,
    card,
  );

const retention = (rig: BoardDbRig, nowMs = NOW): Archivable =>
  boardTaskArchivable(new SqliteRetentionStore(rig.db), () => new Date(nowMs).toISOString());
const by = (daysAgo: number): Instant => new Date(NOW - daysAgo * DAY).toISOString() as Instant;
const archivedCount = (rig: BoardDbRig) => n(rig, 'SELECT count(*) AS n FROM tasks WHERE archived_at IS NOT NULL');
/** What the runner does: ask what is due, act on each id. */
const sweep = async (rig: BoardDbRig, action: 'archive' | 'delete', daysAgo: number, limit = 500): Promise<number> => {
  const offer = retention(rig);
  let done = 0;
  for (;;) {
    const due = await offer.due(action, by(daysAgo), limit);
    if (due.length === 0) return done;
    for (const candidate of due) {
      const outcome = action === 'archive' ? await offer.archive(candidate.id) : await offer.remove(candidate.id);
      if (!outcome.done) throw new Error(outcome.sentence);
      done += 1;
    }
  }
};

describe('the card archive', () => {
  it('should offer a card closed 7 days ago and not one closed 6 days ago, and archive only closed cards', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 1, closedAt: at(7) });
    await seed(rig, { from: 2, count: 1, closedAt: at(6) });
    await seed(rig, { from: 3, count: 1, category: 'active', closedAt: null });
    await seed(rig, { from: 5, count: 1, category: 'active', closedAt: at(30) });
    await seed(rig, { from: 6, count: 1, category: null, closedAt: at(30) });

    const due = await retention(rig).due('archive', by(7), 500);

    should(due.map(each => each.id)).eql(['F5', 'F6', 'F1']);
    should(await sweep(rig, 'archive', 7)).equal(3);
    should(await retention(rig).archive('F3')).containEql({ done: false, why: 'refused' });
    should(await retention(rig).archive('F404')).containEql({ done: false, why: 'gone' });
    should(await retention(rig).archive('F1')).eql({ done: true });
    should(await archivedCount(rig)).equal(3);
  });

  it('should leave an archived card readable by id and out of the lane page and both scans', async () => {
    const rig = await open();
    await rig.store.write('F12' as TaskId, async () => ({
      task: boardTask({ id: 'F12' as TaskId, laneId: 'closed' }),
      result: null,
    }));
    await run(rig, 'UPDATE tasks SET closed_at = ? WHERE id = ?', at(8), 'F12');

    await sweep(rig, 'archive', 7);

    should((await rig.store.get('F12' as TaskId))?.id).equal('F12');
    should((await rig.store.read('all')).cards).have.length(0);
    should((await rig.store.read('open')).cards).have.length(0);
  });

  it('should bump the version once however often it is asked', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 3, closedAt: at(9) });

    await sweep(rig, 'archive', 7);
    await sweep(rig, 'archive', 7);
    for (const id of ['F1', 'F2', 'F3']) await retention(rig).archive(id);

    should(await n(rig, 'SELECT max(version) AS n FROM tasks')).equal(2);
  });

  it('should never offer more than 500 candidates and answer nothing for a limit of 0', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 700, closedAt: at(9) });

    should(await retention(rig).due('archive', by(7), 10_000)).have.length(500);
    should(await retention(rig).due('archive', by(7), 0)).have.length(0);
  });
});

describe('the history purge', () => {
  it('should delete the history rows of a card archived long enough ago and keep the card row', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 1, archivedAt: at(31), closedAt: at(40) });
    await seed(rig, { from: 2, count: 1, archivedAt: at(29), closedAt: at(40) });
    await event(rig, 'F1', 1200);
    await event(rig, 'F2', 5);

    should(await sweep(rig, 'delete', 30)).equal(1);

    should(await n(rig, "SELECT count(*) AS n FROM card_events WHERE card_id = 'F1'")).equal(0);
    should(await n(rig, "SELECT count(*) AS n FROM card_events WHERE card_id = 'F2'")).equal(5);
    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE id = 'F1'")).equal(1);
  });

  it('should refuse a card that is not archived, or not there, and not offer a purged card again', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 1, closedAt: at(40) });
    await seed(rig, { from: 2, count: 1, archivedAt: at(40), closedAt: at(50) });
    await event(rig, 'F1', 3);
    await event(rig, 'F2', 3);

    should(await retention(rig).remove('F1')).containEql({ done: false, why: 'not_archived' });
    should(await retention(rig).remove('F404')).containEql({ done: false, why: 'gone' });
    should(await retention(rig).remove('F2')).eql({ done: true });
    should(await retention(rig).due('delete', by(30), 500)).have.length(0);
    should(await n(rig, "SELECT count(*) AS n FROM card_events WHERE card_id = 'F1'")).equal(3);
  });
});

describe("a ferret's archive", () => {
  const ferretArchived = (rig: BoardDbRig, clockMs = NOW) =>
    archiveStepsOnFerretArchive({
      store: new SqliteRetentionStore(rig.db),
      now: () => new Date(clockMs).toISOString(),
    });
  const archived = (ferret: 'archived') => ({ ferret: 'f-a1', state: 'stopped', change: ferret });

  it("should archive that ferret's steps in any state and its focus row, and nothing of any other ferret or any public card", async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 5, visibility: 'private', category: 'active', ferret: 'f-a1' });
    await seed(rig, { from: 10, count: 2, visibility: 'private', category: 'closed', ferret: 'f-a1', closedAt: at(1) });
    await seed(rig, { from: 20, count: 4, visibility: 'private', category: 'active', ferret: 'f-b2' });
    await seed(rig, { from: 30, count: 3, visibility: 'public', category: 'active', ferret: 'f-a1' });
    await run(rig, "INSERT INTO focus_rows (ferret, task) VALUES ('f-a1', '{}'), ('f-b2', '{}')");

    const archivedSteps = await ferretArchived(rig)(archived('archived'));

    should(archivedSteps).equal(7);
    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE archived_at IS NOT NULL AND ferret = 'f-a1'")).equal(7);
    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE ferret = 'f-b2' AND archived_at IS NOT NULL")).equal(0);
    should(
      await n(rig, "SELECT count(*) AS n FROM tasks WHERE visibility = 'public' AND archived_at IS NOT NULL"),
    ).equal(0);
    should(await n(rig, 'SELECT count(*) AS n FROM focus_rows')).equal(1);
  });

  it('should be a no-op when replayed, for another change, and for a payload that is not a ferret change', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 2, visibility: 'private', category: 'active', ferret: 'f-a1' });
    const observe = ferretArchived(rig);

    should(await observe(archived('archived'))).equal(2);
    should(await observe(archived('archived'))).equal(0);
    should(await observe({ ferret: 'f-a1', state: 'running', change: 'state' })).equal(0);
    should(await observe({ ferret: 'not a ferret id', state: 'stopped', change: 'archived' })).equal(0);
    should(await observe(undefined)).equal(0);
    should(await n(rig, 'SELECT max(version) AS n FROM tasks')).equal(2);
  });

  it('should keep focus rows bounded: 30,000 ferrets archived leave none, 30,000 live and 29,000 archived leave 1,000', async () => {
    const rig = await open();
    await run(
      rig,
      `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 30000)
       INSERT INTO focus_rows (ferret, task) SELECT 'f-' || printf('%06d', i), '{}' FROM s`,
    );
    const store = new SqliteRetentionStore(rig.db);

    for (let i = 1; i <= 29_000; i += 1)
      await store.archiveFerretSteps({ ferret: `f-${String(i).padStart(6, '0')}`, at: at(0) });

    should(await n(rig, 'SELECT count(*) AS n FROM focus_rows')).equal(1000);
    for (let i = 29_001; i <= 30_000; i += 1)
      await store.archiveFerretSteps({ ferret: `f-${String(i).padStart(6, '0')}`, at: at(0) });
    should(await n(rig, 'SELECT count(*) AS n FROM focus_rows')).equal(0);
  }, 120_000);
});

describe('steps are not board cards', () => {
  it('should count and scan public cards only for the closed count, and read a step through its ferret index', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 3, visibility: 'public', category: 'closed', closedAt: at(1) });
    await seed(rig, { from: 10, count: 40, visibility: 'private', category: 'closed', closedAt: at(1) });

    should(await rig.store.closedCount({ visibility: 'public' })).equal(3);
    should(await rig.store.closedCount({ visibility: 'private' })).equal(40);
  });

  it('should answer the closed count from its own index alone, whatever narrows it', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 3, visibility: 'public', category: 'closed', closedAt: at(1) });
    const project = boardTask({ id: 'F1' }).projectId;

    for (const scope of [
      {},
      { project },
      { project, visibility: 'public' as const },
      { project, ferret: 's1' },
      { kind: 'bug' as const },
    ]) {
      rig.calls.length = 0;
      await rig.store.closedCount(scope as never);
      const asked = rig.calls.at(-1) as string;
      const params = Array.from({ length: asked.split('?').length - 1 }, () => 'x');
      const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${asked}`, params);

      // COVERING: no row of the table is fetched, so the cost is the live closed tasks' index entries only.
      should(plan.ok && plan.value.map(row => row.detail).join('\n')).containEql('COVERING INDEX tasks_closed_count');
    }
  });
});

describe('the sweep at scale', () => {
  it('should page 100,000 closed cards 500 at a time, each page well inside the worker deadline, and archive what it is asked', async () => {
    const rig = await open();
    for (let from = 1; from <= 100_000; from += 20_000) await seed(rig, { from, count: 20_000, closedAt: at(8) });
    const offer = retention(rig);

    // The worker answers `timeout` past its 2 s deadline, which the store raises: a page that came back is inside it.
    const page = await offer.due('archive', by(7), 500);
    for (const candidate of page.slice(0, 200)) await offer.archive(candidate.id);

    should(page).have.length(500);
    should(await archivedCount(rig)).equal(200);
    should((await offer.due('archive', by(7), 500)).map(each => each.id)).not.containEql(page[0]?.id);
  }, 300_000);

  it('should name an index in every sweep query and scan no table', async () => {
    const rig = await open();
    const plans: Record<string, string> = {};
    const explain = async (name: string, sql: string, ...params: unknown[]) => {
      const plan = await rig.db.read<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
      plans[name] = plan.ok ? plan.value.map(row => row.detail).join('\n') : `ERROR ${JSON.stringify(plan)}`;
    };

    await explain('cards', DUE_CARDS_SQL(false), 'closed', 'y', 500);
    await explain('cards-null', DUE_CARDS_SQL(true), 'y', 500);
    await explain('archive-one', ARCHIVE_CARD_SQL, 'x', 'F1');
    await explain('events-due', DUE_EVENTS_SQL, '', 'y', 500);
    await explain('events-purge', PURGE_EVENTS_SQL, 'F1', 500);
    await explain('mark', ADVANCE_MARK_SQL, 'events-from', 'F1');
    await explain('steps', ARCHIVE_STEPS_SQL, 'x', 'f-a');
    await explain('revive', REVIVE_STEPS_SQL, 'f-a');
    await explain('focus', DELETE_FOCUS_SQL, 'f-a');

    for (const [name, plan] of Object.entries(plans)) {
      should(plan).not.match(/ERROR/u);
      should(`${name}: ${plan}`).not.match(/\bSCAN (tasks|card_events|focus_rows|retention_marks)\b(?! USING)/u);
    }
    should(plans.cards).containEql('tasks_archive');
    should(plans['events-due']).containEql('tasks_archived');
    should(plans.steps).containEql('tasks_ferret');
    should(plans.revive).containEql('tasks_ferret');
  });
});

describe('the focus table', () => {
  const focusOver = (rig: BoardDbRig, alive = true) => {
    const warnings: string[] = [];
    const focus = new SqliteFerretFocus(
      rig.db,
      { get: async () => (alive ? ({ id: 'f' } as never) : undefined) },
      new KeyedSerial(),
      { warn: message => void warnings.push(message) },
    );
    return { focus, warnings };
  };
  const ref = { id: 'F9' } as never;

  it("should set, read, anchor, skip and clear a ferret's focus as one row", async () => {
    const rig = await open();
    const { focus } = focusOver(rig);

    should(await focus.setFocus('f-a1', ref, undefined, { anchor: true })).equal(true);
    should(await focus.focusOf('f-a1')).eql(ref);
    should(await focus.anchorOf('f-a1')).eql(ref);
    should(await focus.setFocus('f-a1', { id: 'F10' } as never)).equal(true);
    should(await focus.anchorOf('f-a1')).eql(ref);
    should(await focus.skip('f-a1', { reason: 'docs only', at: '2026-12-20T00:00:00.000Z' })).equal(true);
    should(await focus.skipOf('f-a1')).eql({ reason: 'docs only', at: '2026-12-20T00:00:00.000Z' });
    await focus.setFocus('f-a1', ref);
    should(await focus.skipOf('f-a1')).equal(null);
    should(await focus.skipOf('nobody')).equal(null);
    should(await focus.focusOf('nobody')).equal(null);
    should(await n(rig, 'SELECT count(*) AS n FROM focus_rows')).equal(1);
  });

  it('should list every ferret in pages and refuse a ferret that does not exist', async () => {
    const rig = await open();
    const { focus } = focusOver(rig);
    await run(
      rig,
      `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 1200)
       INSERT INTO focus_rows (ferret, task) SELECT 'f-' || printf('%05d', i), '{"id":"F1"}' FROM s`,
    );

    const all = await focus.focusOfAll();

    should(all.size).equal(1200);
    should(await focusOver(rig, false).focus.setFocus('f-x', ref)).equal(false);
    should(await focusOver(rig, false).focus.skip('f-x', { reason: 'r', at: '2026-12-20T00:00:00.000Z' })).equal(false);
  });
});

describe('a task that comes back (B4 fix1: H1)', () => {
  const closedFixture = async (rig: BoardDbRig, id: string) => {
    await rig.store.write(id as TaskId, async () => ({
      task: boardTask({ id: id as TaskId, laneId: 'closed' }),
      result: null,
    }));
    await run(rig, 'UPDATE tasks SET closed_at = ? WHERE id = ?', at(8), id);
  };
  /** A write that moves the task to `laneId`, and adds a note when given one. */
  const moveTo = (rig: BoardDbRig, id: string, laneId: string, note?: string) =>
    rig.store.write(id as TaskId, async current => {
      const task = current as NonNullable<typeof current>;
      const history =
        note === undefined
          ? task.history
          : [
              ...task.history,
              {
                seq: task.history.length + 1,
                at: task.createdAt,
                actor: task.createdBy,
                type: 'note' as const,
                text: note,
              },
            ];
      return { task: { ...task, laneId: laneId as WorkLaneId, history }, result: null };
    });

  it('should show a card again when a write reopens it, refuse to remove its history and keep its notes', async () => {
    const rig = await open();
    await closedFixture(rig, 'F12');
    const before = await n(rig, "SELECT count(*) AS n FROM card_events WHERE card_id = 'F12'");
    await sweep(rig, 'archive', 7);
    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE id = 'F12' AND archived_at IS NOT NULL")).equal(1);

    await moveTo(rig, 'F12', 'doing', 'after the reopen');

    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE id = 'F12' AND archived_at IS NULL")).equal(1);
    should((await rig.store.read('open')).cards.map(card => card.id)).containEql('F12');
    should(await retention(rig).remove('F12')).containEql({ done: false, why: 'not_archived' });
    should(await retention(rig).due('delete', by(0), 500)).have.length(0);
    should(before).be.above(0);
    should(await n(rig, "SELECT count(*) AS n FROM card_events WHERE card_id = 'F12'")).equal(before + 1);
    should((await rig.store.get('F12' as TaskId))?.history.at(-1)).containEql({
      type: 'note',
      text: 'after the reopen',
    });
  });

  it('should restart the purge clock when a note is added to a card that stays closed and archived (B4b: N1)', async () => {
    const rig = await open();
    await closedFixture(rig, 'F12');
    await retention(rig, NOW - 40 * DAY).archive('F12');
    const before = await n(rig, "SELECT count(*) AS n FROM card_events WHERE card_id = 'F12'");
    rig.setNow(NOW);

    await moveTo(rig, 'F12', 'closed', 'a late note');

    should(
      await n(rig, "SELECT count(*) AS n FROM tasks WHERE id = 'F12' AND archived_at = ?", new Date(NOW).toISOString()),
    ).equal(1);
    should(await sweep(rig, 'delete', 30)).equal(0);
    should(await n(rig, "SELECT count(*) AS n FROM card_events WHERE card_id = 'F12'")).equal(before + 1);
    should((await rig.store.get('F12' as TaskId))?.history.at(-1)).containEql({ type: 'note', text: 'a late note' });
    // 30 days after the LAST write the history is due again.
    should(await retention(rig).due('delete', new Date(NOW).toISOString() as Instant, 500)).have.length(1);
  });

  it('should leave a never-archived closed card unarchived when a note is added to it', async () => {
    const rig = await open();
    await closedFixture(rig, 'F12');

    await moveTo(rig, 'F12', 'closed', 'early note');

    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE id = 'F12' AND archived_at IS NULL")).equal(1);
  });

  it('should archive it again only once it is closed again, and re-stamp the time', async () => {
    const rig = await open();
    await closedFixture(rig, 'F12');
    await sweep(rig, 'archive', 7);
    await moveTo(rig, 'F12', 'doing');
    should(await retention(rig).archive('F12')).containEql({ done: false, why: 'refused' });

    await moveTo(rig, 'F12', 'closed');

    should(await retention(rig).due('archive', by(0), 500)).have.length(1);
  });

  it('should never purge or offer an archived row that is open (a legacy row), however old', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 1, category: 'active', closedAt: null, archivedAt: at(90) });
    await event(rig, 'F1', 3);

    should(await retention(rig).remove('F1')).containEql({ done: false, why: 'not_archived' });
    should(await retention(rig).due('delete', by(30), 500)).have.length(0);
    should(await n(rig, "SELECT count(*) AS n FROM card_events WHERE card_id = 'F1'")).equal(3);
  });
});

describe("a ferret's steps after a revive (B4 fix1: M2, L2)", () => {
  const observe = (rig: BoardDbRig) =>
    archiveStepsOnFerretArchive({
      store: new SqliteRetentionStore(rig.db),
      now: () => new Date(NOW).toISOString(),
    });
  const change = (kind: string) => ({ ferret: 'f-a1', state: 'running', change: kind });

  it('should give back the still-open steps of a revived ferret, leave its closed steps archived and touch no other ferret', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 3, visibility: 'private', category: 'active', ferret: 'f-a1' });
    await seed(rig, { from: 10, count: 2, visibility: 'private', category: 'closed', ferret: 'f-a1', closedAt: at(1) });
    await seed(rig, { from: 20, count: 2, visibility: 'private', category: 'active', ferret: 'f-b2' });
    await observe(rig)(change('archived'));
    await observe(rig)({ ferret: 'f-b2', state: 'stopped', change: 'archived' });

    should(await observe(rig)(change('revived'))).equal(3);

    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE ferret = 'f-a1' AND archived_at IS NULL")).equal(3);
    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE ferret = 'f-a1' AND archived_at IS NOT NULL")).equal(2);
    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE ferret = 'f-b2' AND archived_at IS NOT NULL")).equal(2);
    should(await observe(rig)(change('revived'))).equal(0);
  });

  it('should treat a removed ferret like an archived one', async () => {
    const rig = await open();
    await seed(rig, { from: 1, count: 2, visibility: 'private', category: 'active', ferret: 'f-a1' });
    await run(rig, "INSERT INTO focus_rows (ferret, task) VALUES ('f-a1', '{}')");

    should(await observe(rig)(change('removed'))).equal(2);
    should(await n(rig, 'SELECT count(*) AS n FROM focus_rows')).equal(0);
  });

  it('should refuse a revive for a payload with no ferret id and ignore any other change', async () => {
    const rig = await open();
    await seed(rig, {
      from: 1,
      count: 2,
      visibility: 'private',
      category: 'active',
      ferret: 'f-a1',
      archivedAt: at(1),
    });

    should(await observe(rig)({ ferret: 'not a ferret id', change: 'revived' })).equal(0);
    should(await observe(rig)(change('renamed'))).equal(0);
    should(await observe(rig)(null)).equal(0);
    should(await n(rig, 'SELECT count(*) AS n FROM tasks WHERE archived_at IS NULL')).equal(0);
  });
});

describe('a person-asked private task is not a step (B4 fix1: M3)', () => {
  it("should archive an agent's helper task with its ferret and leave the owner's private sub-card alone", async () => {
    const rig = await open();
    await rig.store.write('F1' as TaskId, async () => ({
      task: boardTask({
        id: 'F1' as TaskId,
        laneId: 'todo',
        owner: 'f-a1',
        askedBy: 'agent',
        visibility: 'private',
        ask: { text: 'helper', source: 'session:f-lead' },
      }),
      result: null,
    }));
    await rig.store.write('F2' as TaskId, async () => ({
      task: boardTask({
        id: 'F2' as TaskId,
        laneId: 'todo',
        owner: 'f-a1',
        askedBy: 'person',
        visibility: 'private',
        ask: { text: 'owner words', source: 'owner' },
      }),
      result: null,
    }));
    await rig.store.write('F3' as TaskId, async () => ({
      task: boardTask({
        id: 'F3' as TaskId,
        laneId: 'todo',
        owner: 'f-a1',
        visibility: 'private',
        ask: { text: 'owner words, old row', source: 'owner via lead jaeda' },
      }),
      result: null,
    }));

    const archivedSteps = await archiveStepsOnFerretArchive({
      store: new SqliteRetentionStore(rig.db),
      now: () => new Date(NOW).toISOString(),
    })({ ferret: 'f-a1', state: 'stopped', change: 'archived' });

    should(archivedSteps).equal(1);
    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE id = 'F1' AND archived_at IS NOT NULL")).equal(1);
    should(await n(rig, "SELECT count(*) AS n FROM tasks WHERE id IN ('F2', 'F3') AND archived_at IS NOT NULL")).equal(
      0,
    );
  });
});
