/**
 * THE SPOKEN ACK (voice mode V5, owner decision D2). If nothing has been said 1.5 s after the machine says it SENT the
 * person's turn, the reply voice says one short word ("Okay.") so the gap feels like a conversation. It is a fallback for a
 * ferret that is slow to speak first; a ferret that speaks within the time never causes one.
 *
 * THE RULES (each one has a test):
 *   - once per turn at most (a turn is named by its send id);
 *   - never while something is being said (`busy`): an ack never talks over, or queues behind, a reading;
 *   - a line that starts before the time ends cancels it;
 *   - the ack is NOT the ferret's words: its own line id is told apart, so it never counts as "a line started" for the turn.
 *     It is also never given to the live-lines queue or the rows, so it is never read again at the end of a turn;
 *   - the person starting to talk again takes the wait back (nobody says "Okay." over them). The machine goes back to listening
 *     the moment it has SENT a turn, so "listening" is not the end of anything and cancels nothing.
 *
 * Everything the browser does arrives as a dependency, so a suite drives it with a fake clock.
 */

/** How long after `sent` the ferret has to start speaking before the ack is said (decision D2). */
export const ACK_AFTER_MS = 1_500;
/** The one word said. Plain and short. */
export const ACK_WORD = 'Okay.';

export interface AckDeps {
  /** Runs `fn` after `ms`; returns the call that cancels it. A suite supplies its own clock. */
  readonly after: (fn: () => void, ms: number) => () => void;
  /** Is anything being said right now (a reading, a line)? Read when the time is up. */
  readonly busy: () => boolean;
  /**
   * Says the word. `undefined`: the voice could not take it. Otherwise the id the machine's voice gave the line, when it
   * gave one (the phone's own voice has none: `{}`).
   */
  readonly say: (word: string) => { readonly lineId?: number } | undefined;
}

export interface Ack {
  /** The machine says turn `sendId` was sent: the wait starts (once per `sendId`). */
  sent(sendId: string): void;
  /**
   * A line of the reply voice was HANDED to it (or its first sound arrived): the wait is over. The machine speaks lines in the
   * order it was handed them, so an ack said after a handed-over line would play behind it. The ack's own line is told apart
   * and does not count.
   */
  lineStarted(lineId: number): void;
  /** The person began to talk again: the wait is over. */
  personSpeaking(): void;
  /** Leaves: nothing is waited for, nothing is said. */
  dispose(): void;
}

export function createAck(deps: AckDeps): Ack {
  const done = new Set<string>();
  let cancel: (() => void) | null = null;
  let ackLine: number | undefined;
  /** True while the ack's own word is being handed over: the voice tells us of that line before it returns its id. */
  let saying = false;
  const stop = (): void => {
    cancel?.();
    cancel = null;
  };
  return {
    sent(sendId) {
      if (done.has(sendId)) return;
      done.add(sendId);
      stop();
      cancel = deps.after(() => {
        cancel = null;
        if (deps.busy()) return;
        saying = true;
        try {
          ackLine = deps.say(ACK_WORD)?.lineId;
        } finally {
          saying = false;
        }
      }, ACK_AFTER_MS);
    },
    lineStarted(lineId) {
      if (saying || lineId === ackLine) return;
      stop();
    },
    personSpeaking: stop,
    dispose: stop,
  };
}
