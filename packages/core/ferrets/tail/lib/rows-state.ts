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
 * - NO INCIDENT NUMBER is kept here or anywhere in the checkpoint: the gap row of an incident is anchored on the log's own head (epoch and
 *   version), which only goes up and is committed with the rows (see `incident` in the translator contract), so there is nothing to lose.
 * - `open`: the target (session and file) whose latest incident has been said in the log and which no read has worked on since, so a look
 *   that fails again on THAT target says nothing more. Another target's incident never stands in for it: its own gap is its own.
 *   It is saved as an OPAQUE id (the target's sha256, 64 hex): never a database path, and never longer than any target is.
 * - A saved string this reader cannot read (another shape, too long, corrupt) is NOT an empty state: it is `unrecognised`, and the tap
 *   answers it with a rotation (one gap row, a read from the source's first row), never a reader that reads on silently.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  SAVED_KEY_PARTS_MAX,
  SAVED_KEY_TEXT_MAX,
  SAVED_STATE_MAX,
  type Scan,
  isSavableKey,
  skipPast,
} from '../../daemon/lib/tail-rows/read.ts';

const SESSION_MAX = 400;
// The bounds are the reader's (`read.ts`): it only ever answers a position that fits them, and this is where they are held to.
const key = z
  .array(z.union([z.string().max(SAVED_KEY_TEXT_MAX), z.number().finite()]))
  .min(1)
  .max(SAVED_KEY_PARTS_MAX);
const schema = z.strictObject({
  v: z.literal(1),
  m: key.optional(),
  p: key.optional(),
  o: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  d: z.string().max(128).optional(),
  s: z.string().max(SESSION_MAX).optional(),
});

export interface ReaderState {
  readonly scan: Scan;
  readonly open?: string | undefined;
  /** The object the position was taken on; `undefined` before the first read of a database. */
  readonly db?: string;
  readonly session?: string;
  /** Set by {@link decodeReader} only: a saved string that was not this reader's. Never encoded. */
  readonly unrecognised?: true;
}

/** An opaque, bounded id of a text (a target): its sha256, hex. Equal texts have equal ids; the text itself is never saved. */
export const opaque = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** A session as it is saved: itself while it fits, else its opaque id, so what is saved is always a state that can be read back. */
export const savedSession = (session: string): string => (session.length <= SESSION_MAX ? session : opaque(session));

export const EMPTY_READER: ReaderState = { scan: {} };
const UNRECOGNISED: ReaderState = { scan: {}, unrecognised: true };

/** A position the decoder accepts: what is saved is always a state that can be read back, so a position it would refuse is left out. */
const usable = (position: Scan['messages']): position is NonNullable<Scan['messages']> =>
  isSavableKey(position) && key.safeParse(position).success;

export const encodeReader = (state: ReaderState): string =>
  JSON.stringify({
    v: 1,
    // A position that cannot be saved (a key too long, a NULL, a number that is not finite, too many keys) is left out: that table is
    // read again from its first row, which is bounded, and the checkpoint is never one the next look refuses.
    ...(usable(state.scan.messages) ? { m: state.scan.messages } : {}),
    ...(usable(state.scan.parts) ? { p: state.scan.parts } : {}),
    ...(state.open === undefined ? {} : { o: state.open }),
    ...(state.db === undefined ? {} : { d: state.db }),
    ...(state.session === undefined ? {} : { s: state.session }),
  });

/**
 * The state with positions that fit what the runtime keeps: the SERIALIZED string, not each key, is what is bounded (two keys that each
 * pass the per-key rules can still weigh more than the limit together once their characters are JSON-escaped, and a string the runtime
 * refuses stalls every later poll). It is judged with the room a later write of the same state needs (the marker that keeps an incident
 * open), so the string saved after a gap row fits too. When it would not fit, the position that
 * weighs most is replaced by the TIME of its row alone ({@link skipPast}: after that whole millisecond), which is a few characters and
 * one a poll can still go on from; the rows of that millisecond not yet taken are lost, so `shrunk` is true and the caller says so
 * with a gap row, as it does for any skip. Nothing is dropped silently, and no table restarts from its first row.
 */
export function fitReader(state: ReaderState): { readonly state: ReaderState; readonly shrunk: boolean } {
  const weigh = (held: ReaderState): number => encodeReader({ ...held, open: 'f'.repeat(64) }).length;
  let held = state;
  let shrunk = false;
  while (weigh(held) > SAVED_STATE_MAX) {
    const weight = (position: Scan['messages']): number =>
      position === undefined ? 0 : JSON.stringify(position).length;
    const { messages, parts } = held.scan;
    const field = weight(messages) >= weight(parts) ? 'messages' : 'parts';
    const position = held.scan[field];
    if (position === undefined || position.length <= 1) break;
    held = { ...held, scan: { ...held.scan, [field]: skipPast(position[0]) } };
    shrunk = true;
  }
  return { state: held, shrunk };
}

/** The state a string holds: an empty one for none (a first read), an `unrecognised` one for a string this reader did not write. */
export function decodeReader(text: string | undefined): ReaderState {
  if (text === undefined) return EMPTY_READER;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) return UNRECOGNISED;
    const { m, p, o, d, s } = parsed.data;
    return {
      scan: { ...(m === undefined ? {} : { messages: m }), ...(p === undefined ? {} : { parts: p }) },
      ...(o === undefined ? {} : { open: o }),
      ...(d === undefined ? {} : { db: d }),
      ...(s === undefined ? {} : { session: s }),
    };
  } catch {
    return UNRECOGNISED;
  }
}
