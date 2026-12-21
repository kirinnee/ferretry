/**
 * ONE SPOKEN TURN, AT MOST ONE WORK INTERRUPT: the page's half. The page interrupts the ferret's work on a turn's interim words (speech
 * wins), before the machine has the turn's final words; the machine's own stop for the same turn is a send-now that would end the
 * REPLACEMENT work the page's interrupt let start. So the two never both act: the page tells the machine it interrupted turn N
 * (`interrupted` frame, so the machine sends that turn's stop plain), and the machine tells the page in the snapshot (`speaker.stoppedNow`)
 * that it already sent turn N's stop as a send-now, in which case the page does not interrupt for N (or any earlier turn).
 */
import type { StreamSnapshot } from '../../../contract/index.ts';

export interface WorkGate {
  /** The machine's latest snapshot: the newest turn whose work stop it has already sent as a send-now. */
  snapshot(speaker: StreamSnapshot['speaker']): void;
  /** The page wants to interrupt the work for turn `turn`: carried out unless the machine has stopped that turn's work already. */
  interrupt(turn: number | undefined): void;
}

export function createWorkGate(interrupt: (turn: number) => void): WorkGate {
  let stopped = -1;
  return {
    snapshot(speaker) {
      stopped = Math.max(stopped, speaker?.stoppedNow ?? -1);
    },
    interrupt(turn) {
      if (turn !== undefined && turn > stopped) interrupt(turn);
    },
  };
}
