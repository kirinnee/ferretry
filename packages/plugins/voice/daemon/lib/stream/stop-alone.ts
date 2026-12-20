import { formatCutOnlyTurn } from '@ferretry/plugin-conversation/contract';
import { milliseconds } from '@ferretry/std';
import { noteText, PROOF_WINDOW_MS, TICK_MS } from '../../../contract/index.ts';
import type { DeliverHost } from './deliver.ts';
import type { StopNote } from './stop-note.ts';

/**
 * A BARE STOP THE PAGE DID NOT CUT FOR IS NEVER LOST (the rule: a false stop costs little, a lost one lets the ferret's work run on).
 * A bare stop dropped over the reply goes to the ferret through the page's cut note, so the page must cut for it. When the page
 * hushes nothing (the stop fell in the tail of a line, or the line was already over), no note ever waits and the stop would
 * vanish. So the machine waits for the page for {@link STOP_ALONE_MS}, then sends the stop and wait itself.
 *
 * ONE send per stop: when a cut names the stop (or any note waits), the note path owns it and this sends nothing; when a send
 * went since, the stop is no longer owed. The send id is stable (`<stream>:stop:<turn>`), so a retry or a race is one message.
 */

/**
 * How long the page gets to cut before the machine sends the stop itself: the next tick that carries the final words down
 * ({@link TICK_MS}) plus the phone's one answer window ({@link PROOF_WINDOW_MS}, the existing page round trip): 1.2 s.
 */
export const STOP_ALONE_MS = TICK_MS + PROOF_WINDOW_MS;
const RETRY_MS = 2_000; // a refused send is tried again after this, doubling each time...
const RETRY_MAX_MS = 30_000; // ...up to this

export class StopAlone {
  constructor(
    private readonly host: DeliverHost,
    private readonly stop: StopNote,
  ) {}

  /**
   * Words of turn `turn` went to the ferret. They settle the stop owed only when they are the stop's own turn or a later one; a held
   * half sentence or a claimed older turn leaves it owed, and it gets the bound again to be taken by the page's cut or sent alone.
   */
  sent(turn: number): void {
    const owed = this.stop.sent(turn);
    if (owed !== undefined) this.arm(owed);
  }

  /** The stop dropped as turn `turn` is owed to the ferret: if nothing has taken it on after the bound, it goes by itself. */
  arm(turn: number, ms = STOP_ALONE_MS, attempt = 0): void {
    const host = this.host;
    host.parts.clock.after(milliseconds(ms), () => {
      const { parts } = host;
      const ferretId = host.ferretId();
      if (host.ended() || ferretId === undefined || parts.send === undefined || !parts.mayChat()) return;
      if (!this.stop.owes(turn)) return;
      // A note that waits is the page's cut: it goes with the instruction to wait, by its own path.
      if (host.out.said.note() !== undefined) return this.stop.stopped(turn, true, true, false, this.stop.vouchedStop);
      // Only a stop vouched by a speaker reading, on a turn the page did not interrupt, ends the ferret's active turn (a send-now); any other goes plain.
      const now = this.stop.claimNow(turn);
      this.stop.take(turn);
      void parts
        .send(
          ferretId,
          formatCutOnlyTurn(noteText([])),
          `${parts.streamId}:stop:${turn}`,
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
            this.arm(turn, Math.min(RETRY_MS * 2 ** attempt, RETRY_MAX_MS), attempt + 1);
          }
        });
    });
  }
}
