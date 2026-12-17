/**
 * One time budget that several reads share (a search's, from its first read to its last).
 *
 * A budget given to each read on its own is a budget of the SUM of the reads, so one deadline is made once and every read asks
 * it what is left: `deadlineMs: deadline.remainingMs()`. It is monotonic (`performance.now`), never the wall clock.
 */
export interface Deadline {
  /** Milliseconds left, rounded up; `0` once the budget is spent. */
  remainingMs(): number;
}

/** A budget of `ms` milliseconds that starts now. `clock` (milliseconds, monotonic) is a seam for tests. */
export const deadlineIn = (ms: number, clock: () => number = () => performance.now()): Deadline => {
  const end = clock() + ms;
  return { remainingMs: () => Math.max(0, Math.ceil(end - clock())) };
};

/**
 * `work`, or `late` when the budget runs out first. The work is not stopped (a promise cannot be); it is only no longer waited
 * for, so a read that has no deadline of its own still cannot hold a search past its budget.
 */
export const raceDeadline = async <T>(work: Promise<T>, deadline: Deadline, late: T): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>(resolve => {
        timer = setTimeout(() => resolve(late), deadline.remainingMs());
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * A `fraction` (0 to 1) of what is left of `parent`, from now: a step that may hang (a lookup nobody can bound) is given a share of
 * the one budget, so it can never spend the rest. It never outlives `parent`. `clock` is a seam for tests.
 */
export const deadlineShare = (
  parent: Deadline,
  fraction: number,
  clock: () => number = () => performance.now(),
): Deadline => {
  const end = clock() + parent.remainingMs() * fraction;
  return { remainingMs: () => Math.min(parent.remainingMs(), Math.max(0, Math.ceil(end - clock()))) };
};

/**
 * The least a read may be given to answer in. The database client restarts a worker that gives no answer for five times a call's own
 * deadline, so a call asked to answer in a few milliseconds puts the whole store at risk the moment the worker is busy with anything
 * else (the index job's batch, for one): a read with less than this left is not started and counts as late.
 */
export const MIN_READ_MS = 25;

/** What is left of `deadline` for a read, or `0` (late) when that is less than {@link MIN_READ_MS}. */
export const readBudgetMs = (deadline: Deadline): number => {
  const left = deadline.remainingMs();
  return left < MIN_READ_MS ? 0 : left;
};
