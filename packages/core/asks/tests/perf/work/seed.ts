import { Database } from 'bun:sqlite';
import { closeSync, fsyncSync, openSync } from 'node:fs';
import type { AskState } from '../../../contract/v2/index.ts';

/**
 * THE WORK BENCH'S BULK SEED for `asks.sqlite` (M1). The file is built by the REAL store (the worker creates the schema in an
 * empty file); this writes rows into that same schema in ONE transaction with one prepared statement, so a 100k-ask machine
 * costs seconds, not 100k API calls. Call it with the store CLOSED (no worker holds the file), then reopen the real store.
 */

export interface SeedMix {
  readonly state: AskState;
  readonly count: number;
}
const SEED_STATES: readonly SeedMix[] = [
  { state: 'open', count: 5_000 },
  { state: 'answered', count: 40_000 },
  { state: 'dismissed', count: 25_000 },
  { state: 'archived', count: 30_000 },
];
export const TOTAL_ASKS = SEED_STATES.reduce((sum, each) => sum + each.count, 0);

/** The archived-asks bench (M1b): M1's 100k with its 30k archived, plus 500,000 more archived (ids last). */
export const ARCHIVED_MIX: readonly SeedMix[] = SEED_STATES.map(each =>
  each.state === 'archived' ? { ...each, count: each.count + 500_000 } : each,
);
export const ARCHIVED_BENCH_TOTAL = ARCHIVED_MIX.reduce((sum, each) => sum + each.count, 0);

export interface SeedOptions {
  /** The state mix to write, in id order (default: M1's 100k). */
  readonly mix?: readonly SeedMix[];
  /**
   * Write an `archived` ask the way R1's sweep leaves it (`retention-db.ts`): the row stays in `asks` with its closing facts
   * (`closed_at`, the answer or the dismissal) and `version` one up, and `ask_versions` keeps EXACTLY ONE row, the last. Off,
   * an archived ask is a bare row (M1's seed, which has no version rows at all).
   */
  readonly r1Archive?: boolean;
}
const FERRETS = 2_000;
const KINDS = ['task', 'yesno', 'permission', 'choice', 'review', 'notice', 'reply', 'form', 'input'] as const;
const ABOUT = ['task', 'loop', 'ferret', 'machine'] as const;
const BASE_MS = Date.parse('2026-06-01T00:00:00.000Z');

const COLUMNS =
  'id, kind, state, title, why, recommendation, how_to_resolve, context, options_json, fields_json, urgency, waiting, snoozed_until, about_kind, about_ref, from_ferret, raised_by, raiser, raise_key, raised_at, closed_at, close_reason, answer_json, answered_by, version, summary, wording';

/** A small deterministic generator, so two runs seed the same file. */
const random = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
};

const WORDS =
  'ship the signing fix before the release branch is cut; the gate needs a decision on the retry budget and on who owns it'.split(
    ' ',
  );
const words = (next: () => number, min: number, max: number): string => {
  const target = min + Math.floor(next() * (max - min));
  let text = '';
  while (text.length < target) text += `${WORDS[Math.floor(next() * WORDS.length)]} `;
  return text.slice(0, target).trim();
};

/** The ferret an ask is from: the ids are `s<n>` of 2,000 ferrets (a plugin or the daemon raises the rest). */
const ferretOf = (n: number): string => `s${String(n % FERRETS)}`;

/** The last ask id a seed wrote (ids are 1..TOTAL_ASKS), and the id of the first ask of each state. */
export function seedAsks(
  path: string,
  options: SeedOptions = {},
): { readonly lastId: number; readonly firstIdOf: Record<AskState, number> } {
  const mix = options.mix ?? SEED_STATES;
  const r1Archive = options.r1Archive === true;
  const db = new Database(path);
  const next = random(20261211);
  const firstIdOf = {} as Record<AskState, number>;
  try {
    // The real store's worker may still be letting go of the file as the call starts.
    db.run('PRAGMA busy_timeout = 30000');
    db.run('PRAGMA synchronous = OFF');
    const insert = db.prepare(
      `INSERT INTO asks (${COLUMNS}) VALUES (${COLUMNS.split(', ')
        .map(() => '?')
        .join(', ')})`,
    );
    const insertVersion = r1Archive
      ? db.prepare('INSERT INTO ask_versions (ask_id, v, at, summary, content_json) VALUES (?, ?, ?, ?, ?)')
      : undefined;
    // ONE transaction: the WAL may peak near the file size before the checkpoint below (~7 GB at 500k archived asks); mind the disk if you raise the count.
    db.run('BEGIN');
    let id = 0;
    for (const { state, count } of mix) {
      firstIdOf[state] = id + 1;
      for (let n = 0; n < count; n += 1) {
        id += 1;
        const why = words(next, 400, 2_000);
        const title = `Ask ${String(id)}: ${words(next, 120, 220)}`;
        const raised = new Date(BASE_MS + id * 60_000).toISOString();
        const closed = state === 'open' ? null : new Date(BASE_MS + id * 60_000 + 3_600_000).toISOString();
        const about = ABOUT[id % ABOUT.length] as (typeof ABOUT)[number];
        const fromFerret = id % 7 === 0 ? null : ferretOf(id);
        // R1's archived ask kept the closing facts of the state it was archived from: 60 % were answered, 40 % dismissed.
        const closedAs = r1Archive && state === 'archived' ? (id % 5 < 3 ? 'answered' : 'dismissed') : state;
        insert.run(
          id,
          KINDS[id % KINDS.length] as string,
          state,
          title,
          why,
          null,
          null,
          null,
          null,
          null,
          id % 4,
          'owner',
          null,
          about,
          about === 'machine' ? null : about === 'ferret' ? ferretOf(id + 1) : `F${String((id % 5_000) + 1)}`,
          fromFerret,
          fromFerret === null ? 'daemon' : 'agent',
          fromFerret ?? 'plugin-a',
          null,
          raised,
          closed,
          closedAs === 'open' ? null : closedAs === 'dismissed' ? 'dismissed' : null,
          closedAs === 'answered' ? '{"choice":"yes"}' : null,
          closedAs === 'answered' ? 'owner' : null,
          // raised = 1, closed = 2, archived = 3 (the sweep adds one).
          r1Archive && state === 'archived' ? 3 : 1,
          why.replace(/\s+/gu, ' ').slice(0, 160),
          `w${String(id)}`,
        );
        // The ONE version R1 keeps: the last one the raise wrote (`insertVersion`'s content shape).
        if (insertVersion !== undefined && state === 'archived')
          insertVersion.run(
            id,
            1,
            raised,
            why.replace(/\s+/gu, ' ').slice(0, 160),
            JSON.stringify({ title, why, urgency: id % 4 }),
          );
      }
    }
    db.run('COMMIT');
    db.run(`UPDATE counters SET value = ${String(id)} WHERE name = 'ask-id'`);
    db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    return { lastId: id, firstIdOf };
  } finally {
    db.close();
    // The file is on disk before anything is timed: a multi-gigabyte seed left in the page cache is paid for by the FIRST checkpoint of
    // the first write that follows (seconds, once), which is the seed's cost and no measure of what a run does.
    const handle = openSync(path, 'r+');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  }
}
