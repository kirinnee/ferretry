/**
 * THE WATCH SPEC (work-model "Watch"): what Ferretry probes, how often, for how long, what counts as "something
 * happened", and which ferret hears about it. One strict zod schema at the boundary so a typo is refused instead of
 * silently never waking anyone. Pure data: the timer and the probe runner are the daemon's, not this file's.
 *
 * A watch only NOTIFIES. Nothing in this spec (or in anything derived from it) names a card action; what to do about a
 * wake is the lead's decision.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** A probe cannot run more often than this: below it the timer is a busy loop, not a watch. */
export const MIN_EVERY_SEC = 30;
/** A watch that checks less than monthly is a reminder, not a watch. Bounded so a typo cannot become "never". */
export const MAX_EVERY_SEC = 30 * 24 * 60 * 60;
/** One probe may run this long at most (the daemon kills it and the check counts as a timeout). */
export const MAX_TIMEOUT_SEC = 300;

export const ProbeKindSchema = z.enum(['command', 'http', 'file', 'github']);
export type ProbeKind = z.infer<typeof ProbeKindSchema>;

const HttpTargetSchema = z.url({ protocol: /^https?$/u });

export const ProbeSchema = z
  .strictObject({
    kind: ProbeKindSchema,
    /** A command line, a URL, a path or a `owner/repo` query, by kind. Never a secret: use `${secret:NAME}`. */
    target: z.string().min(1).max(2048),
    timeoutSec: z.number().int().min(1).max(MAX_TIMEOUT_SEC),
  })
  .refine(probe => probe.kind !== 'http' || HttpTargetSchema.safeParse(probe.target).success, {
    message: 'an http probe needs an http(s) URL',
    path: ['target'],
  });
export type Probe = z.infer<typeof ProbeSchema>;

/** Longest regex a rule may carry; a long pattern is a program, not a rule. */
export const MAX_PATTERN_LENGTH = 200;

const validPattern = (pattern: string): boolean => {
  try {
    new RegExp(pattern, 'u');
    return true;
  } catch {
    return false;
  }
};

/** The fixed rules (point 3): each is decided by the code, never by a model. */
export const WatchRuleSchema = z.discriminatedUnion('kind', [
  /** Wakes when a command probe exits non-zero. */
  z.strictObject({ kind: z.literal('exit-nonzero') }),
  /** Wakes when the observed number is past the limit (equal to the limit passes). */
  z.strictObject({ kind: z.literal('threshold'), op: z.enum(['above', 'below']), limit: z.number().finite() }),
  /** Wakes when the probe text matches (`on: 'match'`, the default) or fails to match (`on: 'absent'`). */
  z.strictObject({
    kind: z.literal('regex'),
    pattern: z.string().min(1).max(MAX_PATTERN_LENGTH).refine(validPattern, 'not a valid regular expression'),
    on: z.enum(['match', 'absent']).default('match'),
  }),
  /** Wakes when the observation's fingerprint differs from the last good check's. */
  z.strictObject({ kind: z.literal('changed') }),
]);
export type WatchRule = z.infer<typeof WatchRuleSchema>;

/** `:agent` or a bare ferret name: the one ferret that hears the wake. */
export const FerretRefSchema = z.string().regex(/^:?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u, 'a ferret reference');

/** Until an instant, or for ever. `forever` never passes: only a stop ends it. */
export const WatchWindowSchema = z.union([z.literal('forever'), z.strictObject({ until: InstantSchema })]);
export type WatchWindow = z.infer<typeof WatchWindowSchema>;

export const WatchSpecSchema = z
  .strictObject({
    probe: ProbeSchema,
    everySec: z.number().int().min(MIN_EVERY_SEC).max(MAX_EVERY_SEC),
    window: WatchWindowSchema,
    rules: z.array(WatchRuleSchema).max(16),
    wake: FerretRefSchema,
    /** Ask the decision API (the one Warden configures) when the fixed rules leave a doubt. */
    decisionApi: z.boolean(),
    /** Ask the cheap model when the rules and the API leave a doubt. */
    modelFilter: z.boolean(),
  })
  .refine(watch => watch.probe.timeoutSec <= watch.everySec, {
    message: 'a probe must finish before the next one is due',
    path: ['probe', 'timeoutSec'],
  })
  .refine(watch => watch.rules.length > 0 || watch.decisionApi || watch.modelFilter, {
    message: 'a watch with no rule and no filter would wake on every check',
    path: ['rules'],
  })
  .refine(watch => watch.probe.kind === 'command' || watch.rules.every(rule => rule.kind !== 'exit-nonzero'), {
    message: 'exit-nonzero only fits a command probe',
    path: ['rules'],
  });
export type WatchSpec = z.infer<typeof WatchSpecSchema>;
