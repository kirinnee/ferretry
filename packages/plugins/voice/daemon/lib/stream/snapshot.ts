import type { StreamSnapshot, StreamState, TurnOutcome } from '../../../contract/index.ts';

/** Where a stream is in its turn loop (the snapshot's `state` names these, with `muted` and `listening` on top). */
export type Phase = 'loading' | 'idle' | 'hearing' | 'working';

/** The state a snapshot reports: a muted phone is `muted` whatever the phase, and an idle machine is `listening`. */
export const stateOf = (phase: Phase, muted: boolean): StreamState => {
  if (phase === 'loading') return 'loading';
  if (muted) return 'muted';
  return phase === 'idle' ? 'listening' : phase;
};

/** What one snapshot is made of, read off the stream at the moment a unit goes down. */
export interface SnapshotFacts {
  readonly state: StreamState;
  readonly nonce: string;
  readonly turn: number;
  /** Where the turn began on the audio timeline; only a device on that timeline (`timeline: 1`) reads it. */
  readonly began: number | undefined;
  readonly timeline: number | undefined;
  /** The open turn is being decided late, and this page asked to be told (`behind: 1` in its start record). */
  readonly behind: boolean;
  readonly last: TurnOutcome | undefined;
  readonly scanned: number;
  /** The speaker lock's own keys for this turn (its snapshot part). */
  readonly speaker: Pick<StreamSnapshot, 'speaker'>;
  readonly fatal: { readonly code: string; readonly message: string } | undefined;
}

/** One snapshot: always parseable alone, carrying a fresh nonce. */
export const snapshotOf = (facts: SnapshotFacts): StreamSnapshot => ({
  v: 2,
  state: facts.state,
  nonce: facts.nonce,
  turn: facts.turn,
  // Only a device on the audio timeline reads `began`: an older page refuses a snapshot key it does not know (review 3361).
  ...(facts.began === undefined || facts.timeline !== 1 ? {} : { began: facts.began }),
  ...(facts.behind ? { behind: true as const } : {}),
  ...(facts.last === undefined ? {} : { last: facts.last }),
  scanned: facts.scanned,
  ...facts.speaker,
  ...(facts.fatal === undefined ? {} : { error: facts.fatal }),
});
