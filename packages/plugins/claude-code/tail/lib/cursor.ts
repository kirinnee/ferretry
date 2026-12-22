import { z } from 'zod';

/**
 * Where the transcript reader stopped. A POSITION and counters only, never harness text: the Tail runtime checks every
 * cursor for known secrets, and an unfinished secret prefix inside an opaque cursor cannot be told from any other bytes.
 * `f` fingerprints the file's name (so a switch of file is seen), `o` is the byte offset of the next unread line, and
 * `k` counts the lines skipped as unreadable since the file was first read. `s` (optional) holds at most {@link MAX_STARTS}
 * pairs of a tool call's id and the time Claude wrote that the call really began, until its result comes: only an id and
 * a time, never the call's input.
 */
export interface TranscriptCursor {
  readonly file: string;
  readonly offset: number;
  readonly skipped: number;
  readonly started?: readonly (readonly [string, string])[];
}

/** How many open starts the cursor keeps: the oldest goes. */
export const MAX_STARTS = 64;

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const cursorSchema = z.strictObject({
  v: z.literal(1),
  f: z.string().regex(/^[0-9a-f]{8}$/u),
  o: count,
  k: count,
  s: z
    .array(z.tuple([z.string().max(128), z.string().max(40)]))
    .max(MAX_STARTS)
    .optional(),
});

/** Eight hex characters of FNV-1a over the name: enough to tell two files of one ferret apart, and never the name itself. */
export function fileFingerprint(file: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < file.length; index += 1) {
    hash = Math.imul(hash ^ file.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export const encodeCursor = (cursor: TranscriptCursor): string =>
  JSON.stringify({
    v: 1,
    f: cursor.file,
    o: cursor.offset,
    k: cursor.skipped,
    ...(cursor.started === undefined || cursor.started.length === 0 ? {} : { s: cursor.started }),
  });

/** The cursor a string holds, or `undefined` for none or one this reader did not write (it then starts afresh). */
export function decodeCursor(text: string | undefined): TranscriptCursor | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(text));
    return parsed.success
      ? {
          file: parsed.data.f,
          offset: parsed.data.o,
          skipped: parsed.data.k,
          ...(parsed.data.s === undefined ? {} : { started: parsed.data.s }),
        }
      : undefined;
  } catch {
    return undefined;
  }
}
