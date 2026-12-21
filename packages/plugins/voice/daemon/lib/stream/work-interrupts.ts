import type { SpeakerSnapshot } from '../../../contract/index.ts';

/**
 * ONE SPOKEN TURN, AT MOST ONE WORK INTERRUPT: who acted first for each turn. The page interrupts the ferret's work on a turn's interim
 * words and says so (`interrupted` frame); the machine's own stop for a turn is a send-now that ends the ferret's active turn. Both on one
 * turn would end the REPLACEMENT work the page's interrupt let start, so whichever acts first owns the turn, whatever the lock says at the
 * moment each decides: the page's frame makes the machine's stop for that turn a plain send, and a send-now makes the page (told in the
 * snapshot's `stoppedNow`) leave that turn alone.
 */

/** How many turns' decisions are remembered: a stop is settled within a turn or two. */
const TURNS_KEPT = 8;

export class WorkInterrupts {
  private readonly page: number[] = [];
  private readonly now: number[] = [];

  private keep(turns: number[], turn: number): void {
    if (turns.includes(turn)) return;
    turns.push(turn);
    if (turns.length > TURNS_KEPT) turns.shift();
  }

  /** The page interrupted the work for turn `turn`. Too late to matter when the machine's send-now for it already went. */
  pageInterrupted(turn: number): void {
    if (!this.now.includes(turn)) this.keep(this.page, turn);
  }

  /**
   * The machine wants to send turn `turn`'s work stop as a send-now: `true` (and the turn is recorded as stopped, the page is told) unless
   * the page interrupted it first. ONCE per turn: a repeat is `false`, so the retry of a send-now that failed goes PLAIN. The Mailbox presses
   * stop BEFORE it delivers (and before it looks at the send id), so a send-now refused after that has already ended the work: a retry that
   * pressed stop again, under the same id or another, would end the replacement work the ferret started since (two interrupts for one turn).
   */
  claimNow(turn: number): boolean {
    if (this.now.includes(turn) || this.page.includes(turn)) return false;
    this.keep(this.now, turn);
    return true;
  }

  /** The machine's send-now for turn `turn` was refused BEFORE the Mailbox pressed stop: nothing ended, so the claim is the turn's again and a retry is still a send-now. */
  giveBack(turn: number): void {
    const at = this.now.indexOf(turn);
    if (at >= 0) this.now.splice(at, 1);
  }

  /** The snapshot's `speaker` key for turn `turn`, with `stoppedNow` while that turn's work stop went as a send-now (the page reads it per turn). */
  mark(key: { readonly speaker?: SpeakerSnapshot }, turn: number): { readonly speaker?: SpeakerSnapshot } {
    return key.speaker === undefined || !this.now.includes(turn)
      ? key
      : { speaker: { ...key.speaker, stoppedNow: turn } };
  }
}
