/**
 * THE UNDO WINDOW (docs/agenda.md "Sort quickly"): a swiped answer is HELD about five seconds before it is sent, and nothing
 * reaches the machine while it is held. One answer waits at a time. It is sent exactly once, at once, when the window ends,
 * the owner leaves (X, the page, a hidden tab) or gives the next answer; Undo sends none. Pure machinery: the clock and the
 * send are injected, so every path is proved without waiting.
 *
 * A held answer carries no words (a card is swiped only when its message box is empty), so there is nothing to give back: `restore`
 * only says which of three things happened — Undo, a refusal, or "nobody knows whether it arrived".
 */

/** How long an answer waits, undoable, before it is sent. */
export const UNDO_WINDOW_MS = 5_000;
/** The most that leaving waits for an answer the device cannot store (a round's reply has no outbox). */
export const LEAVE_WAIT_MS = 5_000;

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
  /**
   * Sends it to the machine. Called at most once. `stored` is called when the device has taken the answer over (the outbox has it, so
   * a closed tab no longer loses it); an answer with no outbox never calls it. Rejects with the machine's own sentence.
   */
  readonly send: (stored: () => void) => Promise<SendOutcome>;
  /** The item is back with its card. */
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
  /** Sends the waiting answer now. Resolves when EVERY answer in flight has been answered by the machine. */
  readonly flush: () => Promise<void>;
  /**
   * Sends the waiting answer now and resolves as soon as every answer in flight is stored on this device, or settled — or after `ms`,
   * whichever comes first. `'late'`: the time ran out with an answer neither stored nor settled (the item may still be open).
   */
  readonly leave: (ms?: number) => Promise<'done' | 'late'>;
  /** The sentence of the answer in the window, or `undefined`. */
  readonly waiting: () => string | undefined;
  /** Called on every change of what waits. */
  readonly subscribe: (listener: () => void) => () => void;
}

interface Flight {
  readonly run: Promise<void>;
  readonly stored: Promise<void>;
}

export const createUndoHold = (clock: HoldClock = REAL_CLOCK, windowMs: number = UNDO_WINDOW_MS): UndoHold => {
  let held: { answer: HeldAnswer; timer: unknown } | undefined;
  const flights = new Set<Flight>();
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /** Takes the waiting answer out of the window (so it can never be sent twice) and sends it. */
  const sendHeld = (): void => {
    const taken = held;
    if (taken === undefined) return;
    held = undefined;
    clock.clear(taken.timer);
    tell();
    let markStored: () => void = () => undefined;
    const stored = new Promise<void>(resolve => {
      markStored = resolve;
    });
    const run: Promise<void> = taken.answer
      .send(markStored)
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
      .finally(() => {
        markStored();
        flights.delete(flight);
      });
    const flight: Flight = { run, stored };
    flights.add(flight);
  };

  const allSettled = (): Promise<void> => Promise.all([...flights].map(flight => flight.run)).then(() => undefined);

  return {
    hold: answer => {
      sendHeld();
      held = { answer, timer: clock.set(sendHeld, windowMs) };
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
    flush: () => {
      sendHeld();
      return allSettled();
    },
    leave: async (ms = LEAVE_WAIT_MS) => {
      sendHeld();
      const all = Promise.all([...flights].map(flight => flight.stored)).then((): 'done' => 'done');
      let timer: unknown;
      const late = new Promise<'late'>(resolve => {
        timer = clock.set(() => resolve('late'), ms);
      });
      const result = await Promise.race([all, late]);
      clock.clear(timer);
      return result;
    },
    waiting: () => held?.answer.sentence,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};
