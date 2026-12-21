import { z } from 'zod';

/**
 * Where the `events.jsonl` reader stopped. A POSITION only, never harness text: the Tail runtime checks every cursor for known
 * secrets, and an unfinished secret prefix inside an opaque cursor cannot be told from other bytes.
 *
 * `file` fingerprints the file's name (so a switch of file is seen), `offset` is the byte offset of the next unread line and
 * `skipped` counts the lines set aside since the file was first read (not JSON, not an event, or a type this reader does not know).
 * Copilot names no turn and no question in the file, so there is nothing else to keep.
 */
export interface EventsCursor {
  readonly file: string;
  readonly offset: number;
  readonly skipped: number;
}

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const cursorSchema = z.strictObject({ v: z.literal(1), f: z.string().regex(/^[0-9a-f]{8}$/u), o: count, k: count });

/** Eight hex characters of FNV-1a over the name: enough to tell two files of one ferret apart, and never the name itself. */
export function fileFingerprint(file: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < file.length; index += 1) {
    hash = Math.imul(hash ^ file.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export const encodeCursor = (cursor: EventsCursor): string =>
  JSON.stringify({ v: 1, f: cursor.file, o: cursor.offset, k: cursor.skipped });

/** The cursor a string holds, or `undefined` for none or one this reader did not write (it then starts afresh). */
export function decodeCursor(text: string | undefined): EventsCursor | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(text));
    return parsed.success ? { file: parsed.data.f, offset: parsed.data.o, skipped: parsed.data.k } : undefined;
  } catch {
    return undefined;
  }
}
