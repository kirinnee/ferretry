import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * WHICH WORDS OF FERRETRY'S OWN RULES A FERRET HAS READ: `state/ferrets/<ferret>/rules-read.json`, a fingerprint per section and never a word.
 *
 * Its own small file beside `launch-record.json`, and the daemon's alone: nothing outside Ferrets reads it, so its shape is not published (the two
 * schemas stay unexported, or every open page would ask for an update when they change). It belongs to ONE launch, the one of the instant `at`. Any other
 * launch since (one by an older version writes no such file) makes it count for nothing, and the sizes of that launch's record stand in for it.
 */
const RuleSchema = z.strictObject({ name: z.string().min(1).max(120), digest: z.string().min(1).max(20) });
const RulesReadSchema = z.strictObject({
  /** The launch it belongs to: the `at` of its launch record. */
  at: InstantSchema,
  /** The rules as the ferret read them last. One that is known by its size alone stands in the launch record only. */
  rules: z.array(RuleSchema).max(200),
  /**
   * The one line that says some rules are others now: for which words it was left, and whether the ferret has `read` them
   * (`fy instructions --text changed`). The next change then starts from these.
   */
  told: z
    .strictObject({ note: z.string().max(20), rules: z.array(RuleSchema).max(200), read: z.boolean() })
    .optional(),
});
export type RulesRead = z.infer<typeof RulesReadSchema>;
export type RuleRead = z.infer<typeof RuleSchema>;

export const FerretRulesReadFiles = defineState({
  name: 'rules-read',
  path: '*/rules-read.json',
  store: 'json',
  format: 1,
  schema: RulesReadSchema,
  maxBytes: 128 * 1024, // at most 400 fingerprints of ~170 bytes
  mode: 0o600,
  onDamaged: {
    narrower: 'a damaged rules-read.json reads as none, so the ferret is compared by the sizes of its launch record',
  },
});
