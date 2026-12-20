import { z } from 'zod';

/**
 * Where the transcript reader stopped. A POSITION and counters only, never harness text: the Tail runtime checks every
 * cursor for known secrets, and an unfinished secret prefix inside an opaque cursor cannot be told from any other bytes.
 * `f` fingerprints the file's name (so a switch of file is seen), `o` is the byte offset of the next unread line, and
 * `k` counts the lines skipped as unreadable since the file was first read.
 */
export interface TranscriptCursor {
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

export const encodeCursor = (cursor: TranscriptCursor): string =>
  JSON.stringify({ v: 1, f: cursor.file, o: cursor.offset, k: cursor.skipped });

/** The cursor a string holds, or `undefined` for none or one this reader did not write (it then starts afresh). */
export function decodeCursor(text: string | undefined): TranscriptCursor | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(text));
    return parsed.success ? { file: parsed.data.f, offset: parsed.data.o, skipped: parsed.data.k } : undefined;
  } catch {
    return undefined;
  }
}
