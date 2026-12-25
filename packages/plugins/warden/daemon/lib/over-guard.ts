import type { NudgeReceipt } from './remedy.ts';

/** What Ferrets answers to a claim of a turn's one question (`FerretsApi.claimTurnQuestion`). */
export type TurnClaim = 'taken' | 'held' | 'unknown';

/**
 * "ARE YOU DONE?" AND THE OVER-JUDGE'S QUESTION ARE NEVER BOTH FOR THE SAME TURN. Right before the Warden types its question
 * it claims the turn's one question from Ferrets; whoever claimed first has the turn and the other stays quiet. A claim that is
 * `held` (the judge asked already) or `unknown` (it could not be read or written) asks nothing: the answer is a receipt that
 * says "not delivered", so the done check closes its episode without a stop, as it does for any question that did not take.
 * The claim is optional here only because the port's slices are (a test fake of Ferrets supplies the few it needs); the real
 * Ferrets always has it.
 */
export async function askUnlessClaimed(
  claim: (() => Promise<TurnClaim>) | undefined,
  ask: () => Promise<NudgeReceipt>,
): Promise<NudgeReceipt> {
  if (claim !== undefined && (await claim().catch((): TurnClaim => 'unknown')) !== 'taken') return { delivered: false };
  return await ask();
}
