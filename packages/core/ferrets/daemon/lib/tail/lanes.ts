/**
 * The effect lanes of one ferret's tail (FT-7a): `translate`, `send`, `stop`, `approval` and `mcp`. Each lane has its own
 * bounded places, so a harness that never answers a send fills the SEND lane and nothing else: Stop, approvals and tool
 * calls still go. A lane never waits for room (a full one answers `busy` at once) and never waits for ever (a task that
 * outlives its deadline is aborted and answers `timeout`; its place is freed and a late answer is dropped).
 */
import type { Clock } from '@ferretry/kernel/contract';
import { type Result, err, milliseconds, ok } from '@ferretry/std';

export const LANES = ['translate', 'send', 'stop', 'approval', 'mcp'] as const;
export type LaneName = (typeof LANES)[number];

export interface LaneLimit {
  /** Tasks that may run at once. */
  readonly running: number;
  /** Tasks that may wait behind them; one more is refused `busy`. */
  readonly waiting: number;
  /** How long one task may run before it is aborted. */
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
  | { readonly kind: 'timeout'; readonly lane: LaneName }
  | { readonly kind: 'failed'; readonly lane: LaneName; readonly message: string };

export interface Lanes {
  /** Runs `task` in `lane` when a place is free. The signal aborts at the lane's deadline. */
  run<T>(lane: LaneName, task: (signal: AbortSignal) => Promise<T>): Promise<Result<T, LaneFailure>>;
  depth(lane: LaneName): { readonly running: number; readonly waiting: number };
}

export interface LanesDeps {
  readonly clock: Pick<Clock, 'after'>;
  readonly limits?: LaneLimits;
}

interface Waiting {
  readonly start: () => void;
}

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export function createLanes(deps: LanesDeps): Lanes {
  const limits = deps.limits ?? LANE_LIMITS;
  const running = new Map<LaneName, number>(LANES.map(lane => [lane, 0]));
  const queues = new Map<LaneName, Waiting[]>(LANES.map(lane => [lane, []]));

  const startNext = (lane: LaneName): void => {
    const next = queues.get(lane)?.shift();
    next?.start();
  };

  const execute = <T>(
    lane: LaneName,
    task: (signal: AbortSignal) => Promise<T>,
    settle: (result: Result<T, LaneFailure>) => void,
  ): void => {
    running.set(lane, (running.get(lane) ?? 0) + 1);
    const controller = new AbortController();
    let done = false;
    const finish = (result: Result<T, LaneFailure>): void => {
      if (done) return;
      done = true;
      cancel();
      running.set(lane, (running.get(lane) ?? 1) - 1);
      settle(result);
      startNext(lane);
    };
    const cancel = deps.clock.after(milliseconds(limits[lane].deadlineMs), () => {
      controller.abort();
      finish(err({ kind: 'timeout', lane }));
    });
    // `task` may throw before it returns a promise, so it runs inside the promise chain.
    Promise.resolve()
      .then(() => task(controller.signal))
      .then(
        value => finish(ok(value)),
        (cause: unknown) => finish(err({ kind: 'failed', lane, message: messageOf(cause) })),
      );
  };

  return {
    run: (lane, task) =>
      new Promise(settle => {
        if ((running.get(lane) ?? 0) < limits[lane].running) return execute(lane, task, settle);
        const queue = queues.get(lane) ?? [];
        if (queue.length >= limits[lane].waiting) return settle(err({ kind: 'busy', lane }));
        queue.push({ start: () => execute(lane, task, settle) });
      }),
    depth: lane => ({ running: running.get(lane) ?? 0, waiting: queues.get(lane)?.length ?? 0 }),
  };
}
