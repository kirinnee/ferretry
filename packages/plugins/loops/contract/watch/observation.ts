/**
 * WHAT ONE CHECK SAW, and the verdicts a filter may add to it. The daemon runs the probe and builds an observation; this
 * package only judges it. Strict and bounded: probe output is untrusted text from outside.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** Probe text kept for a regex rule. Beyond it the daemon clips (see {@link clipObservationText}). */
export const MAX_OBSERVATION_TEXT = 16 * 1024;

/**
 * Clips probe output to what an observation may carry and SAYS SO. A clipped reading is not the whole reading: a rule
 * that depends on the missing tail (an `ERROR` line at the very end) cannot call it clear, so the flag travels with the
 * text and the rules send an unproven answer down the doubt path instead of reading the prefix as the whole.
 */
export const clipObservationText = (raw: string): { readonly text: string; readonly truncated: boolean } =>
  raw.length <= MAX_OBSERVATION_TEXT
    ? { text: raw, truncated: false }
    : { text: raw.slice(0, MAX_OBSERVATION_TEXT), truncated: true };

/** A metric name or unit as one token: `p99`, `ms`, `req/s`, `%`. No spaces, so it cannot carry a sentence. */
const METRIC_TOKEN = /^[A-Za-z0-9%][A-Za-z0-9._%/-]{0,31}$/u;

export const ObservationSchema = z.strictObject({
  /** When the check finished. */
  at: InstantSchema,
  /** `error` and `timeout` mean the probe itself failed: there is nothing to judge. */
  status: z.enum(['ok', 'error', 'timeout']),
  exitCode: z.number().int().optional(),
  /** The number a threshold rule reads (a p99, a count). */
  value: z.number().finite().optional(),
  /**
   * What `value` is, for the wake line: `p99`. One short token, never a phrase: it comes from outside and is printed
   * in the wake line, so the schema keeps it a metric name.
   */
  label: z.string().regex(METRIC_TOKEN, 'a label is one short token such as p99').optional(),
  unit: z.string().regex(METRIC_TOKEN, 'a unit is one short token such as ms').optional(),
  text: z.string().max(MAX_OBSERVATION_TEXT).optional(),
  /** True when `text` is only the start of what the probe printed (see {@link clipObservationText}). */
  truncated: z.boolean().optional(),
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
