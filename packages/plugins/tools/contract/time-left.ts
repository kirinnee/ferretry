/**
 * Time left on an install's sign-in (REG-W4c). Pure: no IO, no clock of its own. An install's time left is read one of two ways:
 * by the package's time-left script (which prints the seconds left, nothing else), or, with no script, from the sign-in's own
 * date and the package's expiry rule. A reading that is not a plain number of seconds is "could not read time left": the text
 * the script printed is never kept, logged or shown, because the one thing such a script could print by mistake is a token.
 */
import { type Instant, InstantSchema, instantFromEpochMs } from '@ferretry/std';
import { z } from 'zod';
import { everyMs, type ExpiryRule } from './package.ts';

/** How often the runner reads every install's time left. */
export const TIME_LEFT_EVERY_MS = 60_000;
/** A time-left script is a quick read of a cache file: it gets this long, and no more. */
export const TIME_LEFT_TIMEOUT_MS = 10_000;
/** Scripts read at once in one pass: a slow one holds one place, never the whole pass. */
export const TIME_LEFT_CONCURRENCY = 4;
/**
 * A pass starts no new script after this long (the last one started can still take {@link TIME_LEFT_TIMEOUT_MS}), so a pass ends
 * inside the minute and the next one is never behind. An install left out is read first the next time.
 */
export const TIME_LEFT_PASS_MS = 45_000;
/** The longest time left taken as a number (about 31 years): a longer answer is not a count of seconds. */
const MAX_DIGITS = 9;
const SECONDS = new RegExp(`^[0-9]{1,${String(MAX_DIGITS)}}$`, 'u');

/** The seconds a time-left script printed, or `undefined` for anything else (a token, a sentence, a sign, a fraction, nothing). */
export function parseSecondsLeft(output: string): number | undefined {
  const text = output.trim();
  return SECONDS.test(text) ? Number(text) : undefined;
}

/**
 * What is known of one install's time left. `left` carries the instant the sign-in ends and the seconds from now; `never` is a
 * rule that does not expire; `unreadable` is a script that printed nothing usable ("could not read time left"); `unknown` has
 * nothing to count from yet (waiting for sign-in, no reading yet, or no sign-in date to count from). `left` with `unreadableSince`
 * is the last good reading of a script whose latest check could not be read: it is kept for its remaining time.
 */
export const TimeLeftSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('left'),
    via: z.enum(['script', 'rule']),
    secondsLeft: z.number().int().nonnegative(),
    endsAt: InstantSchema,
    /** The latest check could not be read; `endsAt` is the last reading that could. */
    unreadableSince: InstantSchema.optional(),
  }),
  z.strictObject({ kind: z.literal('never') }),
  z.strictObject({ kind: z.literal('unreadable'), at: InstantSchema }),
  z.strictObject({ kind: z.literal('unknown') }),
]);
export type TimeLeft = z.infer<typeof TimeLeftSchema>;

/**
 * What the last run of an install's script came to: the instant the sign-in ends, or that it could not be read (at `at`), in
 * which case `endsAt` is the last good reading, kept until it runs out.
 */
export type ScriptReading =
  | { readonly kind: 'left'; readonly endsAt: Instant }
  | { readonly kind: 'unreadable'; readonly at: Instant; readonly endsAt?: Instant };

/** The reading of a script that printed `seconds` at `nowMs`. */
export const readingOf = (seconds: number, nowMs: number): ScriptReading => ({
  kind: 'left',
  endsAt: instantFromEpochMs(nowMs + seconds * 1000),
});

const leftAt = (via: 'script' | 'rule', endsAt: Instant, nowMs: number, unreadableSince?: Instant): TimeLeft => ({
  kind: 'left',
  via,
  secondsLeft: Math.max(0, Math.floor((Date.parse(endsAt) - nowMs) / 1000)),
  endsAt,
  ...(unreadableSince === undefined ? {} : { unreadableSince }),
});

export interface TimeLeftFacts {
  readonly expiry: ExpiryRule;
  /** The package declares a time-left script. */
  readonly script: boolean;
  /** The tool renews itself: when did a person last sign in says nothing about it. */
  readonly selfMaintaining: boolean;
  /** The package has something to sign in to (its setup is not `none`): only then is `signedInAt` a real sign-in. */
  readonly hasSignIn: boolean;
  readonly signIn: 'needed' | 'ok' | 'skipped';
  /** When a person signed in. */
  readonly signedInAt?: Instant | undefined;
  /** What the script's last run came to; `undefined` before its first run. */
  readonly reading?: ScriptReading | undefined;
}

/**
 * One install's time left at `nowMs`. A script, when the package declares one, is the truth; without one the rule counts from a
 * real sign-in: an install with nothing to sign in to, and a tool that renews itself, have no date to count from (unknown, never
 * "ended"). GAP: nothing on this base writes `signedInAt` after the install is added, so a rule-counted time exists only once a
 * sign-in flow does.
 */
export function timeLeftOf(facts: TimeLeftFacts, nowMs: number): TimeLeft {
  if (facts.signIn === 'needed') return { kind: 'unknown' };
  if (facts.script) {
    if (facts.reading === undefined) return { kind: 'unknown' };
    if (facts.reading.kind === 'left') return leftAt('script', facts.reading.endsAt, nowMs);
    return facts.reading.endsAt === undefined
      ? { kind: 'unreadable', at: facts.reading.at }
      : leftAt('script', facts.reading.endsAt, nowMs, facts.reading.at);
  }
  if (facts.expiry === 'never') return { kind: 'never' };
  if (!facts.hasSignIn || facts.selfMaintaining) return { kind: 'unknown' };
  const every = everyMs(facts.expiry.every);
  if (every === undefined || facts.signedInAt === undefined) return { kind: 'unknown' };
  return leftAt('rule', instantFromEpochMs(Date.parse(facts.signedInAt) + every), nowMs);
}

/**
 * One install's sign-in as the evening list reads it: names and an instant, never a credential. The same shape as the MCP
 * plugin's `OvernightCredential`, spelled here so this contract names no other plugin.
 */
export interface ToolCredentialTime {
  /** An eligible script has not completed a check yet; the evening job retries before freezing its snapshot. */
  readonly pending?: true;
  /** `<project id>/<tool>/<install>`. */
  readonly id: string;
  /** `aws · work` */
  readonly name: string;
  /** Absent when the check could not be read and no earlier reading exists. */
  readonly expiresAt?: string;
  /** The tool renews itself and is on time: only watched. */
  readonly renewable: boolean;
  /** The time-left check could not be read: the list says so instead of naming a time. Always a list entry, self-maintaining or not. */
  readonly unreadable?: true;
}

/**
 * The entry an install makes on the evening list, or `undefined` when it has none. A self-maintaining tool is only watched
 * (`renewable`), but one whose time ran out did not renew: that failure is not renewable and reaches the list. A check that could
 * not be read reaches the list too (`unreadable`, with the last good instant when there is one), self-maintaining or not. An
 * install with nothing to say (never, unknown, waiting for sign-in) has no entry.
 */
export function credentialTimeOf(
  id: string,
  name: string,
  selfMaintaining: boolean,
  left: TimeLeft,
): ToolCredentialTime | undefined {
  if (left.kind === 'unreadable') return { id, name, renewable: false, unreadable: true };
  if (left.kind !== 'left') return undefined;
  const failed = left.unreadableSince !== undefined;
  return {
    id,
    name,
    expiresAt: left.endsAt,
    renewable: selfMaintaining && left.secondsLeft > 0 && !failed,
    ...(failed ? { unreadable: true as const } : {}),
  };
}
