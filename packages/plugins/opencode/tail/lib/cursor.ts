import { createHash } from 'node:crypto';
import { z } from 'zod';

/** At most this many rows are remembered as already read at the newest `time_updated`: a millisecond with more rows replays the rest. */
export const MAX_SEEN = 64;
/** At most this many assistant messages are kept open (not ended yet): the reader reads them by key until they end. */
export const MAX_OPEN = 16;
/** At most this many record ids are remembered as written, so a row read again does not write its record again. */
export const MAX_DONE = 128;
/** At most this many messages given up are remembered, so a row read again does not reopen one or say it a second time. */
export const MAX_LOST = 128;
/** The longest id kept BY NAME (an open message): the host's own bound on a row key. */
export const MAX_ID = 400;

/**
 * The size of the cursor is fixed by its shape, never by trimming it: every list is bounded in count and every entry in length.
 * `seen`, `done` and `lost` hold a 96-bit digest (16 base64url characters) instead of an id, so an id's length or its JSON escaping
 * never reaches them; `open` holds the real ids (the host reads those messages by key) but only PLAIN ones, which need no escaping.
 * All of it is ASCII, so characters are bytes. The worst case, with every list full and every number at its maximum:
 * fixed fields 140 + `seen` 64 x 19 + `done` 128 x 19 + `lost` 128 x 19 + `open` 16 x 403 = 12,668, under the 16,384 the runtime keeps.
 */
export const WORST_CURSOR_CHARS = 140 + MAX_SEEN * 19 + MAX_DONE * 19 + MAX_LOST * 19 + MAX_OPEN * (MAX_ID + 3);

/**
 * 96 bits of the sha256 of a text, as 16 base64url characters. Two different texts collide with a chance under 1e-20 for the few
 * hundred entries a cursor holds against the tens of thousands of rows one poll can read (about 25,000 x 320 / 2^96).
 * DECLARED GAP: a distinct row whose digest equals a held one is taken for it and suppressed (a row dropped, or a message
 * never opened). About 2^-96 per pair of texts (1.3e-29), accepted: the entries held are few and the cost of a wider digest is cursor size.
 */
export const digestOf = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest().subarray(0, 12).toString('base64url');

/** An id this cursor can keep by name: 1 to {@link MAX_ID} printable ASCII characters with no `"` and no `\`, so it is never escaped. */
export const isPlainId = (id: string): boolean => /^[\x20\x21\x23-\x5b\x5d-\x7e]{1,400}$/.test(id);

/**
 * Where the database reader stopped. A POSITION only, never harness text (the Tail runtime checks every cursor for known secrets):
 * times, digests and ids, not words.
 *
 * - `mark`: the greatest `time_updated` read. A row is rewritten in place and its `seq` does not move, so the cursor follows the time.
 * - `seen`: digests of the rows read at exactly `mark`, each of its key AND its time (the next read is `>= mark`, so they come again
 *   and are dropped).
 * - `open`: assistant messages whose row has not ended, by their real ids (plain ones only). A part can become final through its ROW
 *   without its own `time_updated` moving, so the reader reads these messages and all their parts by key until they end.
 * - `done`: digests of the record ids already written (bounded, oldest dropped first). A row read again after its id left `done` is
 *   written again under the same id and the log keeps the first one: a record id is idempotent in the log, and the LOG, not this
 *   cursor, says whether a send proof is news.
 * - `lost`: digests of the open messages given up (not plain, or the 17th open one): a row read again does not reopen one, and does
 *   not say it a second time.
 * - `usageAt` / `sessionAt`: the time of the last usage and of the last session row applied: nothing older moves them back.
 * - `turn`: the last turn state sent (`i` idle, or the `time_busy` of the turn at work).
 * - `skipped`: rows set aside because they could not be read (new rows only).
 */
export interface RowsCursor {
  readonly mark: number;
  readonly seen: readonly string[];
  readonly open: readonly string[];
  readonly done: readonly string[];
  readonly lost: readonly string[];
  readonly usageAt: number;
  readonly sessionAt: number;
  readonly turn?: 'i' | number;
  readonly skipped: number;
}

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const digest = z.string().regex(/^[A-Za-z0-9_-]{16}$/);
const plain = z.string().refine(isPlainId);
const cursorSchema = z.strictObject({
  v: z.literal(2),
  m: count,
  s: z.array(digest).max(MAX_SEEN),
  o: z.array(plain).max(MAX_OPEN),
  d: z.array(digest).max(MAX_DONE),
  x: z.array(digest).max(MAX_LOST),
  u: count.default(0),
  w: count.default(0),
  t: z.union([z.literal('i'), count]).optional(),
  k: count,
});

export const EMPTY_CURSOR: RowsCursor = {
  mark: 0,
  seen: [],
  open: [],
  done: [],
  lost: [],
  usageAt: 0,
  sessionAt: 0,
  skipped: 0,
};

export const encodeCursor = (cursor: RowsCursor): string =>
  JSON.stringify({
    v: 2,
    m: cursor.mark,
    s: cursor.seen,
    o: cursor.open,
    d: cursor.done,
    x: cursor.lost,
    u: cursor.usageAt,
    w: cursor.sessionAt,
    ...(cursor.turn === undefined ? {} : { t: cursor.turn }),
    k: cursor.skipped,
  });

/** The cursor a string holds, or `undefined` for none or one this reader did not write (it then starts afresh). */
export function decodeCursor(text: string | undefined): RowsCursor | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return undefined;
    const { m, s, o, d, x, u, w, t, k } = parsed.data;
    return {
      mark: m,
      seen: s,
      open: o,
      done: d,
      lost: x,
      usageAt: u,
      sessionAt: w,
      ...(t === undefined ? {} : { turn: t }),
      skipped: k,
    };
  } catch {
    return undefined;
  }
}

/** What the host's reader needs of a cursor to select: the `time_updated` to read from, and the messages to read by key. */
export interface ReadPlan {
  readonly mark: number;
  readonly openMessages: readonly string[];
}

/** The next read's plan; a cursor that is absent or not this reader's reads from the start. */
export function readPlan(cursor: string | undefined): ReadPlan {
  const held = decodeCursor(cursor) ?? EMPTY_CURSOR;
  return { mark: held.mark, openMessages: held.open };
}
