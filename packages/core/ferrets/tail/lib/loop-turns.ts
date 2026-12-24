import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

/**
 * TURNS OF THE LOOP, shared by every tap of this process. Translating a piece of a transcript is plain work on the one thread
 * that also sends this process's beat, so when many logs have unread text at once their pieces ran one after the other in ONE
 * turn of the loop: no beat went out for seconds and the daemon ended a healthy host. Here each piece waits for a turn of its
 * own, first come first served, so timers and answers get theirs between two pieces.
 */
export function loopTurns(clock: Pick<Clock, 'sleep'>): () => Promise<void> {
  let last: Promise<void> = Promise.resolve();
  return () => {
    last = last.then(async () => await clock.sleep(milliseconds(0)));
    return last;
  };
}
