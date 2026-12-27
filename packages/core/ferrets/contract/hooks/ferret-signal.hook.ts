import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { ConversationIdSchema } from '../conversation-lease.ts';
import { FerretIdSchema } from '../ids.ts';

/**
 * What a harness's own hook can tell the daemon about a ferret, in words that are the same for every harness (Claude
 * today, Codex next). Each is a FACT the harness reported, never a request:
 *
 * - `turn-done`: the harness finished its turn (Claude `Stop`).
 * - `waiting-permission`: the harness is waiting on a permission prompt (Claude `Notification`, `permission_prompt`).
 * - `waiting-idle`: the harness sat idle waiting for the person (Claude `Notification`, `idle_prompt`).
 * - `compaction-start` / `compaction-done`: the context is being compacted, and was (Claude `PreCompact`, `SessionStart:compact`).
 */
export const FERRET_SIGNAL_KINDS = [
  'turn-done',
  'waiting-permission',
  'waiting-idle',
  'compaction-start',
  'compaction-done',
] as const;
export const FerretSignalKindSchema = z.enum(FERRET_SIGNAL_KINDS);
export type FerretSignalKind = z.infer<typeof FerretSignalKindSchema>;

/**
 * A report that is NOT a state of the turn but a fact about WHICH conversation the harness is in now (Claude's
 * `SessionStart` for every source and its `UserPromptSubmit` carry the id in their payload). It is deliberately not one of
 * {@link FERRET_SIGNAL_KINDS}: those reach the `ferret.signal` hook, which the Warden hears as "a turn ended" or "a question
 * waits" and sweeps on, and an id report is neither. It reaches no hook at all: Ferrets itself judges it
 * (`daemon/lib/ferrets/followed-conversation.ts`), and it counts against its OWN rate window, so a prompt-heavy ferret
 * can never push a `turn-done` out of the limit.
 */
export const CONVERSATION_SEEN_KIND = 'conversation-seen';

/**
 * What Claude's own `Stop` report says about work that goes on INSIDE the harness after the turn (its `background_tasks` and
 * `session_crons` lists): `none` when both lists were there and empty, `some` when either held an entry. NOT SAID is unknown,
 * and unknown never lets the over-without-done judge ask. Never a command, a description or a prompt text.
 */
export const BackgroundReportSchema = z.enum(['none', 'some']);
export type BackgroundReport = z.infer<typeof BackgroundReportSchema>;

/**
 * The one thing a hook script may send: `POST /v1/ferrets/hook-event`. Strict, so a body that names a ferret, carries
 * text from the transcript or a command, or adds anything else is refused whole: WHICH ferret it is about is decided by
 * the caller's own credential, never by the body, and WHEN it happened by the daemon's own clock. The one extra field is
 * the harness's own conversation id, and only a `conversation-seen` report carries it (and must).
 */
export const FerretSignalRequestSchema = z
  .strictObject({
    kind: z.enum([...FERRET_SIGNAL_KINDS, CONVERSATION_SEEN_KIND]),
    conversation: ConversationIdSchema.optional(),
    background: BackgroundReportSchema.optional(),
  })
  .refine(request => (request.kind === CONVERSATION_SEEN_KIND) === (request.conversation !== undefined), {
    message: 'only a conversation-seen report carries a conversation, and it must',
  })
  .refine(request => request.background === undefined || request.kind === 'turn-done', {
    message: 'only a turn-done report carries the background word',
  });
export type FerretSignalRequest = z.infer<typeof FerretSignalRequestSchema>;

export const FerretSignalPayloadSchema = z.strictObject({
  ferret: FerretIdSchema,
  kind: FerretSignalKindSchema,
  /** When the daemon received it (ISO, the daemon's clock). */
  at: z.string().min(1),
  /** A `turn-done` report only: whether work goes on inside the harness (see {@link BackgroundReportSchema}); absent = not said. */
  background: BackgroundReportSchema.optional(),
});
export type FerretSignalPayload = z.infer<typeof FerretSignalPayloadSchema>;

/**
 * A harness hook reported something about a ferret, after Ferrets checked the report came from that ferret's own
 * credential and inside its rate limit (observe; a taker never fails the report). Warden sweeps at once on it; it
 * carries no transcript and no command text.
 */
export const FerretSignal = defineHook('ferret.signal', { mode: 'observe', payload: FerretSignalPayloadSchema });
