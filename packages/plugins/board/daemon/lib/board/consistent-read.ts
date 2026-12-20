/**
 * Several reads that must describe ONE moment (Work wiring E5): they run between two looks at the board's change counter, and
 * they are used only when the counter did not move. Any card write bumps it, so no card committed while the reads ran and
 * what they returned is one snapshot, however many statements it took. A counter that keeps moving is refused, never answered
 * from part of the board: the caller then knows nothing. The read is handed the counter it runs at, so a caller can name the
 * snapshot it read (a write that rests on it commits only while the board is still at that counter).
 */
import { BoardUnavailableError } from './errors.ts';

/** How many times a read is tried before it is refused. */
const TRIES = 3;

export async function readAtOneRevision<T>(
  revision: () => Promise<number>,
  read: (at: number) => Promise<T>,
  what: string,
): Promise<T> {
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const before = await revision();
    const value = await read(before);
    if ((await revision()) === before) return value;
  }
  throw new BoardUnavailableError(`${what} kept changing while it was read`);
}
