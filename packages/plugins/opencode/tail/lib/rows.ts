import { z } from 'zod';

/**
 * What the Tail host's reader hands the translator: the rows of OpenCode's own session database that changed, named by the three
 * tables it may read (`session_message`, `session_part`, `session_v2`) and by the columns it may select, never a whole row.
 * `data` is the row's JSON column, left unparsed: the translator reads only the fields it needs and counts what it cannot read.
 */
export interface MessageRow {
  readonly table: 'message';
  readonly id: string;
  /** `user`, `assistant`, `idle` (a turn's end), or a kind this reader does not know. */
  readonly type: string;
  readonly timeUpdated: number;
  readonly data: unknown;
}

export interface PartRow {
  readonly table: 'part';
  readonly messageId: string;
  /** A part's key is `(messageId, ordinal)`: the row is rewritten in place and its `seq` never moves. */
  readonly ordinal: number;
  readonly type: string;
  readonly callId: string | null;
  readonly timeUpdated: number;
  readonly data: unknown;
}

export interface SessionRow {
  readonly table: 'session';
  readonly timeBusy: number | null;
  readonly timeIdle: number | null;
  readonly idleOutcome: string | null;
  readonly timeUpdated: number;
}

export type OpenCodeRow = MessageRow | PartRow | SessionRow;

const ms = z.number().finite().nonnegative().max(8_640_000_000_000_000);
const count = z.number().finite().nonnegative();

/** The user's words. */
export const userData = z.object({ time: z.object({ created: ms }), text: z.string() });

/** An assistant message: `finish` (or `time.completed`) says its row has ended. Its `content` is not read (parts hold the words). */
export const assistantData = z.object({
  time: z.object({ created: ms, completed: ms.optional() }),
  finish: z.string().optional(),
  tokens: z.object({ input: count, output: count }).optional(),
});

export const textData = z.object({ type: z.literal('text'), text: z.string() });

export const toolData = z.object({
  type: z.literal('tool'),
  id: z.string().min(1).max(200).optional(),
  name: z.string().max(200).optional(),
  time: z.object({ created: ms }).optional(),
  state: z.object({
    status: z.string(),
    input: z.json().optional(),
    output: z.json().optional(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
    error: z.object({ type: z.string().optional(), message: z.string().optional() }).optional(),
  }),
});
