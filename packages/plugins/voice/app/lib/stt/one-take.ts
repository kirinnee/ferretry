/**
 * ONE MICROPHONE ON THE PAGE. A page can hold two message boxes at once: a ferret's chat, and over it an agenda item with a box of its own.
 * A take that was begun in one goes on while the other is in front, so the other's microphone and the shortcut must never begin a second:
 * they stop the one that runs, and its words land in the box it was begun in.
 */
export interface RunningTake {
  /** The control the take was begun in. */
  readonly owner: object;
  stop(): void;
}

let running: RunningTake | null = null;

/** Says that this take runs now, and returns what says that it no longer does. */
export const holdTake = (take: RunningTake): (() => void) => {
  running = take;
  return () => {
    if (running === take) running = null;
  };
};

/** Stops the take that ANOTHER control began; true when there was one, and then nothing may be begun. */
export const stopOtherTake = (owner: object): boolean => {
  if (running === null || running.owner === owner) return false;
  running.stop();
  return true;
};
