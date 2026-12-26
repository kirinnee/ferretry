import type { NudgeReceipt } from './remedy.ts';

/** What Ferrets answers to a claim of a turn's one question (`FerretsApi.claimTurnQuestion`). */
export type TurnClaim = 'taken' | 'held' | 'unknown';

/**
 * THE QUESTION IS NOT THE WARDEN'S THIS IDLE: the judge asked already (`held`), or the claim could not be read or written
 * (`unknown`). Nothing was typed and nothing was claimed for the Warden, so the done check takes its write-ahead back and looks
 * again at the next tick, as it does for a question the offline gate refused; it never closes the episode for good.
 */
export class TurnQuestionHeld extends Error {
  constructor() {
    super('this idle’s one question is not the Warden’s');
    this.name = 'TurnQuestionHeld';
  }
}

/**
 * "ARE YOU DONE?" AND THE OVER-JUDGE'S QUESTION ARE NEVER BOTH FOR THE SAME IDLE. Right before the Warden types its question
 * it claims the one question from Ferrets; whoever claimed first has the idle and the other stays quiet. Its own earlier claim
 * is always `taken` again (a question that did not go out is tried again). A claim that is `held` (the judge has it) or
 * `unknown` throws {@link TurnQuestionHeld}. The claim is optional here only because the port's slices are (a test fake of
 * Ferrets supplies the few it needs); the real Ferrets always has it.
 */
export async function askUnlessClaimed(
  claim: (() => Promise<TurnClaim>) | undefined,
  ask: () => Promise<NudgeReceipt>,
): Promise<NudgeReceipt> {
  if (claim !== undefined && (await claim().catch((): TurnClaim => 'unknown')) !== 'taken')
    throw new TurnQuestionHeld();
  return await ask();
}
