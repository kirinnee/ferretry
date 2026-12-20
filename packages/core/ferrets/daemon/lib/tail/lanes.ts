/**
 * Bounded effect lanes for one tail. A deadline answers the caller and aborts its token; the running slot stays occupied
 * until the actual work settles. A non-cancellable send therefore cannot accumulate replacements or delay Stop.
 */
import type { Clock } from '@ferretry/kernel/contract';
import { type Result, err, milliseconds, ok } from '@ferretry/std';

export const LANES = ['translate', 'send', 'stop', 'approval', 'mcp'] as const;
export type LaneName = (typeof LANES)[number];

export interface LaneLimit {
  readonly running: number;
  readonly waiting: number;
  readonly deadlineMs: number;
}
export type LaneLimits = Readonly<Record<LaneName, LaneLimit>>;

export const LANE_LIMITS: LaneLimits = {
  translate: { running: 1, waiting: 64, deadlineMs: 5_000 },
  send: { running: 4, waiting: 16, deadlineMs: 30_000 },
  stop: { running: 2, waiting: 4, deadlineMs: 10_000 },
  approval: { running: 2, waiting: 16, deadlineMs: 10_000 },
  mcp: { running: 8, waiting: 32, deadlineMs: 30_000 },
};

export type LaneFailure =
  | { readonly kind: 'busy'; readonly lane: LaneName }
  /** `queued`: the deadline fell while the task still WAITED for a slot, so it never began (S-3: provably nothing left). */
  | { readonly kind: 'timeout'; readonly lane: LaneName; readonly queued?: true }
  | { readonly kind: 'failed'; readonly lane: LaneName; readonly message: string };

export interface Lanes {
  run<T>(lane: LaneName, task: (signal: AbortSignal) => Promise<T>): Promise<Result<T, LaneFailure>>;
  /** Includes timed-out work until it has actually stopped. */
  depth(lane: LaneName): { readonly running: number; readonly waiting: number };
}

export interface LanesDeps {
  readonly clock: Pick<Clock, 'after'>;
  readonly limits?: LaneLimits;
}

interface Waiting {
  readonly start: () => void;
}
interface LaneState {
  running: number;
  readonly queue: Waiting[];
}

export function createLanes(deps: LanesDeps): Lanes {
  const limits = deps.limits ?? LANE_LIMITS;
  const states = Object.fromEntries(
    LANES.map((lane): [LaneName, LaneState] => [lane, { running: 0, queue: [] }]),
  ) as Record<LaneName, LaneState>;

  const execute = <T>(
    lane: LaneName,
    task: (signal: AbortSignal) => Promise<T>,
    settle: (result: Result<T, LaneFailure>) => void,
  ): void => {
    const state = states[lane];
    state.running += 1;
    const controller = new AbortController();
    let answered = false;
    const answer = (result: Result<T, LaneFailure>): void => {
      if (answered) return;
      answered = true;
      cancel();
      settle(result);
    };
    const cancel = deps.clock.after(milliseconds(limits[lane].deadlineMs), () => {
      controller.abort();
      answer(err({ kind: 'timeout', lane }));
    });
    const complete = (result: Result<T, LaneFailure>): void => {
      answer(result);
      state.running -= 1;
      state.queue.shift()?.start();
    };
    Promise.resolve()
      .then(() => task(controller.signal))
      .then(
        value => complete(ok(value)),
        () => complete(err({ kind: 'failed', lane, message: 'the lane task failed' })),
      );
  };

  return {
    run: (lane, task) =>
      new Promise(settle => {
        const state = states[lane];
        if (state.running < limits[lane].running) return execute(lane, task, settle);
        if (state.queue.length >= limits[lane].waiting) return settle(err({ kind: 'busy', lane }));
        // Waiting also has a deadline: a permanently occupied slot cannot leave its queue pending forever.
        const waiting: Waiting = {
          start: () => {
            cancel();
            execute(lane, task, settle);
          },
        };
        const cancel = deps.clock.after(milliseconds(limits[lane].deadlineMs), () => {
          state.queue.splice(state.queue.indexOf(waiting), 1);
          settle(err({ kind: 'timeout', lane, queued: true }));
        });
        state.queue.push(waiting);
      }),
    depth: lane => ({ running: states[lane].running, waiting: states[lane].queue.length }),
  };
}
