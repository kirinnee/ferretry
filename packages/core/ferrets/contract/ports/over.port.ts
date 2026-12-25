import type { FerretId } from '@ferretry/kernel/contract';
import type { TurnQuestionAsker, TurnQuestionClaim, WaitedAnswer } from '../over-without-done.ts';

/** The one judge of "a helper's turn is over and it never said done" (`over-without-done.ts`), lent to `fy wait` and the rounds. */
export interface OverApi {
  /**
   * Additive: somebody waits for `ferret` for `forSeconds` more (5 to 120; the lease lives in memory only), and what the judge
   * says now: whether the question was asked for this launch's present turn, and the word when the first turn that ended after
   * the question was DELIVERED ended without done. The same right as reading the ferret's summary (`mayTouch` for a ferret
   * caller). `undefined` for a ferret this daemon does not know. The member is optional only because every slice of the port is
   * (a test fake supplies the few it needs); the real Ferrets always has it.
   */
  waited?(ferret: FerretId, forSeconds: number, caller?: FerretId): Promise<WaitedAnswer | undefined>;
  /**
   * Additive (the Warden's, and the judge's own): claims the one question of the ferret's PRESENT turn for `by`. `taken` is
   * answered to the first caller only (atomic per ferret, and written down BEFORE it is answered): ask now. `held` means
   * somebody has this turn's question already. `unknown` means it could not be read or written: do not ask. The Warden's claim
   * is spent after ONE end of a turn of the launch (`WARDEN_CLAIM_ENDS`), the judge's own after two counted from the delivery
   * of its question (`TURN_ENDS_HOLDING_A_CLAIM`); a new launch frees either at once.
   */
  claimTurnQuestion?(ferret: FerretId, by: TurnQuestionAsker): Promise<TurnQuestionClaim>;
}
