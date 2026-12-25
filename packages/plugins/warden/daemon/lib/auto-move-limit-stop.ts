/**
 * NOBODY CAN TAKE IT: a ferret that is CUT at its login's limit, whose login no other login can replace, is one open stop of
 * the Warden's stops ladder (`contract/stops.ts`): its lead is asked first, then the next above, then the ferret the owner drives,
 * and only then ONE item for the owner, with what is left, when the limit resets and the choices (wait for the reset, another
 * model, stop it). Owner, 2026-12-24: "if cannot move out, propagate to parent etc etc".
 *
 * This file makes that stop and reports it; `auto-move-service.ts` calls it once the episode is known. It decides nothing else:
 * who is asked, for how long and when the owner is due belong to the ladder. A ferret that is only NEAR its limit is not cut and is
 * never reported here (`auto-move-near.ts`).
 *
 * The report comes BEFORE any telling. When no ladder is there (the port is absent), or a report fails, the ferret's lead hears it
 * the way it always did (`lead-teller.ts`), so a stop is never left unheard for want of the ladder.
 */
import type { StopInput } from '../../contract/stops.ts';
import type { AutoMoveMemory } from './auto-move.ts';
import { isoFromMs, pacificOf } from './time.ts';

/** The one door's `report`: the Warden's own stops use the same one every plugin does. */
export interface LimitStopPort {
  report(stop: StopInput): Promise<{ readonly id: number }>;
  /** The reporter says the stop is over by itself; an unknown or settled key is nothing. */
  settle(key: string, why: string): Promise<void>;
}

/** What is known about a ferret that is cut and cannot be moved. */
export interface LimitStopFacts {
  readonly ferret: { readonly id: string; readonly name?: string };
  /** The login that hit its limit. */
  readonly login: string;
  /** Why it counts as cut ("rate limited"), as the move's own words say it. */
  readonly because: string;
  /** What each other login said when it was looked at (`triedLine`); absent: nothing was looked at. */
  readonly tried?: string;
  /** The move episode: a new limit, or a new sign-in, is a new stop. */
  readonly episode: string;
  readonly nowMs: number;
  /** When the limit resets, if a reading showed it (epoch ms, in the future). */
  readonly resetAt?: number;
  /** The Warden resumes the ferret by itself at the reset. */
  readonly resumesItself?: boolean;
}

/** The plugin id the stop is reported under. */
const LIMIT_STOP_BY = 'warden';

/** One key per ferret and episode: reporting it again (every sweep, every restart) changes nothing. */
const limitStopKey = (ferretId: string, episode: string): string =>
  `${LIMIT_STOP_BY}.limit:${ferretId}:${episode.replaceAll(/\s+/gu, '_').slice(0, 120)}`;

/** The choices, as commands where there is one. Same words as the lead's own report (`lead-report.ts`). */
function limitStopChoices(facts: LimitStopFacts): readonly string[] {
  const { ferret, login } = facts;
  const wait =
    facts.resetAt === undefined
      ? []
      : [
          facts.resumesItself === true
            ? `Wait until ${pacificOf(facts.resetAt)}, when ${login}'s limit resets: the Warden resumes it by itself`
            : `Wait until ${pacificOf(facts.resetAt)}, when ${login}'s limit resets, then resume it: fy resume ${ferret.id}`,
        ];
  return [
    ...wait,
    `Move it to another model or login that has room: fy recommend, then fy ferret move ${ferret.id} -a <runtime>`,
    `Stop it: fy stop ${ferret.id}`,
  ];
}

/** The one line of what happened, what is left and when it comes back. */
function limitStopSentence(facts: LimitStopFacts): string {
  const name = facts.ferret.name ?? 'A ferret';
  const left =
    facts.tried === undefined || facts.tried === ''
      ? 'No other login can take it.'
      : `No other login can take it: ${facts.tried}`;
  const reset =
    facts.resetAt === undefined
      ? 'No reset time was shown.'
      : `${facts.login}'s limit resets at ${pacificOf(facts.resetAt)}.`;
  return `${name} is at the limit of ${facts.login} (${facts.because}) and cannot go on. ${left} ${reset}`;
}

/** The stop the ladder is handed; the ladder asks the ferret's parents, which it reads from the ferret's own record. */
function limitStop(facts: LimitStopFacts): StopInput {
  return {
    key: limitStopKey(facts.ferret.id, facts.episode),
    kind: 'paused',
    by: LIMIT_STOP_BY,
    at: isoFromMs(facts.nowMs),
    ferrets: [{ id: facts.ferret.id, name: facts.ferret.name ?? '' }],
    sentence: limitStopSentence(facts),
    canDo: [...limitStopChoices(facts)],
  };
}

/**
 * `reported`: the ladder has it, so the lead must not also be told by the old route. `none`: no ladder, tell as before.
 * `failed`: the report did not go through, so tell as before; the next sweep reports again under the same key.
 */
export type LimitStopOutcome = 'reported' | 'none' | 'failed';

/** Report the stop through the door, masking what the move's facts carry first. Total: never throws. */
export async function reportLimitStop(
  port: LimitStopPort | undefined,
  facts: LimitStopFacts,
  mask?: (text: string) => Promise<string>,
): Promise<LimitStopOutcome> {
  if (port === undefined) return 'none';
  try {
    const tried =
      facts.tried === undefined || mask === undefined ? facts.tried : await mask(facts.tried).catch(() => undefined);
    // Text that cannot be masked is dropped, never sent raw.
    await port.report(limitStop({ ...facts, ...(tried === undefined ? { tried: '' } : { tried }) }));
    return 'reported';
  } catch {
    return 'failed';
  }
}

/** The episodes this sweep ended: a ferret whose limit episode was in the ledger before the sweep and is not the same one after it. */
function endedLimitStops(before: AutoMoveMemory, after: AutoMoveMemory): readonly string[] {
  return Object.entries(before.sessions).flatMap(([id, session]) => {
    const key = session.failedMoves?.key;
    return key === undefined || after.sessions[id]?.failedMoves?.key === key ? [] : [limitStopKey(id, key)];
  });
}

/**
 * Tell the ladder that the limit is over (the ferret was moved, resumed, stopped or gone): without it the stop would climb to the
 * owner for a ferret that is working again. Total; a key the ladder never had is nothing to it.
 */
export async function settleLimitStops(
  port: LimitStopPort | undefined,
  before: AutoMoveMemory,
  after: AutoMoveMemory,
): Promise<void> {
  if (port === undefined) return;
  for (const key of endedLimitStops(before, after))
    await port.settle(key, 'its limit is over: it was moved, resumed, stopped or is gone').catch(() => undefined);
}
