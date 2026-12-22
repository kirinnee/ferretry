/**
 * THE LIVE GATE (Surfaces S3): the one check made IMMEDIATELY before each side effect of the stuck ladder — the Escape, the words
 * typed after it, and the stop.
 *
 * Everything the earlier tick decided on may be stale by the time the act happens (the verdict waited in a queue, a state file was
 * written, a person took a terminal), so the gate reads the ferret again, live, and answers WHY THE ACT MUST NOT HAPPEN — or
 * nothing. It fails closed throughout: a read that cannot be made, an answer that is missing or a value that does not parse is a
 * refusal, never a pass. "When in doubt, do nothing."
 *
 * It refuses when: the ferret is not the one the episode began on (launched again since, by the durable launch key AND by any launch
 * heard this run); it is not running, or not an autonomous ferret; it declared a wait, long work (`fy signal working --for`) or
 * that it is done; for Escape, its turn is not being worked (a prompt came back, a question is open); something is asking its owner
 * (a permission request, a dialog, a question); the owner holds anything of it (inputs, a sign-in, a plan, a secret, a terminal
 * or browser that may be theirs); or a fresh look shows it doing anything the last tick did not see.
 *
 * Pure but for its ports.
 */

import type { LadderAct, LadderProof } from './stuck-ladder.ts';
import { notReadyReason } from './checks.ts';
import { instantMs } from './time.ts';

/** What the gate reads of a ferret: only what it decides on. */
export interface GateFerret {
  readonly state: 'starting' | 'working' | 'idle' | 'stopped';
  readonly mode: 'auto' | 'interactive';
  /** A wait it declared. */
  readonly waiting: boolean;
  /** When declared long work ends, as it was declared. */
  readonly workingUntil?: string;
  /** It said `signal done`. */
  readonly finished: boolean;
}

/** What its pane is asking right now, as Ferrets recorded it. */
export interface GatePrompt {
  readonly turnState?: 'working' | 'your-turn' | 'needs-input';
  readonly turnStateAt?: string;
  readonly prompt?: string;
  readonly permissionRequest?: unknown;
  readonly dialog?: unknown;
}

export interface StuckGatePorts {
  /** The ferret as it is now, or `undefined` when it cannot be read. */
  ferret(sessionId: string): Promise<GateFerret | undefined>;
  /** What its pane asks now, or `undefined` when that cannot be read. */
  prompt(sessionId: string): Promise<GatePrompt | undefined>;
  /** Why the owner's hands are on it (any surface), or `undefined`. A check that cannot be made answers a reason. */
  ownerHold(sessionId: string): Promise<string | undefined>;
  /** The launch it is on now (`L<n>`), or `undefined` when unknown. */
  launch(sessionId: string): Promise<string | undefined>;
  /** Whether a launch of it was announced after `ms` (this run, not yet in the durable key). */
  launchedSince(sessionId: string, ms: number): boolean;
  /** Why a FRESH look shows it alive or could not be read, or `undefined` when it shows nothing new. */
  fresh(sessionId: string): Promise<string | undefined>;
  nowMs(): number;
  /** Current compaction grace reported by the three checks. */
  compacting(sessionId: string): boolean;
}

/** Why `act` on this ferret must not happen right now, or `undefined`. */
export async function liveGate(
  ports: StuckGatePorts,
  sessionId: string,
  act: LadderAct,
  episode: LadderProof | undefined,
): Promise<string | undefined> {
  const ferret = await ports.ferret(sessionId);
  if (ferret === undefined) return 'it could not be read';
  if (ferret.state === 'stopped' || ferret.state === 'starting') return 'it is not running';
  if (ferret.mode !== 'auto') return 'it is an interactive ferret';
  if (ferret.waiting) return 'it declared a wait';
  if (ferret.finished) return 'it said it is done';
  if (ferret.workingUntil !== undefined) {
    const until = Date.parse(ferret.workingUntil);
    if (!Number.isFinite(until)) return 'its declared long work could not be read';
    if (ports.nowMs() < until) return 'it declared long work that has not ended';
  }
  // The episode's own launch: an act planned for one launch is never made at another. Escape and the words and the stop all have one.
  const launch = await ports.launch(sessionId);
  if (launch === undefined) return 'its launch could not be told';
  if (episode !== undefined) {
    if (episode.launch !== launch) return 'it was launched again since the episode began';
    const began = Date.parse(episode.at);
    if (!Number.isFinite(began) || ports.launchedSince(sessionId, began))
      return 'it was launched again since the episode began';
  } else if (act !== 'interrupt' && act !== 'nudge') return 'there is no episode for it';
  const asked = await ports.prompt(sessionId);
  if (asked === undefined) return 'what its screen asks could not be read';
  const physical = act !== 'message' && act !== 'nudge';
  const notReady = notReadyReason({ ...asked, compacting: physical && ports.compacting(sessionId) });
  if (notReady !== undefined) return notReady;
  // Escape needs the turn to be worked right now: a prompt that came back is a ferret that finished, not one that is stuck.
  const pickup = act === 'nudge' && episode?.pickup !== undefined;
  if (pickup) {
    if (
      ferret.state !== 'idle' ||
      asked.turnState !== 'your-turn' ||
      instantMs(asked.turnStateAt) !== episode.pickup!.endedAt
    )
      return 'the pick-up ended turn could not be proved';
  } else if ((act === 'interrupt' || act === 'nudge') && (ferret.state !== 'working' || asked.turnState !== 'working'))
    return 'it is not in the middle of a turn';
  // Courtesy nudges go through Mailbox, which waits for the person typing. Holds govern the physical recovery steps.
  const held = act === 'nudge' && !pickup ? undefined : await ports.ownerHold(sessionId);
  if (held !== undefined) return held;
  const fresh = await ports.fresh(sessionId);
  if (fresh !== undefined) return fresh;
  const lastHold = act === 'nudge' && !pickup ? undefined : await ports.ownerHold(sessionId);
  if (lastHold !== undefined) return lastHold;
  if ((await ports.launch(sessionId)) !== launch) return 'it was launched again during the fresh look';
  return notReadyReason({ compacting: physical && ports.compacting(sessionId) });
}
