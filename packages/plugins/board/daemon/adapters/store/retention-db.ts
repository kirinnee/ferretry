/**
 * The board's retention SQL on `board.sqlite` (PLAN §2.2, §7, §13c). Every statement names its index, so the planner can
 * never walk the table, and every write is ONE bounded transaction on the worker:
 *
 * - due tasks: `tasks_archive (category, closed_at)`, one search per lane category, newest page merged in memory;
 * - archive one task: its primary key; a task with no `closed_at` is never archived;
 * - due history: `tasks_archived (archived_at)` from the purge mark on, then the task's own primary key bounds the delete;
 * - steps: `tasks_ferret (ferret)` (a ferret's steps), plus its focus row (`focus_rows` primary key).
 */
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import { LANE_CATEGORIES } from '../../../contract/index.ts';
import type { RetentionStore } from '../../lib/retention/index.ts';
import { UNREAD_LINK } from './card-rows.ts';
import type { BoardDb } from './lazy-db.ts';
import { refusalOf } from './sqlite-task-store.ts';

/** The mark: the `archived_at` the history purge has reached (tasks archived earlier have none left to purge). */
const EVENTS_MARK = 'events-from';

/** One the owner has not read yet stays on the board however old it is. */
export const DUE_CARDS_SQL = (nullCategory: boolean): string =>
  `SELECT id, closed_at AS at FROM tasks INDEXED BY tasks_archive
   WHERE archived_at IS NULL AND category ${nullCategory ? 'IS NULL' : '= ?'} AND closed_at <= ?
     AND NOT EXISTS (SELECT 1 FROM card_links WHERE card_id = tasks.id AND kind = '${UNREAD_LINK}')
   ORDER BY closed_at LIMIT ?`;

export const ARCHIVE_CARD_SQL =
  'UPDATE tasks SET archived_at = ?, version = version + 1 WHERE id = ? AND archived_at IS NULL AND closed_at IS NOT NULL';

export const DUE_EVENTS_SQL = `SELECT id, archived_at AS at FROM tasks INDEXED BY tasks_archived
   WHERE archived_at IS NOT NULL AND closed_at IS NOT NULL AND archived_at >= ? AND archived_at <= ?
     AND EXISTS (SELECT 1 FROM card_events WHERE card_id = tasks.id)
   ORDER BY archived_at LIMIT ?`;

/** The delete re-checks the task in the SAME transaction: only a task that is closed AND archived loses history. */
export const PURGE_EVENTS_SQL = `DELETE FROM card_events WHERE (card_id, seq) IN (SELECT card_id, seq FROM card_events
   WHERE card_id = ? AND EXISTS (SELECT 1 FROM tasks WHERE id = card_events.card_id AND closed_at IS NOT NULL AND archived_at IS NOT NULL)
   LIMIT ?)`;

export const ADVANCE_MARK_SQL = `INSERT INTO retention_marks (name, value) SELECT ?, archived_at FROM tasks WHERE id = ? AND archived_at IS NOT NULL
   ON CONFLICT (name) DO UPDATE SET value = max(value, excluded.value)`;

/**
 * A step is a PRIVATE task that no person asked for. The ask is read from the row's own body (`askedBy`, else the ask's
 * source naming the owner, as `taskAskedBy` reads it, only looser: any "owner" in the source counts, so an unsure row is
 * kept rather than archived). No column of its own.
 */
const NOT_PERSON_ASKED = `COALESCE(json_extract(body, '$.askedBy'),
     CASE WHEN lower(COALESCE(json_extract(body, '$.ask.source'), '')) LIKE '%owner%' THEN 'person' ELSE 'agent' END) <> 'person'`;

export const ARCHIVE_STEPS_SQL = `UPDATE tasks SET archived_at = ?, version = version + 1
   WHERE id IN (SELECT id FROM tasks INDEXED BY tasks_ferret WHERE ferret = ? AND visibility = 'private' AND archived_at IS NULL AND ${NOT_PERSON_ASKED})`;

/** A revive gives back a ferret's OPEN steps (closed ones stay archived; focus stays lost). */
export const REVIVE_STEPS_SQL = `UPDATE tasks SET archived_at = NULL, version = version + 1
   WHERE id IN (SELECT id FROM tasks INDEXED BY tasks_ferret WHERE ferret = ? AND visibility = 'private' AND archived_at IS NOT NULL AND closed_at IS NULL AND ${NOT_PERSON_ASKED})`;

/** The ids `ARCHIVE_STEPS_SQL` (or, `archived`, `REVIVE_STEPS_SQL`) moves: the same predicate, read first. */
const STEP_IDS_SQL = (archived: boolean): string =>
  `SELECT id FROM tasks INDEXED BY tasks_ferret WHERE ferret = ? AND visibility = 'private' AND archived_at IS ${archived ? 'NOT NULL AND closed_at IS NULL' : 'NULL'} AND ${NOT_PERSON_ASKED} LIMIT 5000`;

export const DELETE_FOCUS_SQL = 'DELETE FROM focus_rows WHERE ferret = ?';

const CATEGORIES: readonly (string | null)[] = [...LANE_CATEGORIES, null];

export class SqliteRetentionStore implements RetentionStore {
  constructor(private readonly db: BoardDb) {}

  async dueToArchive(closedBy: string, limit: number) {
    const found: { id: string; at: string }[] = [];
    for (const category of CATEGORIES) {
      const rows = await this.db.read<{ id: string; at: string }>(DUE_CARDS_SQL(category === null), [
        ...(category === null ? [] : [category]),
        closedBy,
        limit,
      ]);
      if (!rows.ok) throw refusalOf(rows.error);
      found.push(...rows.value);
    }
    return found.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).slice(0, limit);
  }

  async archiveCard(input: { readonly id: string; readonly at: string }) {
    // The tombstone mark lets a client that holds the card drop it (`GET /v1/board/find?since=`): a card that leaves the board
    // is a change like any other. A mark for a card that was already archived is harmless (the client has dropped it).
    const done = await this.mutate(
      `archive-task:${input.id}`,
      [{ sql: ARCHIVE_CARD_SQL, params: [input.at, input.id] }],
      [{ entity: 'card', id: input.id, tombstone: true }],
    );
    if (done > 0) return 'archived' as const;
    const row = await this.db.read<{ archived_at: string | null }>(
      'SELECT archived_at FROM tasks WHERE id = ? LIMIT 1',
      [input.id],
    );
    if (!row.ok) throw refusalOf(row.error);
    const found = row.value[0];
    if (found === undefined) return 'gone' as const;
    return found.archived_at === null ? ('open' as const) : ('already' as const);
  }

  async dueToDelete(archivedBy: string, limit: number) {
    const from = await this.db.read<{ value: string }>('SELECT value FROM retention_marks WHERE name = ? LIMIT 1', [
      EVENTS_MARK,
    ]);
    if (!from.ok) throw refusalOf(from.error);
    const rows = await this.db.read<{ id: string; at: string }>(DUE_EVENTS_SQL, [
      from.value[0]?.value ?? '',
      archivedBy,
      limit,
    ]);
    if (!rows.ok) throw refusalOf(rows.error);
    return rows.value;
  }

  async purgeEvents(input: { readonly id: string; readonly limit: number }) {
    const row = await this.db.read<{ archived_at: string | null; closed_at: string | null }>(
      'SELECT archived_at, closed_at FROM tasks WHERE id = ? LIMIT 1',
      [input.id],
    );
    if (!row.ok) throw refusalOf(row.error);
    const found = row.value[0];
    if (found === undefined) return 'gone' as const;
    if (found.archived_at === null || found.closed_at === null) return 'not_archived' as const;
    return await this.mutate(`purge-events:${input.id}`, [
      { sql: PURGE_EVENTS_SQL, params: [input.id, input.limit] },
      { sql: ADVANCE_MARK_SQL, params: [EVENTS_MARK, input.id] },
    ]);
  }

  async archiveFerretSteps(input: { readonly ferret: string; readonly at: string }): Promise<number> {
    return await this.mutate(
      `archive-steps:${input.ferret}`,
      [
        { sql: ARCHIVE_STEPS_SQL, params: [input.at, input.ferret] },
        { sql: DELETE_FOCUS_SQL, params: [input.ferret] },
      ],
      await this.marksOf(STEP_IDS_SQL(false), input.ferret, true),
    );
  }

  async reviveFerretSteps(input: { readonly ferret: string }): Promise<number> {
    return await this.mutate(
      `revive-steps:${input.ferret}`,
      [{ sql: REVIVE_STEPS_SQL, params: [input.ferret] }],
      await this.marksOf(STEP_IDS_SQL(true), input.ferret, false),
    );
  }

  /** The change marks of a ferret's steps the statement is about to move (one indexed read; a ferret has a few dozen). */
  private async marksOf(sql: string, ferret: string, tombstone: boolean) {
    const rows = await this.db.read<{ id: string }>(sql, [ferret]);
    if (!rows.ok) throw refusalOf(rows.error);
    return rows.value.map(row => ({ entity: 'card', id: row.id, tombstone }));
  }

  /** One transaction; its request id is unique per call (a repeated key would be answered from the log and run nothing). */
  private async mutate(
    what: string,
    statements: readonly { readonly sql: string; readonly params: readonly unknown[] }[],
    changes: readonly { readonly entity: string; readonly id: string; readonly tombstone: boolean }[] = [],
  ): Promise<number> {
    const key = `${what}:${crypto.randomUUID()}`;
    const done = await this.db.mutate({
      request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
      statements,
      ...(changes.length === 0 ? {} : { changes }),
    });
    if (!done.ok) throw refusalOf(done.error);
    return done.value.statements[0]?.changes ?? 0;
  }
}
