import type { FerretId } from '@ferretry/kernel/contract';
import type { TurnQuestionAsker, TurnQuestionClaim, WaitedAnswer } from '../over-without-done.ts';

/** The one judge of "a helper's turn is over and it never said done" (`over-without-done.ts`), lent to `fy wait` and the rounds. */
export interface OverApi {
  /**
   * Additive: somebody waits for `ferret` for `forSeconds` more (5 to 120; the lease lives in memory only), and what the judge
   * says now: whether the question was asked for this launch's present turn, and the word when the first turn that ended after
   * the question was DELIVERED ended without done. The same right as reading the ferret's summary (`mayTouch` for a ferret
   * caller). `undefined` for a ferret this daemon does not know. A daemon without the judge has no such method and a caller
   * behaves as it always did.
   */
  waited?(ferret: FerretId, forSeconds: number, caller?: FerretId): Promise<WaitedAnswer | undefined>;
  /**
   * Additive (the Warden's, and the judge's own): claims the one question of the ferret's PRESENT turn for `by`. `taken` is
   * answered to the first caller only (atomic per ferret, and written down BEFORE it is answered): ask now. `held` means
   * somebody has this turn's question already. `unknown` means it could not be read or written: do not ask. A claim holds until
   * two turns of the same launch have ended after it (`TURN_ENDS_HOLDING_A_CLAIM`); a new launch frees it at once.
   */
  claimTurnQuestion?(ferret: FerretId, by: TurnQuestionAsker): Promise<TurnQuestionClaim>;
}
