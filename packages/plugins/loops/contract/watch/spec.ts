/**
 * THE WATCH SPEC (work-model "Watch"): what Ferretry probes, how often, for how long, what counts as "something
 * happened", and which ferret hears about it. One strict zod schema at the boundary so a typo is refused instead of
 * silently never waking anyone. Pure data: the timer and the probe runner are the daemon's, not this file's.
 *
 * A watch only NOTIFIES. Nothing in this spec (or in anything derived from it) names a card action; what to do about a
 * wake is the lead's decision.
 */
import { FerretIdSchema, FerretNameSchema } from '@ferretry/core-ferrets/contract';
import { type Instant, InstantSchema } from '@ferretry/std';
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

/** Longest phrase a text rule may carry; a long phrase is a document, not a rule. */
export const MAX_PHRASE_LENGTH = 200;

const PhraseSchema = z.string().min(1).max(MAX_PHRASE_LENGTH);

/**
 * The fixed rules (point 3): each is decided by the code, never by a model. The text rules are LITERAL: an exact
 * substring, optionally ignoring case. Anything fuzzier is the decision API's or the model filter's job, so no rule can
 * run away on probe output and none needs a clock.
 */
export const WatchRuleSchema = z.discriminatedUnion('kind', [
  /** Wakes when a command probe exits non-zero. */
  z.strictObject({ kind: z.literal('exit-nonzero') }),
  /** Wakes when the observed number is past the limit (equal to the limit passes). */
  z.strictObject({ kind: z.literal('threshold'), op: z.enum(['above', 'below']), limit: z.number().finite() }),
  /** Wakes when the probe text contains the phrase. */
  z.strictObject({ kind: z.literal('contains'), text: PhraseSchema, ignoreCase: z.boolean().default(false) }),
  /** Wakes when the probe text does NOT contain the phrase. */
  z.strictObject({ kind: z.literal('not-contains'), text: PhraseSchema, ignoreCase: z.boolean().default(false) }),
  /** Wakes when the observation's fingerprint differs from the last good check's. */
  z.strictObject({ kind: z.literal('changed') }),
]);
export type WatchRule = z.infer<typeof WatchRuleSchema>;

/**
 * The one ferret that hears the wake, written the way Ferrets resolves an address (`resolveAgentAddress`): a NAME with
 * an optional leading `:` (the composer's `:aniya`), or a bare session ID. The colon belongs to the name branch only: an
 * id never carries one, so `:<id>` is a name that no ferret holds, and is refused unless it is also a good name. What a
 * good name or id looks like is Ferrets' (`FerretNameSchema`, `FerretIdSchema`), asked here and never restated.
 * Named `WakeTargetSchema` because the board's `FerretRefSchema` is a different, looser fact.
 */
export const WakeTargetSchema = z.string().refine(value => {
  const name = value.startsWith(':') ? value.slice(1) : value;
  const isName = name === name.trim() && FerretNameSchema.safeParse(name).success;
  return isName || FerretIdSchema.safeParse(value).success;
}, 'a ferret name (after an optional ":") or a ferret id');

/**
 * Until an instant, or for ever. `forever` never passes: only a stop ends it. `{}` (no end) is the same as
 * `'forever'` and is read as such, so the timer and the window report see one representation.
 */
export const WatchWindowSchema = z
  .union([z.literal('forever'), z.strictObject({ until: InstantSchema.optional() })])
  .transform((window): 'forever' | { readonly until: Instant } =>
    window === 'forever' || window.until === undefined ? 'forever' : { until: window.until },
  );
export type WatchWindow = z.output<typeof WatchWindowSchema>;

export const WatchSpecSchema = z
  .strictObject({
    probe: ProbeSchema,
    everySec: z.number().int().min(MIN_EVERY_SEC).max(MAX_EVERY_SEC),
    window: WatchWindowSchema,
    rules: z.array(WatchRuleSchema).max(16),
    wake: WakeTargetSchema,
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
