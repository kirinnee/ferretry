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
 * - `incident` (and `epoch`, 0 unless the number ran out): how many incidents (a source that could not be read, a source that was
 *   replaced) this one has had. It only goes up: the gap row of an incident has an id of its own because the number is in it. The
 *   RUNTIME also keeps the highest (epoch, incident) it has taken for this source, outside this string, so a string that is lost does
 *   not lose the count: the next number is always above both (see {@link nextIncident}).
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
  i: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  e: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  o: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  d: z.string().max(128).optional(),
  s: z.string().max(SESSION_MAX).optional(),
});

export interface ReaderState {
  readonly scan: Scan;
  readonly incident: number;
  /** Which run of incident numbers `incident` belongs to: 0 until the numbers ran out (see {@link nextIncident}). */
  readonly epoch?: number;
  readonly open?: string | undefined;
  /** The object the position was taken on; `undefined` before the first read of a database. */
  readonly db?: string;
  readonly session?: string;
  /** Set by {@link decodeReader} only: a saved string that was not this reader's. Never encoded. */
  readonly unrecognised?: true;
  /**
   * Set by the tap only, on an `unrecognised` state: the checkpoint held a reader string but no incident mark (an earlier build wrote it),
   * so none of its numbers can be built on. The next incident starts a NEW EPOCH (see {@link nextIncident}). Never encoded.
   */
  readonly unmarked?: true;
  /** Set by {@link decodeReader} only, on an `unrecognised` state: `incident` was read from the raw string (a safe integer) and can be built on. */
  readonly incidentKnown?: true;
}

/** An opaque, bounded id of a text (a target): its sha256, hex. Equal texts have equal ids; the text itself is never saved. */
export const opaque = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** A session as it is saved: itself while it fits, else its opaque id, so what is saved is always a state that can be read back. */
export const savedSession = (session: string): string => (session.length <= SESSION_MAX ? session : opaque(session));

export const EMPTY_READER: ReaderState = { scan: {}, incident: 0 };
const UNRECOGNISED: ReaderState = { scan: {}, incident: 0, unrecognised: true };

/** A number of a string this reader refused that can still be built on (a safe integer, below the maximum), or `undefined`. */
const buildable = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER
    ? value
    : undefined;

/**
 * The incident number (and epoch) of a string this reader refused, when the raw JSON still holds ones that can be built on. An epoch
 * the string names is carried even when its incident is not readable, so a number is never chosen at or below what is still there.
 */
function rawIncident(text: string): ReaderState {
  try {
    const raw: unknown = JSON.parse(text);
    const fields = typeof raw === 'object' && raw !== null ? (raw as { i?: unknown; e?: unknown }) : {};
    const i = buildable(fields.i);
    const e = buildable(fields.e);
    const epoch = e === undefined || e === 0 ? {} : { epoch: e };
    return i === undefined
      ? { ...UNRECOGNISED, ...epoch }
      : { scan: {}, incident: i, unrecognised: true, incidentKnown: true, ...epoch };
  } catch {
    return UNRECOGNISED;
  }
}

/** An incident number and the run it belongs to; compared run first. */
export interface IncidentMark {
  readonly epoch: number;
  readonly incident: number;
}

const later = (a: IncidentMark, b: IncidentMark): IncidentMark =>
  a.epoch !== b.epoch ? (a.epoch > b.epoch ? a : b) : a.incident >= b.incident ? a : b;

/**
 * The incident that follows every one this tail has used: STRICTLY above the runtime's high-water mark (`high`, kept in the
 * checkpoint beside, not inside, the string this reader writes) and above this state's own, so a lost or repeated clock, or a string
 * that lost its number, can never hand back a number an earlier gap row already carries (the log keeps the first content of an id,
 * so a repeat would be a silent loss). A string with no number that can be read also takes the clock when that is higher.
 *
 * THE MAXIMUM: a number the saved state would refuse (above the safe-integer bound) starts a NEW EPOCH instead: the epoch goes up
 * by one and the incident starts again at 1, and the epoch is part of the gap row's id, so the id is distinct from every earlier
 * one. (No saturation: a saturated number repeats, and a repeat is exactly the silent loss.) The epoch itself is bounded by the same
 * safe-integer limit; running through that one needs 2^53 runs of 2^53 incidents, and the runtime refuses a number that does not go
 * up rather than take it.
 */
export function nextIncident(held: ReaderState, high: IncidentMark, nowMs: number): IncidentMark {
  // A reader string with no mark of the runtime's is an earlier build's (5.0 keeps no compatibility): no number of it can be trusted, a
  // repeated clock least of all. A NEW EPOCH, above every one this state could name (the epoch the string still holds, readable or
  // not, included: a second rotation after the mark was lost must not land on the first one's) and above the clock, so its gap id is
  // its own.
  if (held.unmarked === true) {
    const named = Math.max(high.epoch, held.epoch ?? 0) + 1;
    const clock = Number.isSafeInteger(Math.trunc(nowMs)) ? Math.trunc(nowMs) : 0;
    return { epoch: Math.min(Math.max(named, clock), Number.MAX_SAFE_INTEGER), incident: 1 };
  }
  const known = held.unrecognised !== true || held.incidentKnown === true;
  const top = later(high, known ? { epoch: held.epoch ?? 0, incident: held.incident } : { epoch: 0, incident: 0 });
  const clock = known || !Number.isSafeInteger(Math.trunc(nowMs)) ? 0 : Math.trunc(nowMs);
  const want = Math.max(top.incident + 1, clock);
  if (want <= Number.MAX_SAFE_INTEGER) return { epoch: top.epoch, incident: want };
  return { epoch: Math.min(top.epoch + 1, Number.MAX_SAFE_INTEGER), incident: 1 };
}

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
    i: state.incident,
    ...(state.epoch === undefined || state.epoch === 0 ? {} : { e: state.epoch }),
    ...(state.open === undefined ? {} : { o: state.open }),
    ...(state.db === undefined ? {} : { d: state.db }),
    ...(state.session === undefined ? {} : { s: state.session }),
  });

/**
 * The state with positions that fit what the runtime keeps: the SERIALIZED string, not each key, is what is bounded (two keys that each
 * pass the per-key rules can still weigh more than the limit together once their characters are JSON-escaped, and a string the runtime
 * refuses stalls every later poll). It is judged with the room a later write of the same state needs (the marker that keeps an incident
 * open, the largest incident and epoch numbers), so the string saved after a gap row fits too. When it would not fit, the position that
 * weighs most is replaced by the TIME of its row alone ({@link skipPast}: after that whole millisecond), which is a few characters and
 * one a poll can still go on from; the rows of that millisecond not yet taken are lost, so `shrunk` is true and the caller says so
 * with a gap row, as it does for any skip. Nothing is dropped silently, and no table restarts from its first row.
 */
export function fitReader(state: ReaderState): { readonly state: ReaderState; readonly shrunk: boolean } {
  const weigh = (held: ReaderState): number =>
    encodeReader({ ...held, open: 'f'.repeat(64), incident: Number.MAX_SAFE_INTEGER, epoch: Number.MAX_SAFE_INTEGER })
      .length;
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
    if (!parsed.success) return rawIncident(text);
    const { m, p, i, e, o, d, s } = parsed.data;
    return {
      scan: { ...(m === undefined ? {} : { messages: m }), ...(p === undefined ? {} : { parts: p }) },
      incident: i,
      ...(e === 0 ? {} : { epoch: e }),
      ...(o === undefined ? {} : { open: o }),
      ...(d === undefined ? {} : { db: d }),
      ...(s === undefined ? {} : { session: s }),
    };
  } catch {
    return UNRECOGNISED;
  }
}
