import type { FerretId } from '@ferretry/kernel/contract';
import type { TurnQuestionAsker, TurnQuestionClaim, WaitedAnswer } from '../over-without-done.ts';

/** The one judge of "a helper's turn is over and it never said done" (`over-without-done.ts`), lent to `fy wait` and the rounds. */
export interface OverApi {
  /**
   * Additive: somebody waits for `ferret` for `forSeconds` more (5 to 120; the lease lives in memory only), and what the judge
   * says now: whether the question was asked for this piece of work, and the word when the turn that
   * answered it ended without done (the last end after the question was DELIVERED, with nothing typed into the ferret since). A
   * ferret caller must be the ferret itself or one `mayTouch` reaches: stricter than reading a summary. `undefined` for a ferret this daemon does not know. The member is optional only because every slice of the port is
   * (a test fake supplies the few it needs); the real Ferrets always has it.
   */
  waited?(ferret: FerretId, forSeconds: number, caller?: FerretId): Promise<WaitedAnswer | undefined>;
  /**
   * Additive (the Warden's, and the judge's own): claims the one question of the ferret's PRESENT turn for `by`. `taken` is
   * answered to the first caller only (atomic per ferret, and written down BEFORE it is answered): ask now. `held` means
   * somebody has this idle's question already. `unknown` means it could not be read or written: do not ask. A claim of the OTHER
   * asker is spent as soon as the ferret's present idle BEGAN (the registry's `stateAt`) after that question was handed over,
   * so it needs no report and survives a restart; a new launch frees any claim at once.
   */
  claimTurnQuestion?(ferret: FerretId, by: TurnQuestionAsker): Promise<TurnQuestionClaim>;
}
