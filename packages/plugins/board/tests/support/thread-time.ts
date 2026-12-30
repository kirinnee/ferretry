/**
 * TIME THAT WAITS FOR THE DATABASE'S THREAD. The rows about a silent thread are about time (2 s for a call, 10 s until a thread is replaced, 15 s in all),
 * and the thread is a real one: on a full computer its start alone may take longer than all of that together. So the clock here is no real one, nor a
 * fast one. It moves by itself from one timer to the next, but never while a thread still owes something it was really asked for: its opening, an answer,
 * its end. What a test keeps from a thread is owed by nobody, and time goes on over it. However slow the computer is, a row sees the same seconds.
 */
import type { Clock, WorkersPort } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';

/** One step of the clock while nothing is due: the timers in between fire at their own moment all the same. */
const STEP_MS = 50;

interface Asked {
  readonly op?: string;
  readonly id?: number;
  readonly at: number;
  readonly deadlineMs: number;
}

export interface ThreadTime {
  readonly clock: Pick<Clock, 'nowMs' | 'after' | 'sleep'>;
  /** The same threads, waited for: only what is posted through here is owed. */
  over(workers: WorkersPort): WorkersPort;
  /** The clock stands from now on. Call it once every database is closed: a close waits on the clock too. */
  end(): void;
}

/** `start`: what the clock says first, for rows that read the database's own stamps beside the date of the computer. */
export const threadTime = (start?: string): ThreadTime => {
  const clock = fixedClock(start);
  const owed = new Set<object>();
  let ended = false;
  let wake: () => void = () => undefined;
  const woken = async (): Promise<void> =>
    await new Promise<void>(resolve => {
      wake = resolve;
    });
  /** What was heard is worked off before anybody looks again: one turn of the loop ends every promise that stands on it. */
  const turn = async (): Promise<void> => await new Promise<void>(resolve => void setImmediate(resolve));
  const nothingOwed = async (): Promise<void> => {
    for (;;) {
      await turn();
      if (owed.size === 0 || ended) return;
      await woken();
    }
  };
  clock.between = nothingOwed;
  const run = async (): Promise<void> => {
    while (!ended) {
      if (clock.pending() === 0) await woken();
      else await clock.advance(STEP_MS);
    }
  };
  void run();

  const owe = (): object => {
    const debt = {};
    owed.add(debt);
    return debt;
  };
  const paid = (debt: object | undefined): void => {
    if (debt !== undefined && owed.delete(debt)) wake();
  };
  /** The thread refuses a call that is too old by the computer's clock. It gets that answer by this clock instead: too old, or in time for ever. */
  const inThisTime = (message: Asked): object => ({
    ...message,
    startedAt: clock.nowMs() > message.at + message.deadlineMs ? 0 : Number.MAX_SAFE_INTEGER,
  });

  return {
    clock: {
      nowMs: clock.nowMs,
      after: (delay, fn) => {
        const cancel = clock.after(delay, fn);
        wake();
        return cancel;
      },
      sleep: async (delay, signal) => {
        const over = clock.sleep(delay, signal);
        wake();
        await over;
      },
    },
    over: workers => ({
      ...workers,
      start: (url, options) => {
        const handle = workers.start(url, options);
        const opening = owe();
        const calls = new Map<number | 'close', object>();
        let gone = false;
        const answered = (key: number | 'close'): void => {
          paid(calls.get(key));
          calls.delete(key);
        };
        handle.onMessage(message => {
          const { kind, id } = message as { readonly kind?: string; readonly id?: number };
          paid(opening);
          if (kind === 'closed') answered('close');
          else if (id !== undefined) answered(id);
        });
        handle.onExit(() => {
          gone = true;
          paid(opening);
          for (const key of [...calls.keys()]) answered(key);
        });
        return {
          ...handle,
          post: (message, transfer) => {
            const asked = message as Asked;
            if (!gone) calls.set(asked.op === 'close' ? 'close' : (asked.id ?? 0), owe());
            handle.post(asked.op === 'close' ? message : inThisTime(asked), transfer);
          },
          terminate: async () => {
            const ending = owe();
            await handle.terminate().finally(() => paid(ending));
          },
        };
      },
    }),
    end: () => {
      ended = true;
      wake();
    },
  };
};
