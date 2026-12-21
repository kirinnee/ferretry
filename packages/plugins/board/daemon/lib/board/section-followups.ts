/**
 * WHAT A WRITE INSIDE A HELD SECTION STILL OWES (its gate ask, the feed) RUNS AFTER THE SECTION IS LET GO, AND IS WAITED FOR.
 * It cannot run inside: a gate ask may move the task, that move takes the dependency section, and the section is not
 * re-entrant. It cannot be dropped either: a caller that was answered must find the asks written (docs/board.md § Tasks
 * show progress). So a write leaves its follow-up here, and the outer boundary runs them in the order they were left.
 */
import type { SerialRun } from '../projects/serial.ts';

/** The follow-ups the writes of one held section left. */
export type FollowUps = (() => Promise<void>)[];

/** `work` under `key`, then, with `key` let go, every follow-up it left, also when `work` failed: its writes did land. */
export const heldThenFollowed = async <T>(
  serial: SerialRun,
  key: string,
  work: (follow: FollowUps) => Promise<T>,
): Promise<T> => {
  const follow: FollowUps = [];
  try {
    return await serial.run(key, async () => await work(follow));
  } finally {
    for (const each of follow) await each();
  }
};

/** A write's follow-up: left for the holder of the section it was made in, or run now when it was made outside one. */
export const leftOrRun = async (follow: FollowUps | undefined, after: () => Promise<void>): Promise<void> => {
  if (follow === undefined) await after();
  else follow.push(after);
};
