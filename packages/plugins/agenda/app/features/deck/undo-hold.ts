/**
 * THE UNDO WINDOW (docs/agenda.md "Sort quickly"): a swiped answer is HELD about five seconds before it is sent, and nothing
 * reaches the machine while it is held. One answer waits at a time. It is sent exactly once, at once, when the window ends,
 * the owner leaves (X, the page, a hidden tab) or gives the next answer; Undo sends none. Pure machinery: the clock and the
 * send are injected, so every path is proved without waiting.
 *
 * The words typed with the answer leave the message box when the answer is held and come back through `restore` on Undo, on a
 * refusal and when nobody knows whether the answer arrived — the caller owns that, this file only says which of the three it was.
 */

/** How long an answer waits, undoable, before it is sent. */
export const UNDO_WINDOW_MS = 5_000;

/** What the machine said: it has the answer, or maybe it has (the line dropped): the owner is told, never retried silently. */
export type SendOutcome = 'sent' | 'maybe';

/** Why a held answer came back instead of being sent. */
export type Returned =
  | { readonly why: 'undo' }
  | { readonly why: 'refused'; readonly message: string }
  | { readonly why: 'maybe' };

export interface HeldAnswer {
  /** The words the owner sees: "Sent: Home server". */
  readonly sentence: string;
  /** Sends it to the machine. Called at most once. Rejects with the machine's own sentence. */
  readonly send: () => Promise<SendOutcome>;
  /** The card is back with its words (and the box with what was typed). */
  readonly restore: (returned: Returned) => void;
  /** The machine took it. */
  readonly settled?: (outcome: SendOutcome) => void;
}

export interface HoldClock {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

const REAL_CLOCK: HoldClock = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface UndoHold {
  /** Holds an answer; one already waiting is sent first, at once. */
  readonly hold: (answer: HeldAnswer) => void;
  /** Takes the waiting answer back, unsent. `false` when nothing waits (or it is already on its way). */
  readonly undo: () => boolean;
  /** Sends the waiting answer now. Resolves when the machine has answered (or at once when nothing waits). */
  readonly flush: () => Promise<void>;
  /** The sentence of the answer in the window, or `undefined`. */
  readonly waiting: () => string | undefined;
  /** Called on every change of what waits. */
  readonly subscribe: (listener: () => void) => () => void;
}

export const createUndoHold = (clock: HoldClock = REAL_CLOCK, windowMs: number = UNDO_WINDOW_MS): UndoHold => {
  let held: { answer: HeldAnswer; timer: unknown } | undefined;
  const sending = new Set<Promise<void>>();
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /** Takes the waiting answer out of the window (so it can never be sent twice) and sends it. */
  const sendHeld = (): Promise<void> => {
    const taken = held;
    if (taken === undefined) return Promise.all([...sending]).then(() => undefined);
    held = undefined;
    clock.clear(taken.timer);
    tell();
    const run = taken.answer
      .send()
      .then(
        outcome => {
          if (outcome === 'maybe') taken.answer.restore({ why: 'maybe' });
          else taken.answer.settled?.(outcome);
        },
        (failure: unknown) =>
          taken.answer.restore({
            why: 'refused',
            message:
              failure instanceof Error && failure.message !== ''
                ? failure.message
                : 'The machine did not take that answer.',
          }),
      )
      .finally(() => sending.delete(run));
    sending.add(run);
    return run;
  };

  return {
    hold: answer => {
      void sendHeld();
      held = { answer, timer: clock.set(() => void sendHeld(), windowMs) };
      tell();
    },
    undo: () => {
      const taken = held;
      if (taken === undefined) return false;
      held = undefined;
      clock.clear(taken.timer);
      tell();
      taken.answer.restore({ why: 'undo' });
      return true;
    },
    flush: sendHeld,
    waiting: () => held?.answer.sentence,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};
