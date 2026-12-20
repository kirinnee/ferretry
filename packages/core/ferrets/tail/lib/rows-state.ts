/**
 * WHAT THE ROWS TAP KEEPS BETWEEN LOOKS, saved in the tail's own checkpoint beside the translator's cursor and never inside it:
 * the translator's cursor says what the HARNESS's events have been taken; this says where the HOST's read of the database is.
 * Ids and times only, never words (the runtime checks the saved envelope against the masks like any cursor).
 *
 * - `scan`: the exact continuation key of each timed table, the last row the forward read took (see `daemon/lib/tail-rows/read.ts`).
 * - `db` and `session`: which database object (device, inode and, where the host reports a creation time, the birth-based generation, as the
 *   host's descriptor walk proved it: a database recreated under the same inode is another one) and which session the position
 *   belongs to. A read that finds another of either does not go on from this position: it starts the new one from its first row and
 *   says so with a gap row.
 * - `incident`: how many incidents (a source that could not be read, a source that was replaced) this one has had. It only goes up:
 *   the gap row of an incident has an id of its own because the number is in it.
 * - `open`: the target (session and file) whose latest incident has been said in the log and which no read has worked on since, so a look
 *   that fails again on THAT target says nothing more. Another target's incident never stands in for it: its own gap is its own.
 */
import { z } from 'zod';
import type { Scan } from '../../daemon/lib/tail-rows/read.ts';

const key = z
  .array(z.union([z.string().max(400), z.number().finite()]))
  .min(1)
  .max(8);
const schema = z.strictObject({
  v: z.literal(1),
  m: key.optional(),
  p: key.optional(),
  i: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  o: z.string().max(1024).optional(),
  d: z.string().max(128).optional(),
  s: z.string().max(400).optional(),
});

export interface ReaderState {
  readonly scan: Scan;
  readonly incident: number;
  readonly open?: string | undefined;
  /** The object the position was taken on; `undefined` before the first read of a database. */
  readonly db?: string;
  readonly session?: string;
}

export const EMPTY_READER: ReaderState = { scan: {}, incident: 0 };

export const encodeReader = (state: ReaderState): string =>
  JSON.stringify({
    v: 1,
    ...(state.scan.messages === undefined ? {} : { m: state.scan.messages }),
    ...(state.scan.parts === undefined ? {} : { p: state.scan.parts }),
    i: state.incident,
    ...(state.open === undefined ? {} : { o: state.open }),
    ...(state.db === undefined ? {} : { d: state.db }),
    ...(state.session === undefined ? {} : { s: state.session }),
  });

/** The state a string holds, or an empty one for none or one this reader did not write (the read then starts from the first row). */
export function decodeReader(text: string | undefined): ReaderState {
  if (text === undefined) return EMPTY_READER;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) return EMPTY_READER;
    const { m, p, i, o, d, s } = parsed.data;
    return {
      scan: { ...(m === undefined ? {} : { messages: m }), ...(p === undefined ? {} : { parts: p }) },
      incident: i,
      ...(o === undefined ? {} : { open: o }),
      ...(d === undefined ? {} : { db: d }),
      ...(s === undefined ? {} : { session: s }),
    };
  } catch {
    return EMPTY_READER;
  }
}
