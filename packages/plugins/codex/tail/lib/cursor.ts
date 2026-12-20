import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { TurnContext } from './entry.ts';

/**
 * Where the rollout reader stopped. A POSITION and ids only, never harness text: the Tail runtime checks every cursor
 * for known secrets, and an unfinished secret prefix inside an opaque cursor cannot be told from any other bytes.
 *
 * `file` fingerprints the file's name (so a switch of file is seen), `offset` is the byte offset of the next unread
 * line, `skipped` counts the lines skipped as unreadable since the file was first read. `turn` is the id of the turn
 * the reader is inside (Codex's own id, a bounded token) and `proved` is whether a message in that turn has supplied
 * a proof already. The next call needs both for a message without a client id to use the turn-id fallback only once.
 */
export interface RolloutCursor {
  readonly file: string;
  readonly offset: number;
  readonly skipped: number;
  readonly turn?: string;
  readonly proved: boolean;
  readonly user?: TurnContext['user'];
}

/** What a turn id may look like to be kept in a cursor: a bounded token, never prose. */
const TURN_ID = /^[A-Za-z0-9_-]{1,64}$/u;

/** The turn id when it is one a cursor may hold, else `undefined`. */
export const usableTurnId = (value: unknown): string | undefined =>
  typeof value === 'string' && TURN_ID.test(value) ? value : undefined;

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const cursorSchema = z.strictObject({
  v: z.literal(1),
  f: z.string().regex(/^[0-9a-f]{16}$/u),
  o: count,
  k: count,
  t: z.string().regex(TURN_ID).nullable(),
  p: z.boolean(),
  u: z
    .strictObject({
      source: z.enum(['event', 'item']),
      recordId: z.string().regex(/^[A-Za-z0-9:_-]{1,128}$/u),
      itemId: z.string().regex(TURN_ID).optional(),
      paired: z.boolean(),
    })
    .optional(),
});

/** An opaque rollout identity, never the file name itself. */
export function fileFingerprint(file: string): string {
  return createHash('sha256').update(file).digest('hex').slice(0, 16);
}

export const encodeCursor = (cursor: RolloutCursor): string =>
  JSON.stringify({
    v: 1,
    f: cursor.file,
    o: cursor.offset,
    k: cursor.skipped,
    t: cursor.turn ?? null,
    p: cursor.proved,
    ...(cursor.user === undefined ? {} : { u: cursor.user }),
  });

/** The cursor a string holds, or `undefined` for none or one this reader did not write (it then starts afresh). */
export function decodeCursor(text: string | undefined): RolloutCursor | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return undefined;
    const { f, o, k, t, p, u } = parsed.data;
    return {
      file: f,
      offset: o,
      skipped: k,
      proved: p,
      ...(t === null ? {} : { turn: t }),
      ...(u === undefined ? {} : { user: u }),
    };
  } catch {
    return undefined;
  }
}
