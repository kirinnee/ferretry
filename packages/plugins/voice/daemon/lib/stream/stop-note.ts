import type { SendOptions } from './send-now.ts';
import type { ReplyOut } from './reply-out.ts';
import type { WorkInterrupts } from './work-interrupts.ts';

/**
 * WHETHER THE PERSON'S BARE STOP IS A STOP, kept out of the deliverer: the page's hush while a turn is heard, and the cut-off
 * note that goes alone with the instruction to wait. It is the person's only when the page acted on it (a hush) or names the turn.
 */
export class StopNote {
  /** The page stopped the reply or the work for the person while this turn was being heard: a bare stop word is then theirs, never the reply's echo. */
  private hushed = false;
  /** The waiting note goes alone with the instruction to wait (a spoken bare stop; a mute or a tap does not). */
  private waits = false;
  /** The stop that waits is VOUCHED by a reading of the speaker (`SpeakerGate.vouchesStop`): only then may its send end the ferret's active turn (a send-now). */
  private vouched = false;
  /** The turn last dropped as a bare stop: a cut the page names it in is that stop's own (never a later tap's, which names none). */
  private turn: number | undefined;
  /** The stop the machine's own send has taken (in flight): given back when that send fails, gone once words went out or another stop came. */
  private taken: number | undefined;

  constructor(
    out: Pick<ReplyOut, 'onCut'>,
    idle: () => boolean,
    private readonly interrupts: WorkInterrupts,
  ) {
    out.onCut(() => {
      if (!idle()) this.hushed = true;
    });
  }

  get hushedInTurn(): boolean {
    return this.hushed;
  }

  get waitsToGo(): boolean {
    return this.waits;
  }

  /**
   * Whether the stop owed or waiting (`turn`: the one the machine is about to send, else the one waiting for its note) goes as a send-now:
   * vouched, and its turn not already interrupted by the page (one turn, at most one work interrupt). Records the turn as stopped now.
   */
  claimNow(turn = this.turn ?? this.taken): boolean {
    return this.vouched && turn !== undefined && this.interrupts.claimNow(turn);
  }

  /**
   * Turn `turn` is being sent while ITS OWN vouched stop is still owed (seen late inside its open turn): that same send is the send-now (through
   * the one-turn claim), because a plain send would queue behind the work and clear the owed stop (`sent`). One message, one interrupt.
   */
  owedNow(turn: number): SendOptions | undefined {
    if (this.turn !== turn || !this.claimNow(turn)) return undefined;
    this.take(turn); // synchronously, before the send is awaited: the 1.2 s timer must find the stop taken, never send a second one
    return { now: true };
  }

  /** The options of the waiting note's send: a send-now when it waits (a stop and wait) and its stop goes as one ({@link claimNow}, taken only by a note that WAITS: a plain note must not use up the turn's one claim). */
  noteNow(): SendOptions | undefined {
    return this.waits && this.claimNow() ? { now: true } : undefined;
  }

  /** Whether the stop owed or waiting is vouched by a speaker reading: the ONE predicate a work-stop send asks before it picks `now`. */
  get vouchedStop(): boolean {
    return this.vouched;
  }

  /** A turn is over (sent, dropped, cancelled or failed; never a held one): a hush in it never makes a LATER turn's bare stop a stop. */
  turnOver(): void {
    this.hushed = false;
  }

  /**
   * Turn `turn` was a bare stop over the reply: the note goes with the instruction to wait when one waits already, or when a cut names `turn`.
   * Only when the lock vouches for it (`callers`): a stop it does not vouch for is never named, never waits, and leaves an earlier stop's state as it was,
   * so the page's cut of the reply's audio sends a plain cut note and no stop and wait. `idle`: a bare stop with nothing playing (never
   * dropped, so its own turn carries it) is theirs too: it goes as the stop-and-wait message, not as the words.
   */
  stopped(turn: number, callers: boolean, noteWaits: boolean, idle = false, vouched = false): void {
    if (idle) this.hushed = true;
    if (!callers) return;
    this.vouched = vouched;
    this.turn = turn;
    this.taken = undefined;
    this.waits = noteWaits;
  }

  /** Whether the stop dropped as `turn` is still owed: nothing was sent since, and no cut note has taken it on. */
  owes(turn: number): boolean {
    return this.turn === turn && !this.waits;
  }

  /** The machine's own send of the stop dropped as `turn` starts: it is taken at once, so a cut that names it while the send is in flight makes no second stop and wait. */
  take(turn: number): void {
    this.taken = turn;
    this.turn = undefined;
  }

  /** That send failed: the stop is owed again (unless words went out, or another stop came, meanwhile). */
  giveBack(): void {
    if (this.turn === undefined) this.turn = this.taken;
    this.taken = undefined;
  }

  /** The page cut the reply: the cut `voiced` (none for a tap or a mute) names is that stop's own when it is the turn dropped as a bare stop. */
  cut(voiced: number | undefined): void {
    if (voiced !== undefined && voiced === this.turn) this.waits = true;
  }

  /**
   * A cut note went out alone: it settles the stop only when it WENT as the instruction to wait (`waited`, read when it was sent: a claim
   * landing while it was in flight clears `waits`, and that must not make this note look like one that did not wait); a plain one leaves the stop owed.
   */
  noteSent(waited: boolean): void {
    if (waited) this.sent();
  }

  /**
   * Words went out after the stop: a note sent again later must not tell the ferret they said nothing else. A send of a turn BEFORE
   * the stop (a held half sentence, a claimed older turn) does not settle it: the stop is still owed, and its note went in that
   * message without the instruction to wait. Returns the turn whose stop is still owed.
   */
  sent(turn?: number): number | undefined {
    const owed = this.turn ?? this.taken;
    if (turn !== undefined && owed !== undefined && turn < owed) {
      this.waits = false;
      return owed;
    }
    this.waits = false;
    this.vouched = false;
    this.turn = undefined;
    this.taken = undefined;
    return undefined;
  }
}
