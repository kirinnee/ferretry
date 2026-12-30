/**
 * THE LINE OF A TIDY-UP (the owner, 2026-12-29: "allow them to close topics, delete topics, merge ..."). A ferret that closes, deletes or joins a
 * topic or item by itself leaves ONE line in `ask_tidy` (schema.ts): who, what, why, when, until when Undo is there (30 days), and for a join
 * what moved. The row of the ask itself stays as it is read by every build (`archived`); an older build ignores this table and sees an ordinary
 * archived topic: nothing lost, nothing opened, no crash.
 *
 * A line counts only while its ask is still at the version the act made (`v`): any later write by anybody (Undo included) ends it by itself, so
 * an Undo never lands on something that changed since. The 30-day clean-up deletes a line only while it is still marked live, in the same
 * statement that deletes it, so a line Undo has just taken back is never removed.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import type { Plan } from '../store/queries.ts';

/** What the act was. A later kind is a new word here, never a new column. */
export type TidyKind = 'closed' | 'deleted' | 'joined';

/** What a ferret's act was done to. */
export type TidyWhat = 'topic' | 'item';

/** Undo is there this long, in milliseconds (30 days). */
export const TIDY_UNDO_MS = 30 * 24 * 60 * 60 * 1000;

/** The most the reason of a ferret stored on a line: it is read whole by the owner, and no word of an item or topic goes in. */
export const TIDY_WHY_MAX = 400;

/** One line as the table keeps it. */
export interface TidyRow {
  readonly id: number;
  readonly ask_id: number;
  readonly kind: TidyKind;
  readonly what: TidyWhat;
  readonly into_ask_id: number | null;
  readonly project: string | null;
  readonly by: string;
  readonly by_name: string;
  readonly why: string | null;
  readonly at: string;
  readonly until: string;
  readonly v: number;
  readonly moved_json: string | null;
  readonly undone_at: string | null;
  readonly undone_by: string | null;
}

/** What is written for one act. */
export interface TidyLine {
  readonly ask: number;
  readonly kind: TidyKind;
  readonly what: TidyWhat;
  readonly by: string;
  readonly byName: string;
  readonly why?: string;
  readonly at: string;
  /** The asks.version the act made. */
  readonly v: number;
  readonly into?: number;
  readonly project?: string;
  /** For a join: what moved, by number and kind only (never text); Undo reads it. */
  readonly moved?: unknown;
}

/** The instant Undo ends, from the instant of the act. */
export const undoUntil = (at: string): string => new Date(Date.parse(at) + TIDY_UNDO_MS).toISOString();

/** The statement that writes the line: in the SAME commit as the act itself. */
export const insertTidy = (line: TidyLine): Statement => ({
  sql: `INSERT INTO ask_tidy (ask_id, kind, what, into_ask_id, project, by, by_name, why, at, until, v, moved_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  params: [
    line.ask,
    line.kind,
    line.what,
    line.into ?? null,
    line.project ?? null,
    line.by,
    line.byName,
    line.why === undefined ? null : line.why.slice(0, TIDY_WHY_MAX),
    line.at,
    undoUntil(line.at),
    line.v,
    line.moved === undefined ? null : JSON.stringify(line.moved),
  ],
  expectChanges: 1,
});

/** The newest line of an ask that Undo can still take back: not undone, not past its day, and the ask still at the version the act made. */
export const liveLineOf = (ask: number, kind: TidyKind, version: number, now: string): Plan => ({
  sql: 'SELECT * FROM ask_tidy WHERE ask_id = ? AND kind = ? AND undone_at IS NULL AND until > ? AND v = ? ORDER BY id DESC LIMIT 1',
  params: [ask, kind, now, version],
});

/** Every line of an ask, newest first: what its own page shows. */
export const linesOf = (ask: number): Plan => ({
  sql: 'SELECT * FROM ask_tidy WHERE ask_id = ? ORDER BY id DESC LIMIT 20',
  params: [ask],
});

/** Marks a line taken back, only while it is still live (the same write as the Undo it belongs to). */
export const markUndone = (id: number, at: string, by: string): Statement => ({
  sql: 'UPDATE ask_tidy SET undone_at = ?, undone_by = ? WHERE id = ? AND undone_at IS NULL',
  params: [at, by, id],
  expectChanges: 1,
});

/** Takes back the live close or delete line of an ask that was at version `v` (an open of it): the line stays, struck. No line: nothing changes. */
export const takeLineBack = (ask: number, v: number, at: string, by: string): Statement => ({
  sql: "UPDATE ask_tidy SET undone_at = ?, undone_by = ? WHERE ask_id = ? AND v = ? AND undone_at IS NULL AND kind IN ('closed', 'deleted')",
  params: [at, by, ask, v],
});

/**
 * The 30-day clean-up of lines: only a line still marked live and past its day, looked at in the statement that deletes it. A line Undo took
 * back a moment ago has `undone_at` and is kept as the struck line the owner reads.
 */
export const sweepLines = (now: string): Statement => ({
  sql: 'DELETE FROM ask_tidy WHERE undone_at IS NULL AND until <= ?',
  params: [now],
});
