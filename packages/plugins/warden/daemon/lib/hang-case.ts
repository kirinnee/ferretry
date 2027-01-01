/**
 * A FERRET THAT HANGS IS ONE CASE, told one way: to its lead, then the lead above, and at the very end ONE quiet notice for the owner
 * (`lead-teller.ts`, `chat-leads.ts`). The sweep sees the same ferret as a flag (`agent_frozen`, `sus_*`) and would tell the owner a
 * second time, and first; this says when it does not.
 *
 * Pure: the state and the clock arrive as arguments.
 */
import type { WardenAnomaly, WardenAnomalyKind } from './detect.ts';
import { wardenEscalationSourceRef } from './escalation.ts';
import type { WardenRuntimeState } from './state.ts';
import { instantMs } from './time.ts';

/** The flags that all say of a ferret in the middle of a turn: it shows no sign of life. */
const HANG_KINDS: ReadonlySet<WardenAnomalyKind> = new Set(['agent_frozen', 'sus_thinking', 'sus_subprocess']);

/** How long after its last act the stuck ladder may still be busy with a ferret it has told nobody about. Later the flag speaks again. */
export const LADDER_BUSY_MS = 30 * 60_000;

type Seen = Pick<WardenAnomaly, 'sessionId' | 'kind' | 'fleetKey'>;

/** Whether the flag says of one ferret that it hangs. */
export const saysItHangs = (flag: Seen): boolean => flag.fleetKey === undefined && HANG_KINDS.has(flag.kind);

/** Whether the stuck ladder has this case: it told the lead (or the owner, where nobody leads), or it acted on it a short while ago. */
export function ladderHasCase(state: Pick<WardenRuntimeState, 'recoveryEpisodes'>, flag: Seen, nowMs: number): boolean {
  if (!saysItHangs(flag)) return false;
  const row = state.recoveryEpisodes?.[flag.sessionId];
  if (row === undefined) return false;
  if (row.told === true) return true;
  const acted = instantMs(row.lastActAt ?? row.pressedAt ?? row.at);
  return acted !== undefined && nowMs - acted < LADDER_BUSY_MS;
}

/** The subjects (`<ferret>|<source ref>`) of the owner's own items that say a ferret hangs, which this sweep has no flag for. */
export function unflaggedHangs(
  state: Pick<WardenRuntimeState, 'notified' | 'recoveryEpisodes'>,
  flags: readonly Seen[],
  nowMs: number,
): readonly { readonly subject: string; readonly ferret: string; readonly sourceRef: string }[] {
  const found = Object.keys(state.notified ?? {}).flatMap(subject =>
    [...HANG_KINDS].flatMap(kind => {
      const sourceRef = wardenEscalationSourceRef(kind);
      const ferret = subject.slice(0, -(sourceRef.length + 1));
      return subject === `${ferret}|${sourceRef}` ? [{ subject, ferret, sourceRef, kind }] : [];
    }),
  );
  return found
    .filter(
      ({ ferret, kind }) =>
        !flags.some(flag => flag.sessionId === ferret && flag.kind === kind) &&
        !ladderHasCase(state, { sessionId: ferret, kind }, nowMs),
    )
    .map(({ subject, ferret, sourceRef }) => ({ subject, ferret, sourceRef }));
}

const REPORT = 'warden-lead-report.unanswered.';
const OF_A_STOP = `${REPORT}stopped.`;
/** The key of the owner's notice of one such ferret. It says whether the Warden's own stop (or restart) of it is the news. */
export const hangRef = (id: string, ofStop: boolean): string => `${ofStop ? OF_A_STOP : REPORT}${id}`;
export const refTellsOfStop = (sourceRef: string): boolean => sourceRef.includes(OF_A_STOP);
/** Whether the owner's notice is about a ferret that hangs, and not about a stop. After a restart the key stands around the reference. */
export const refTellsOfHang = (sourceRef: string): boolean => sourceRef.includes(REPORT) && !refTellsOfStop(sourceRef);

/**
 * Whether what was told of a ferret still holds. One that hangs: the ladder keeps its case (a nudge alone is none), or the last sweep saw it frozen; one that does
 * not run hangs no more. The Warden's own stop of it (`ofStop`) is news until it runs again. `marked`: its mark stands (`hangs-told.ts`),
 * which alone knows of it for a while after a restart.
 */
export const stillHangs = (
  state: Pick<WardenRuntimeState, 'recoveryEpisodes' | 'recoveryNotes' | 'lastAnomalies'>,
  ferret: string,
  runs: boolean,
  ofStop: boolean,
  marked = false,
): boolean =>
  runs
    ? marked ||
      state.recoveryEpisodes?.[ferret] !== undefined ||
      state.recoveryNotes?.[ferret]?.told === true ||
      (state.lastAnomalies ?? []).some(flag => flag.kind === 'agent_frozen' && flag.sessionId === ferret)
    : ofStop;
