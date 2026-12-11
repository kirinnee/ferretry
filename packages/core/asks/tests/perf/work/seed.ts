import { Database } from 'bun:sqlite';
import type { AskState } from '../../../contract/v2/index.ts';

/**
 * THE WORK BENCH'S BULK SEED for `asks.sqlite` (M1). The file is built by the REAL store (the worker creates the schema in an
 * empty file); this writes rows into that same schema in ONE transaction with one prepared statement, so a 100k-ask machine
 * costs seconds, not 100k API calls. Call it with the store CLOSED (no worker holds the file), then reopen the real store.
 */

const SEED_STATES: readonly { readonly state: AskState; readonly count: number }[] = [
  { state: 'open', count: 5_000 },
  { state: 'answered', count: 40_000 },
  { state: 'dismissed', count: 25_000 },
  { state: 'archived', count: 30_000 },
];
export const TOTAL_ASKS = SEED_STATES.reduce((sum, each) => sum + each.count, 0);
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
export function seedAsks(path: string): { readonly lastId: number; readonly firstIdOf: Record<AskState, number> } {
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
    db.run('BEGIN');
    let id = 0;
    for (const { state, count } of SEED_STATES) {
      firstIdOf[state] = id + 1;
      for (let n = 0; n < count; n += 1) {
        id += 1;
        const why = words(next, 400, 2_000);
        const title = `Ask ${String(id)}: ${words(next, 120, 220)}`;
        const raised = new Date(BASE_MS + id * 60_000).toISOString();
        const closed = state === 'open' ? null : new Date(BASE_MS + id * 60_000 + 3_600_000).toISOString();
        const about = ABOUT[id % ABOUT.length] as (typeof ABOUT)[number];
        const fromFerret = id % 7 === 0 ? null : ferretOf(id);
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
          state === 'open' ? null : state === 'dismissed' ? 'dismissed' : null,
          state === 'answered' ? '{"choice":"yes"}' : null,
          state === 'answered' ? 'owner' : null,
          1,
          why.replace(/\s+/gu, ' ').slice(0, 160),
          `w${String(id)}`,
        );
      }
    }
    db.run('COMMIT');
    db.run(`UPDATE counters SET value = ${String(id)} WHERE name = 'ask-id'`);
    db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    return { lastId: id, firstIdOf };
  } finally {
    db.close();
  }
}
