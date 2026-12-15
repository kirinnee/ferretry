/**
 * WHERE A SLOW SEND'S TIME WENT (log-only). Whole-millisecond laps of the steps one send passes through, and what a
 * ferret's lane was held by when a send arrived. Numbers and ids only, never a message's words.
 *
 * EACH SEND REQUEST OWNS ITS RECORD ({@link SendLaps}): the port's `send` makes it, hands it down on the request, and logs
 * it itself, so another request (a retry of the same id, another ferret reusing it) can never erase or mix its laps. The
 * only shared thing is a short pointer from "ferret + id, while that send is inside the submit lock" to the record, so the
 * deliverer's steps (which only know the id) can add their laps to it; it is removed when that submit leaves.
 * Lives here, not in `send-half.ts`, which is at its size cap.
 */
import type { KeyedSerialExecutor } from '../contract/index.ts';

/** One send's laps: step name to whole ms, plus `laneBehind` naming what held the lane on arrival. */
export type SendLaps = Record<string, number | string>;

/** A send whose whole port call took this long (ms) leaves one `send.timing` line; a faster one leaves nothing. */
export const SLOW_SEND_MS = 250;

type Clock = { readonly nowMs: () => number };

/** Whole ms since `from`, never negative. */
export const lapSince = (clock: Clock, from: number): number => Math.max(0, Math.round(clock.nowMs() - from));

/** Times `run` into `laps[step]`, whatever way it ends. */
export const timeInto = async <T>(clock: Clock, laps: SendLaps, step: string, run: () => Promise<T>): Promise<T> => {
  const from = clock.nowMs();
  try {
    return await run();
  } finally {
    laps[step] = lapSince(clock, from);
  }
};

/** The send half's side: the pointers from a send in the submit lock to its owner's record, and the lane's timed entry. */
export function sendTiming(clock: Clock, lane: KeyedSerialExecutor) {
  const open = new Map<string, SendLaps>();
  const holders = new Map<string, string>();
  const keyOf = (ferret: string, sendId: string): string => `${ferret}\u0000${sendId}`;
  const recordOf = (ferret: string, sendId: string | undefined): SendLaps | undefined =>
    sendId === undefined ? undefined : open.get(keyOf(ferret, sendId));
  return {
    /** Wraps the submit: while a request that carries a record is inside it (and the lock around it), its steps add their laps to that record. */
    registered:
      <
        Ferret extends string,
        Request extends { readonly sendId: string; readonly timing?: SendLaps | undefined },
        Result,
      >(
        submit: (ferret: Ferret, request: Request) => Promise<Result>,
      ) =>
      async (ferret: Ferret, request: Request): Promise<Result> => {
        const record = request.timing;
        if (record === undefined) return await submit(ferret, request);
        const key = keyOf(ferret, request.sendId);
        open.set(key, record);
        try {
          return await submit(ferret, request);
        } finally {
          if (open.get(key) === record) open.delete(key);
        }
      },
    /** Starts timing one step of a send; the returned function stops it (chain it as `.finally(stop)`). */
    lap: (ferret: string, sendId: string, step: string): (() => void) => {
      const from = clock.nowMs();
      return () => {
        const laps = recordOf(ferret, sendId);
        if (laps !== undefined) laps[step] = lapSince(clock, from);
      };
    },
    /** `run`, timed into a send's record. */
    step: async <T>(ferret: string, sendId: string, step: string, run: () => Promise<T>): Promise<T> => {
      const from = clock.nowMs();
      try {
        return await run();
      } finally {
        const laps = recordOf(ferret, sendId);
        if (laps !== undefined) laps[step] = lapSince(clock, from);
      }
    },
    /** A wrapped `run` that records how long it waited to be called (a mutation lock's queue) once it is. */
    waited: <T>(ferret: string, sendId: string, step: string, run: () => Promise<T>) => {
      const waitFrom = clock.nowMs();
      return async (): Promise<T> => {
        const laps = recordOf(ferret, sendId);
        if (laps !== undefined) laps[step] = lapSince(clock, waitFrom);
        return await run();
      };
    },
    /** The lane, as a send takes it: what held it on arrival (`holder` of the one ahead, or `other`), and how long the wait was. */
    onLane: async <T>(
      ferret: string,
      sendId: string | undefined,
      holder: string,
      run: () => Promise<T>,
    ): Promise<T> => {
      const behind = holders.get(ferret);
      const from = clock.nowMs();
      return await lane.run(ferret, async (): Promise<T> => {
        const waitMs = lapSince(clock, from);
        const laps = recordOf(ferret, sendId);
        if (laps !== undefined) {
          laps.laneWaitMs = waitMs;
          if (waitMs > 0) laps.laneBehind = behind ?? 'other';
        }
        holders.set(ferret, holder);
        try {
          return await run();
        } finally {
          holders.delete(ferret);
        }
      });
    },
  };
}
