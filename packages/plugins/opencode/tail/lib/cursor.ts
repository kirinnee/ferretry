import { z } from 'zod';

/** At most this many rows are remembered as already read at the newest `time_updated`: a millisecond with more rows replays the rest. */
export const MAX_SEEN = 64;
/** At most this many assistant messages are kept open (not ended yet): the reader reads them by key until they end. */
export const MAX_OPEN = 16;
/** At most this many record ids are remembered as written, so a row read again does not write its record again. */
export const MAX_DONE = 128;

/**
 * Where the database reader stopped. A POSITION only, never harness text (the Tail runtime checks every cursor for known secrets):
 * ids and times, not words.
 *
 * - `mark`: the greatest `time_updated` read. A row is rewritten in place and its `seq` does not move, so the cursor follows the time.
 * - `seen`: the rows read at exactly `mark` (the next read is `>= mark`, so they come again and are dropped).
 * - `open`: assistant messages whose row has not ended. A part can become final through its ROW without its own `time_updated`
 *   moving, so the reader reads these messages and all their parts by key until they end.
 * - `done`: the record ids already written, each with the `time_updated` of the row it came from (bounded).
 * - `floor`: the newest `time_updated` of any id that left `done` (more than {@link MAX_DONE} in a window). A row at or below it was
 *   read before, so a read again of it (the host's overlap) gives no second proof and no older usage: a record id is idempotent in the log,
 *   a proof and a register value are not.
 * - `usageAt` / `sessionAt`: the time of the last usage and of the last session row applied: nothing older moves them back.
 * - `turn`: the last turn state sent (`i` idle, or the `time_busy` of the turn at work).
 * - `skipped`: rows set aside because they could not be read (new rows only).
 */
export interface RowsCursor {
  readonly mark: number;
  readonly seen: readonly (readonly [string, number])[];
  readonly open: readonly string[];
  readonly done: readonly (readonly [string, number])[];
  readonly floor: number;
  readonly usageAt: number;
  readonly sessionAt: number;
  readonly turn?: 'i' | number;
  readonly skipped: number;
}

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/**
 * The longest id the cursor holds. A row key is at most 400 characters (the host's own bound), and what is remembered of it is longer
 * than that: `m|<id>`, `p|<id>|<ordinal>`, `<id>:usage`, `<id>:<ordinal>`. So this is the bound of what the READER writes: an entry that
 * would be longer is left out by {@link bounded} (never written), so a cursor is always one this decoder reads back.
 */
export const MAX_NAME = 1_024;
const name = z.string().min(1).max(MAX_NAME);
const cursorSchema = z.strictObject({
  v: z.literal(1),
  m: count,
  s: z.array(z.tuple([name, count])).max(MAX_SEEN),
  o: z.array(name).max(MAX_OPEN),
  d: z.array(z.tuple([name, count])).max(MAX_DONE),
  f: count.default(0),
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
  floor: 0,
  usageAt: 0,
  sessionAt: 0,
  skipped: 0,
};

export const encodeCursor = (cursor: RowsCursor): string =>
  JSON.stringify({
    v: 1,
    m: cursor.mark,
    s: cursor.seen,
    o: cursor.open,
    d: cursor.done,
    f: cursor.floor,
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
    const { m, s, o, d, f, u, w, t, k } = parsed.data;
    return {
      mark: m,
      seen: s,
      open: o,
      done: d,
      floor: f,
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
