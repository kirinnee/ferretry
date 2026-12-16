/**
 * WHAT ONE CHECK SAW, and the verdicts a filter may add to it. The daemon runs the probe and builds an observation; this
 * package only judges it. Strict and bounded: probe output is untrusted text from outside.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** Probe text kept for a text rule. Beyond it the daemon clips (see {@link clipObservationText}). */
export const MAX_OBSERVATION_TEXT = 16 * 1024;

/**
 * Clips probe output to what an observation may carry and SAYS SO. A clipped reading is not the whole reading: a rule
 * that depends on the missing tail (an `ERROR` line at the very end) cannot call it clear, so the flag travels with the
 * text. A phrase FOUND in the kept text is settled either way (it is in the whole text too); only a phrase NOT found is
 * doubt, sent down the doubt path instead of read as absent from the whole.
 */
export const clipObservationText = (raw: string): { readonly text: string; readonly truncated: boolean } =>
  raw.length <= MAX_OBSERVATION_TEXT
    ? { text: raw, truncated: false }
    : { text: raw.slice(0, MAX_OBSERVATION_TEXT), truncated: true };

/**
 * What a reading may be CALLED in the wake line. A fixed list owned here, never text from the probe: the wake line is read
 * by a ferret, so a name the probe chose could say anything. A label or unit outside these lists still parses (the
 * reading is real) and is printed as a plain number.
 */
export const METRIC_LABELS = [
  'p50',
  'p90',
  'p95',
  'p99',
  'latency',
  'duration',
  'errors',
  'failures',
  'requests',
  'count',
  'size',
  'age',
] as const;
export const METRIC_UNITS = ['ms', 's', 'percent', 'count', 'bytes', 'errors'] as const;
export type MetricLabel = (typeof METRIC_LABELS)[number];
export type MetricUnit = (typeof METRIC_UNITS)[number];

/** The label, only when it is one of {@link METRIC_LABELS}. */
export const knownMetricLabel = (label: string | undefined): MetricLabel | undefined =>
  METRIC_LABELS.find(known => known === label);
/** The unit, only when it is one of {@link METRIC_UNITS}. */
export const knownMetricUnit = (unit: string | undefined): MetricUnit | undefined =>
  METRIC_UNITS.find(known => known === unit);

/** Longest label or unit an observation carries; it is data about the probe, never printed unless it is known. */
const MAX_METRIC_NAME = 64;

export const ObservationSchema = z.strictObject({
  /** When the check finished. */
  at: InstantSchema,
  /** `error` and `timeout` mean the probe itself failed: there is nothing to judge. */
  status: z.enum(['ok', 'error', 'timeout']),
  exitCode: z.number().int().optional(),
  /** The number a threshold rule reads (a p99, a count). */
  value: z.number().finite().optional(),
  /**
   * What `value` is called and measured in. The wake line prints them only when they are in {@link METRIC_LABELS} and
   * {@link METRIC_UNITS}; anything else is carried but never shown.
   */
  label: z.string().min(1).max(MAX_METRIC_NAME).optional(),
  unit: z.string().min(1).max(MAX_METRIC_NAME).optional(),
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
