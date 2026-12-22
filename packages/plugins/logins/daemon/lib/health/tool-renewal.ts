/**
 * The tools group's rule, pure (W1-20 part B, Registry REG-W4c): for ONE installed tool, whether the refresher looks at it at all,
 * how long its sign-in has left, and when it is due. No clock, no port, no command: the only inputs are facts and two instants.
 *
 * ## What the Registry entry tells (handed over by the Tools plugin's renewal source, `contract/renewal-sources.ts`)
 * - `selfMaintaining`: the tool renews itself; only watched, never touched.
 * - `expiry: 'never'`: nothing to renew.
 * - `timeLeft.command`: a command that prints the seconds left, nothing else. The Tools plugin runs it and reads its answer STRICTLY
 *   (`parseSecondsLeft`, in this plugin's contract): anything else is "unknown", and unknown is never read as "fine".
 * - `expiry: { every }` with no command: the end is estimated from the last sign-in.
 * - A tool with none of these has no entry to go by, so it is not renewed early (Warden catches its failure).
 */
import type { RenewalExpiry, ToolRenewalInstall } from '../../../contract/index.ts';
import { renewalDueAt } from './renewal.ts';

/** What the refresher knows of one installed tool: names, the Registry entry's rule, and when it was last signed in. Never a value. */
export interface ToolFacts {
  /** `<project id>/<tool>/<install>`: unique and stable. */
  readonly key: string;
  /** `aws · work`: what a warning and a row call it. */
  readonly label: string;
  readonly project: string;
  readonly tool: string;
  readonly install: string;
  /** The immutable Registry revision selected by this project, absent on an unversioned install. */
  readonly packageRevision?: string;
  /** Only an `ok` sign-in is watched: `needed` has nothing to renew yet and `skipped` was left alone on purpose. */
  readonly signIn: 'needed' | 'ok' | 'skipped';
  /** When this install was last signed in (epoch ms), when it says. */
  readonly signedInAt?: number;
  readonly expiry: RenewalExpiry;
  readonly selfMaintaining: boolean;
  /** The Registry entry's time-left command (argv, no shell), when it has one. */
  readonly timeLeft?: readonly string[];
  /** The install exactly as the renewal source listed it: handed back verbatim when its time left is asked. */
  readonly listed: ToolRenewalInstall;
}

/** Why a tool is not looked at: the one closed word the surfaces and tests use. */
export type ToolSkip = 'sign_in' | 'self_maintaining' | 'never_expires';

/** Whether the refresher walks past this tool without a read, and why. The order is the contract: sign-in, self-renewing, never. */
export function toolSkip(facts: Pick<ToolFacts, 'signIn' | 'selfMaintaining' | 'expiry'>): ToolSkip | undefined {
  if (facts.signIn !== 'ok') return 'sign_in';
  if (facts.selfMaintaining) return 'self_maintaining';
  if (facts.expiry === 'never') return 'never_expires';
  return undefined;
}

/**
 * When this tool's sign-in ends (epoch ms), or `undefined` when that cannot be told. A read time-left wins; without a command
 * the end is the last sign-in plus the entry's `every`.
 */
export function expiresAtOf(
  facts: Pick<ToolFacts, 'expiry' | 'signedInAt'>,
  secondsLeft: number | undefined,
  now: number,
): number | undefined {
  if (secondsLeft !== undefined) return now + secondsLeft * 1_000;
  if (facts.expiry === 'never' || facts.signedInAt === undefined) return undefined;
  const life = facts.expiry.everyMs;
  return life === undefined ? undefined : facts.signedInAt + life;
}

/**
 * When a renewal is due: the shared rule (80 % of the sign-in's life or {@link RENEW_LEAD_MS} before it ends, whichever is first).
 * The issue time is the end minus the entry's `every`, so a read time-left and an estimate use one rule.
 */
export function toolDueAt(facts: Pick<ToolFacts, 'expiry'>, expiresAt: number): number {
  const life = facts.expiry === 'never' ? undefined : facts.expiry.everyMs;
  // `renewalDueAt` answers `undefined` only without an expiry, and there is one here.
  return renewalDueAt({ expiresAt, ...(life === undefined ? {} : { issuedAt: expiresAt - life }) }) as number;
}
