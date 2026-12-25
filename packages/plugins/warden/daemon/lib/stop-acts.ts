/**
 * THE WARDEN'S OWN STOPS, as open points (`stop-ladder-service.ts`): a stuck ferret it stopped, a finished one, one a judge's word
 * stopped, one that died and was not started again. The point is written BEFORE the act (so a crash between the act and the message
 * loses nothing) and settled as "did not happen" when the act does not take. The point is the Warden's own; nothing here decides
 * who is asked (that is `stop-points.ts`).
 *
 * An unreadable store means the Warden asks before the act and does NOT stop: {@link recordOwnStop} answers `undefined`, and its caller
 * leaves the ferret as it is.
 */
import type { StopInput } from '../../contract/stops.ts';

/** Why a ferret that died was NOT started again, in words (only the cases where nobody started it and somebody has to decide). */
export function notRestartedWords(why: { readonly code: string; readonly reason?: string }): string {
  const words: Readonly<Record<string, string>> = {
    hourly_cap: 'it already died and was restarted too often this hour',
    breaker_open: 'restarting is paused after repeated failures',
    cooldown: 'it died again soon after a restart',
    too_old: 'it ended too long ago',
    held_too_long: 'a hold on it lasted too long',
    parent_stopped: 'its parent is stopped',
    crash_repeat: 'it keeps crashing',
    lease_held: 'another writer holds its conversation',
    switched_off: 'automatic restart is switched off',
    revive_off: 'automatic restart is switched off',
    resume_not_allowed: 'the Warden may not start it again',
  };
  if (why.code === 'refused') return why.reason ?? 'the start was refused';
  return words[why.code] ?? 'the start was refused';
}

/**
 * Whether a death the Warden did NOT start again is a stop that needs somebody to decide. Not where the Warden starts it again by itself
 * (the brake after a restart of the computer, the hourly cap, the machine busy, the internet down: the revive service says so with
 * `ownerFallback: false`, ONE list for these codes), not where somebody stopped it on purpose, and not where it is unknown whether it runs.
 */
export function diedNeedsDecision(request: {
  readonly ownerFallback?: boolean;
  readonly cause: {
    readonly kind: string;
    readonly doubt?: string;
    readonly outcome?: { readonly status: string; readonly why?: { readonly code: string } };
  };
}): boolean {
  const { cause } = request;
  return (
    cause.kind === 'died' &&
    cause.outcome?.status === 'left' &&
    cause.doubt === undefined &&
    request.ownerFallback !== false &&
    cause.outcome.why?.code !== 'stopped'
  );
}

export type OwnStopKind = 'stuck' | 'finished' | 'judge' | 'died';

/** What the Warden is about to do to which ferret, and why, in its own words. */
export interface OwnStop {
  readonly ferret: string;
  readonly kind: OwnStopKind;
  /** Why, as a sentence (already the words the Warden uses elsewhere); made one line and masked by the ladder. */
  readonly reason: string;
  /** The launch the stop is about (when known): a retry of the same launch is another attempt, not the same point. */
  readonly launch?: string;
  /** What can be done instead of the usual "start it again" (a ferret whose conversation another writer holds is not started by `fy resume`). */
  readonly canDo?: readonly string[];
  /** What tells this stop from another of the same ferret, kept the same across looks: the point is then ONE, however often it is told. */
  readonly onceKey?: string;
}

export interface OwnStopPorts {
  report(stop: StopInput): Promise<unknown>;
  settle(key: string, why: string): Promise<void>;
  /** The ferret's callsign, or `undefined` when it cannot be read. */
  nameOf(ferret: string): Promise<string | undefined>;
  nowMs(): number;
}

const SENTENCE: Readonly<Record<OwnStopKind, (name: string, reason: string) => string>> = {
  stuck: (name, reason) => `${name} was stuck, so the Warden stopped it: ${reason}`,
  finished: (name, reason) => `${name} looked done and did not answer, so the Warden stopped it: ${reason}`,
  judge: (name, reason) => `${name} was stopped on the judge's word: ${reason}`,
  died: (name, reason) => `${name} ${reason}`,
};

/** The open point of one act of the Warden's, as the ladder takes it. Pure. */
export function ownStopOf(
  what: OwnStop,
  name: string,
  nowMs: number,
): { readonly key: string; readonly stop: StopInput } {
  const key =
    what.onceKey === undefined
      ? `warden:${what.kind}:${what.ferret}:${what.launch ?? 'launch'}:${String(nowMs)}`
      : `warden:${what.kind}:${what.ferret}:${what.onceKey}`;
  return {
    key,
    stop: {
      key,
      kind: 'stopped',
      by: 'warden',
      at: new Date(nowMs).toISOString(),
      ferrets: [{ id: what.ferret, name }],
      sentence: SENTENCE[what.kind](name, what.reason),
      canDo: what.canDo === undefined ? [`start it again: fy resume ${what.ferret}`] : [...what.canDo],
      ...(what.kind === 'finished' ? { finished: true } : {}),
    } as StopInput,
  };
}

/**
 * Writes the point before the act. `undefined` when it could not be written (the store, or the Warden being off): the caller does not
 * act. Otherwise the key, to be settled by {@link endOwnStop} when the act did not happen.
 */
export async function recordOwnStop(ports: OwnStopPorts, what: OwnStop): Promise<string | undefined> {
  const name = (await ports.nameOf(what.ferret).catch(() => undefined)) ?? what.ferret;
  const { key, stop } = ownStopOf(what, name, ports.nowMs());
  try {
    await ports.report(stop);
    return key;
  } catch {
    return undefined;
  }
}

/** The act did not happen (declined, moved to another launch, failed): its point is settled so nobody is asked about it. Never throws. */
export async function endOwnStop(ports: OwnStopPorts, key: string): Promise<void> {
  await ports.settle(key, 'it did not happen').catch(() => undefined);
}
