import { z } from 'zod';

/**
 * Where the `messages.jsonl` reader stopped. A POSITION and bounded ids only, never harness text: the Tail runtime checks
 * every cursor for known secrets, and an unfinished secret prefix inside an opaque cursor cannot be told from other bytes.
 *
 * `file` fingerprints the file's name (so a switch of file is seen), `offset` is the byte offset of the next unread line and
 * `skipped` counts the lines set aside since the file was first read (not JSON, or a type this reader does not know).
 * `turn` is the id of the turn the reader is inside, and `asking` the ids of the questions still waiting on a person (at most
 * {@link MAX_ASKING}): a later line that answers one needs them to know whether the turn goes on.
 */
export interface MessagesCursor {
  readonly file: string;
  readonly offset: number;
  readonly skipped: number;
  readonly turn?: string;
  readonly asking: readonly string[];
}

/** The most open questions a cursor keeps; an older one is forgotten first. */
export const MAX_ASKING = 16;

/** What an id may look like to be kept in a cursor: a bounded token, never prose. */
const TOKEN = /^[A-Za-z0-9:_.-]{1,128}$/u;

/** The id when it is one a cursor may hold, else `undefined`. */
export const usableToken = (value: unknown): string | undefined =>
  typeof value === 'string' && TOKEN.test(value) ? value : undefined;

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const cursorSchema = z.strictObject({
  v: z.literal(1),
  f: z.string().regex(/^[0-9a-f]{8}$/u),
  o: count,
  k: count,
  t: z.string().regex(TOKEN).nullable(),
  q: z.array(z.string().regex(TOKEN)).max(MAX_ASKING),
});

/** Eight hex characters of FNV-1a over the name: enough to tell two files of one ferret apart, and never the name itself. */
export function fileFingerprint(file: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < file.length; index += 1) {
    hash = Math.imul(hash ^ file.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export const encodeCursor = (cursor: MessagesCursor): string =>
  JSON.stringify({
    v: 1,
    f: cursor.file,
    o: cursor.offset,
    k: cursor.skipped,
    t: cursor.turn ?? null,
    q: cursor.asking.slice(-MAX_ASKING),
  });

/** The cursor a string holds, or `undefined` for none or one this reader did not write (it then starts afresh). */
export function decodeCursor(text: string | undefined): MessagesCursor | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return undefined;
    const { f, o, k, t, q } = parsed.data;
    return { file: f, offset: o, skipped: k, asking: q, ...(t === null ? {} : { turn: t }) };
  } catch {
    return undefined;
  }
}
