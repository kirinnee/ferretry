/**
 * The journal: what HAPPENED in a session, one JSON object per line, append-only, written BEFORE the matching update is
 * emitted. `seq` is per session, starts at 1 and is the number the runner de-duplicates on. Read back through zod: the file
 * is a boundary (a crash can leave anything at its end).
 *
 * One event maps to at most one `session/update` (`updates.ts`). `assistant`, `history` (without a compaction) and `turn` are
 * bookkeeping only: they carry what a resume needs to rebuild the model's view and say nothing the chat does not already have.
 * The shapes of the model's messages are the contract's (`ModelMessage`); the schema below is the core's private reading of them.
 */
import { z } from 'zod';
import { TOOL_KINDS } from '../../contract/index.ts';

const Seq = z.number().int().positive();
const At = z.string().min(1);

const AssistantPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('tool-call'),
    id: z.string().min(1),
    name: z.string(),
    input: z.unknown(),
    native: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    type: z.literal('native'),
    wire: z.enum(['anthropic-messages', 'openai-chat', 'openai-responses']),
    value: z.unknown(),
  }),
]);
const UserPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), mediaType: z.string(), data: z.string() }),
]);
const MessageSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), content: z.union([z.string(), z.array(UserPartSchema)]) }),
  z.object({ role: z.literal('assistant'), parts: z.array(AssistantPartSchema) }),
  z.object({ role: z.literal('tool'), callId: z.string(), text: z.string(), isError: z.boolean().optional() }),
]);

const base = { seq: Seq, at: At } as const;

export const JournalEventSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('user'), text: z.string() }),
  /** A chunk of the assistant's visible text, as the chat saw it. */
  z.object({ ...base, kind: z.literal('text'), text: z.string() }),
  z.object({ ...base, kind: z.literal('thought'), text: z.string() }),
  /** One COMPLETE model response, as the provider must get it back (its calls carry the core's ids). */
  z.object({ ...base, kind: z.literal('assistant'), parts: z.array(AssistantPartSchema), stop: z.string().optional() }),
  /** A call announced to the chat (before any permission ask). */
  z.object({
    ...base,
    kind: z.literal('tool-call'),
    id: z.string().min(1),
    name: z.string(),
    toolKind: z.enum(TOOL_KINDS),
    title: z.string(),
    input: z.unknown(),
  }),
  /** The tool is about to run: from here on its effect is unknown if no result follows. */
  z.object({ ...base, kind: z.literal('tool-start'), id: z.string().min(1) }),
  z.object({
    ...base,
    kind: z.literal('tool-result'),
    id: z.string().min(1),
    ok: z.boolean(),
    text: z.string(),
    interrupted: z.literal(true).optional(),
    app: z.unknown().optional(),
  }),
  z.object({
    ...base,
    kind: z.literal('usage'),
    inputTokens: z.number().nonnegative(),
    outputTokens: z.number().nonnegative(),
    cacheRead: z.number().nonnegative().optional(),
    cacheWrite: z.number().nonnegative().optional(),
    used: z.number().nonnegative().optional(),
    size: z.number().nonnegative().optional(),
    costUsd: z.number().nonnegative().optional(),
  }),
  /**
   * The model's view CHANGED by the mode (an adopted edit, a prune, a compaction), as a DIFF so the journal grows with what is new
   * and not with the history: the first `keep` messages stay, the rest are replaced by `append`. A resume restores exactly this.
   */
  z.object({
    ...base,
    kind: z.literal('history'),
    keep: z.number().int().nonnegative(),
    append: z.array(MessageSchema),
    /** Set when the replacement was a compaction: the chat shows a divider. */
    compaction: z
      .object({
        trigger: z.enum(['auto', 'manual', 'overflow']),
        tokensBefore: z.number().nonnegative(),
        tokensAfter: z.number().nonnegative(),
      })
      .optional(),
  }),
  /** A short note a tool or the MCP host left for the journal (a spilled output's path, a server that did not connect). Not shown. */
  z.object({ ...base, kind: z.literal('note'), text: z.string() }),
  z.object({
    ...base,
    kind: z.literal('turn'),
    state: z.enum(['started', 'ended']),
    stopReason: z.string().optional(),
    interrupted: z.literal(true).optional(),
  }),
]);

export type JournalEvent = z.infer<typeof JournalEventSchema>;
/** An event before the journal numbers and dates it. */
export type EventBody = JournalEvent extends infer E ? (E extends unknown ? Omit<E, 'seq' | 'at'> : never) : never;
