import type { ManualClock } from '@ferretry/app/testing';
import { nextTurn } from '../turns.ts';

/** Moves a manual clock in `step` ms, with a turn of the event loop between steps, until `promise` settles; then returns its answer. */
export const advanceUntil = async <T>(clock: ManualClock, promise: Promise<T>, step = 10): Promise<T> => {
  let done = false;
  const watched = promise.finally(() => {
    done = true;
  });
  watched.catch(() => undefined);
  for (let rounds = 0; !done && rounds < 100_000; rounds += 1) {
    await nextTurn();
    if (done) break;
    clock.advance(step);
  }
  return await promise;
};

/** `ms` of a manual clock, in `step` ms strides with a turn between them (timers armed by a timer's own answer get their turn). */
export const advanceBy = async (clock: ManualClock, ms: number, step = 10): Promise<void> => {
  for (let left = ms; left > 0; left -= step) {
    await nextTurn();
    clock.advance(Math.min(step, left));
  }
  await nextTurn();
};
