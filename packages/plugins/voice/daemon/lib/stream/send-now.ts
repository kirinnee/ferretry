import { isStopWordOnly } from '../../../contract/index.ts';
import { VouchedTurns } from './vouched-turns.ts';
import { WorkInterrupts } from './work-interrupts.ts';

/** What a send answers: the ferret has it, or will (`behindBox`: only once the text in its own message box is out of the way), or a code (never a sentence). */
type SendResult = { readonly ok: true; readonly behindBox?: true } | { readonly ok: false; readonly code: string };

/** `now`: the message is the person's WORK STOP, so it ends the ferret's active turn at once (a send-now) instead of waiting behind it. */
export interface SendOptions {
  readonly now?: true;
}

export type SendMessage = (
  ferretId: string,
  message: string,
  sendId: string,
  options?: SendOptions,
) => Promise<SendResult>;

/** WHEN A SEND IS A SEND-NOW, kept out of the deliverer: the turn whose stop word the lock vouches for, and which turns the page interrupted first. */
export class SendNow {
  readonly interrupts = new WorkInterrupts();
  /** The turns whose stop word a speaker reading vouches for while the lock is locked (`SpeakerGate.vouchesStop`), each its own: only such a turn's send may be a send-now. */
  readonly vouched = new VouchedTurns();

  /** Whether a speaker reading vouches for turn `turn`'s stop while the lock is locked (asked once, when the turn ends, before the lock judges it). */
  vouch(turn: number, vouched: boolean): void {
    this.vouched.set(turn, vouched);
  }

  /** Whether turn `turn`'s stop is vouched: `vouched` says so, or it is the turn the lock vouched for at its end. */
  held(turn: number, vouched = false): boolean {
    return vouched || this.vouched.has(turn);
  }

  /**
   * THE ONE PREDICATE for a send-now (also in StopAlone, noteSoon): a stop word alone, vouched by the lock (`locked` + a speaker reading), on a turn the
   * page did not interrupt (`WorkInterrupts`: one turn, at most one work interrupt), ends the ferret's turn NOW. Anything else goes plain.
   */
  forTurn(text: string, turn: number): SendOptions | undefined {
    return isStopWordOnly(text) && this.held(turn) && this.interrupts.claimNow(turn) ? { now: true } : undefined;
  }
}
