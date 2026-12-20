import { z } from 'zod';

/**
 * Where the protocol reader stopped: the id of the prompt whose turn is open (ours, a bounded token), and nothing else. A
 * POSITION only, never harness text: the Tail runtime checks every cursor for known secrets.
 */
export interface AgyCursor {
  readonly turn?: string;
}

const cursorSchema = z.strictObject({ v: z.literal(1), t: z.string().min(1).max(200).nullable() });

export const encodeCursor = (cursor: AgyCursor): string => JSON.stringify({ v: 1, t: cursor.turn ?? null });

/** The cursor a string holds, or `undefined` for none or one this reader did not write (it then starts with no turn open). */
export function decodeCursor(text: string | undefined): AgyCursor | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return undefined;
    return parsed.data.t === null ? {} : { turn: parsed.data.t };
  } catch {
    return undefined;
  }
}
