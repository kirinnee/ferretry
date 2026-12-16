/**
 * WHAT ONE CHECK SAW, and the verdicts a filter may add to it. The daemon runs the probe and builds an observation; this
 * package only judges it. Strict and bounded: probe output is untrusted text from outside.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** Probe text kept for a regex rule. Beyond it the daemon should truncate; the rules never read past it. */
export const MAX_OBSERVATION_TEXT = 64 * 1024;

export const ObservationSchema = z.strictObject({
  /** When the check finished. */
  at: InstantSchema,
  /** `error` and `timeout` mean the probe itself failed: there is nothing to judge. */
  status: z.enum(['ok', 'error', 'timeout']),
  exitCode: z.number().int().optional(),
  /** The number a threshold rule reads (a p99, a count). */
  value: z.number().finite().optional(),
  /** What `value` is, for the wake line: `p99`. */
  label: z.string().min(1).max(64).optional(),
  unit: z.string().min(1).max(16).optional(),
  text: z.string().max(MAX_OBSERVATION_TEXT).optional(),
  /** A hash or version string the `changed` rule compares. */
  fingerprint: z.string().min(1).max(256).optional(),
});
export type Observation = z.infer<typeof ObservationSchema>;

/** A filter's answer (the decision API's or the model's). Below {@link MIN_CONFIDENCE} it counts as no answer. */
export const VerdictSchema = z.strictObject({
  verdict: z.enum(['quiet', 'wake']),
  confidence: z.number().min(0).max(1),
});
export type Verdict = z.infer<typeof VerdictSchema>;

/** A quiet answer is only trusted this sure: a wrongly quiet watch hides the very thing it was set to catch. */
export const MIN_CONFIDENCE = 0.8;
