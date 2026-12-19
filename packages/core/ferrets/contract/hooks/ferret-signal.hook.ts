import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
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
 * The one thing a hook script may send: `POST /v1/ferrets/hook-event`. Strict, so a body that names a ferret, carries
 * text from the transcript or a command, or adds anything else is refused whole: WHICH ferret it is about is decided by
 * the caller's own credential, never by the body, and WHEN it happened by the daemon's own clock.
 */
export const FerretSignalRequestSchema = z.strictObject({ kind: FerretSignalKindSchema });
export type FerretSignalRequest = z.infer<typeof FerretSignalRequestSchema>;

export const FerretSignalPayloadSchema = z.strictObject({
  ferret: FerretIdSchema,
  kind: FerretSignalKindSchema,
  /** When the daemon received it (ISO, the daemon's clock). */
  at: z.string().min(1),
});
export type FerretSignalPayload = z.infer<typeof FerretSignalPayloadSchema>;

/**
 * A harness hook reported something about a ferret, after Ferrets checked the report came from that ferret's own
 * credential and inside its rate limit (observe; a taker never fails the report). Warden sweeps at once on it; it
 * carries no transcript and no command text.
 */
export const FerretSignal = defineHook('ferret.signal', { mode: 'observe', payload: FerretSignalPayloadSchema });
