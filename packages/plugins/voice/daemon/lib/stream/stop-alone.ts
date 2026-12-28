import { formatCutOnlyTurn } from '@ferretry/plugin-conversation/contract';
import { milliseconds } from '@ferretry/std';
import { noteText, PROOF_WINDOW_MS, TICK_MS } from '../../../contract/index.ts';
import type { DeliverHost } from './deliver.ts';
import { sendIdOf } from './send-id.ts';
import type { StopNote } from './stop-note.ts';

/**
 * A BARE STOP THE PAGE DID NOT CUT FOR IS NEVER LOST (the rule: a false stop costs little, a lost one lets the ferret's work run on).
 * A bare stop dropped over the reply goes to the ferret through the page's cut note, so the page must cut for it. When the page
 * hushes nothing (the stop fell in the tail of a line, or the line was already over), no note ever waits and the stop would
 * vanish. So the machine waits for the page for {@link STOP_ALONE_MS}, then sends the stop and wait itself.
 *
 * ONE send per stop: when a cut names the stop (or any note waits), the note path owns it and this sends nothing; when a send
 * went since, the stop is no longer owed. The send id is stable (`<stream>-stop-<turn>`), so a retry or a race is one message.
 */

/**
 * How long the page gets to cut before the machine sends the stop itself: the next tick that carries the final words down
 * ({@link TICK_MS}) plus the phone's one answer window ({@link PROOF_WINDOW_MS}, the existing page round trip): 1.2 s.
 */
export const STOP_ALONE_MS = TICK_MS + PROOF_WINDOW_MS;
const RETRY_MS = 2_000; // a refused send is tried again after this, doubling each time...
const RETRY_MAX_MS = 30_000; // ...up to this

export class StopAlone {
  /** The turn whose stop was SEEN inside another voice's open turn and sent at once ({@link now}): its own end owes nothing more. */
  private early: number | undefined;

  constructor(
    private readonly host: DeliverHost,
    private readonly stop: StopNote,
    /** Sends the waiting cut note NOW, with the instruction to wait, though a turn is still open ({@link now}). */
    private readonly noteNow: () => void,
  ) {}

  /**
   * Words of turn `turn` went to the ferret. They settle the stop owed only when they are the stop's own turn or a later one; a held
   * half sentence or a claimed older turn leaves it owed, and it gets the bound again to be taken by the page's cut or sent alone.
   */
  sent(turn: number): void {
    const owed = this.stop.sent(turn);
    if (owed !== undefined) this.arm(owed);
  }

  /**
   * The caller's stop word, VOUCHED (the whole word in a window of hers), was seen inside another voice's turn still open over the reply:
   * the ferret's work stops without waiting for that turn to end (a TV that never pauses holds it open for up to two minutes): at once
   * in the note of a cut the page made, else after the page's bound ({@link STOP_ALONE_MS}). Once per turn; the turn's own end then owes
   * nothing more ({@link acted}). A send-now, through the same one-turn-one-interrupt claim as every work stop.
   */
  readonly now = (turn: number): void => {
    if (this.early === turn) return;
    this.early = turn;
    const note = this.host.out.said.note() !== undefined; // the page cut the reply: the note carries the stop, ONE message
    this.stop.stopped(turn, true, note, false, true);
    if (note) this.noteNow();
    else this.arm(turn, STOP_ALONE_MS, 0, true); // the page gets its bound to cut (and so carry the stop in its note), as for any stop
  };

  /** Whether this turn's stop already went when it was seen ({@link now}). */
  acted(turn: number): boolean {
    return this.early === turn;
  }

  /** The stop dropped as turn `turn` is owed to the ferret: if nothing has taken it on after the bound, it goes by itself. */
  arm(turn: number, ms = STOP_ALONE_MS, attempt = 0, early = false): void {
    this.host.parts.clock.after(milliseconds(ms), () => this.send(turn, attempt, early));
  }

  /** `early`: the stop was seen mid-turn ({@link now}): a note that waits is no reason to hold it (that note goes only once the turn is over). */
  private send(turn: number, attempt: number, early: boolean): void {
    const { host } = this;
    const { parts } = host;
    const ferretId = host.ferretId();
    if (host.ended() || ferretId === undefined || parts.send === undefined || !parts.mayChat()) return;
    if (!this.stop.owes(turn)) return;
    // A note that waits is the page's cut: it goes with the instruction to wait, by its own path.
    if (!early && host.out.said.note() !== undefined) {
      this.stop.stopped(turn, true, true, false, this.stop.vouchedStop);
      return;
    }
    // Only a stop vouched by a speaker reading, on a turn the page did not interrupt, ends the ferret's active turn (a send-now); any other goes plain.
    const now = this.stop.claimNow(turn);
    this.stop.take(turn);
    void parts
      .send(
        ferretId,
        formatCutOnlyTurn(noteText([])),
        sendIdOf(parts.streamId, turn, 'stop'),
        now ? { now: true } : undefined,
      )
      .catch(() => undefined)
      .then(sent => {
        if (sent?.ok === true) {
          this.stop.sent();
          parts.recordSent(ferretId);
          parts.log.info('voice.stream.stop_sent_alone', { stream: parts.streamId, turn });
        } else {
          this.stop.giveBack();
          this.arm(turn, Math.min(RETRY_MS * 2 ** attempt, RETRY_MAX_MS), attempt + 1, early);
        }
      });
  }
}
