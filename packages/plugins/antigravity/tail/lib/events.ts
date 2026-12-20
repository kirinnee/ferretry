import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * WHAT `agy acp` SAYS, as the translator reads it: the few facts the unified conversation needs, already folded from
 * agy's JSON-RPC frames (`frames.ts`). Unknown fields are tolerated and unknown kinds never reach here. The time of
 * every event is when the follower SAW it: ACP frames carry no clock of their own.
 *
 * Ids are bounded tokens so an id can sit in a cursor, a record id or a proof key without carrying prose. Every id is built from
 * the run it belongs to (`frames.ts`), because the agent numbers its requests and messages afresh for each agent run.
 */
const Id = z.string().min(1).max(400);
const At = InstantSchema;

/** The four one-time answers an ACP agent may offer for a permission request. */
const OFFERED = ['allow_once', 'allow_always', 'reject_once', 'reject_always'] as const;

export const AgyEventSchema = z.discriminatedUnion('t', [
  /** Ferretry's own `session/prompt` request, seen leaving: the echo that proves the words were delivered. */
  z.looseObject({ t: z.literal('prompt-sent'), requestId: Id, text: z.string(), at: At }),
  /** One agent message: its WHOLE text so far, `done` once something else happened after it. Thoughts are not messages. */
  z.looseObject({ t: z.literal('message'), messageId: Id, text: z.string(), done: z.boolean(), at: At }),
  /** A tool call started (`call`) or ended (`result`). `text` is the bounded body of a result, or the call's title. */
  z.looseObject({
    t: z.literal('tool'),
    toolId: Id,
    phase: z.enum(['call', 'result']),
    name: z.string().max(2000).optional(),
    text: z.string().optional(),
    failed: z.boolean().optional(),
    at: At,
  }),
  /** agy asked a person (`session/request_permission`). */
  z.looseObject({
    t: z.literal('asked'),
    askId: Id,
    toolId: Id,
    title: z.string().max(2000).optional(),
    options: z.array(z.enum(OFFERED)).max(16),
    at: At,
  }),
  /** The request was answered (selected or cancelled); `open` is how many requests still wait on a person after it. */
  z.looseObject({ t: z.literal('answered'), askId: Id, open: z.number().int().nonnegative(), at: At }),
  /** The prompt's result arrived: the turn is over. */
  z.looseObject({
    t: z.literal('prompt-ended'),
    requestId: Id,
    stopReason: z.string().max(100),
    usage: z
      .looseObject({
        inputTokens: z.number().nonnegative().optional(),
        outputTokens: z.number().nonnegative().optional(),
      })
      .optional(),
    at: At,
  }),
]);
export type AgyEvent = z.infer<typeof AgyEventSchema>;
