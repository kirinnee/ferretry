/**
 * ASKING, NOT WATCHING: how an open file learns that a ferret changed it.
 *
 * While a file is open AND on screen the page asks the machine "has it changed?" every {@link FOLLOW_RUNNING_MS} while the ferret is
 * working and every {@link FOLLOW_QUIET_MS} when it is not; never while the page is hidden, the pane is out of sight, the machine is
 * locked or offline; at once when it comes back. One question is on its way at a time, and a failure doubles the wait (up to
 * {@link FOLLOW_BACKOFF_MAX_MS}). There is no new stream and no file watcher: each question is the ordinary read, answered without
 * the text while the version still matches (`GET fs/file?known=`).
 *
 * This file is the clock only: what a question does with its answer is the caller's (`DraftRegistry.follow` for a draft, the
 * surface for a reading view).
 */
import { type RefObject, useEffect, useRef, useState } from 'react';

/** How often the page asks while the ferret is working: a ferret writes files all the time, and the change should show soon. */
export const FOLLOW_RUNNING_MS = 2000;
/** How often the page asks while it is not: a change is rare and nobody is waiting on it. */
export const FOLLOW_QUIET_MS = 10_000;
/** The longest the wait grows to after failures. */
export const FOLLOW_BACKOFF_MAX_MS = 60_000;
/** The one more question after a "not found": a ferret's rewrite can be seen as a missing file for an instant, so it is asked again at the next working turn. */
export const FOLLOW_AGAIN_MS = FOLLOW_RUNNING_MS;

/** The clock seam: a test hands its own, so nothing here waits for real time. */
export interface FollowTimers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
  /** What time it is for these timers (a test turns its own clock); the real clock when absent. */
  readonly now?: () => number;
}

const REAL_TIMERS: FollowTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Waits `ms` on the follow clock, and ends at once when asking stops (the signal aborts). */
export const followPause = (ms: number, signal: AbortSignal, timers: FollowTimers = REAL_TIMERS): Promise<void> =>
  new Promise<void>(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const handle = timers.set(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = (): void => {
      timers.clear(handle);
      resolve();
    };
    signal.addEventListener('abort', stop, { once: true });
  });

/** The wait before the next question, after `failures` failed ones in a row. */
export const followDelayMs = (running: boolean, failures: number): number =>
  Math.min((running ? FOLLOW_RUNNING_MS : FOLLOW_QUIET_MS) * 2 ** failures, FOLLOW_BACKOFF_MAX_MS);

export interface FollowLoop {
  /** One question. It may throw: that is a failure and the next wait is longer. It is handed a signal that aborts when asking stops. */
  readonly ask: (signal: AbortSignal) => Promise<void>;
  /** Read before every wait, so a ferret that starts or stops working changes the pace without restarting anything. */
  readonly running: () => boolean;
  /** Ask once straight away (the page came back) instead of after the first wait. */
  readonly atOnce: boolean;
  readonly timers?: FollowTimers;
}

/** How asking is stopped, and how its pace is planned again. */
export type Following = (() => void) & {
  /**
   * The ferret has just STARTED working: the wait already begun was planned for a quiet ferret (up to ten seconds), so it is
   * planned again at the working pace, keeping any back-off after failures. A question on its way, or a wait already at the working
   * pace, is not touched, so there are never two questions at once. (A ferret that stops working changes nothing: the wait
   * after the next question reads it.)
   */
  readonly replan: () => void;
};

/** Starts asking. Answers how to stop: the wait is cancelled and a question on its way is told to stop (its answer is dropped). */
export const startFollowing = ({ ask, running, atOnce, timers = REAL_TIMERS }: FollowLoop): Following => {
  const control = new AbortController();
  let handle: unknown;
  let failures = 0;
  const clock = timers.now ?? Date.now;
  /** When the wait now begun is due (on the timers' own clock), so that planning again can compare with what is LEFT of it. */
  let dueAt: number | undefined;
  const wait = (): void => {
    const planned = followDelayMs(running(), failures);
    dueAt = clock() + planned;
    handle = timers.set(() => {
      handle = undefined;
      dueAt = undefined;
      void tick();
    }, planned);
  };
  const tick = async (): Promise<void> => {
    if (control.signal.aborted) return;
    try {
      await ask(control.signal);
      failures = 0;
    } catch {
      failures += 1;
    }
    if (!control.signal.aborted) wait();
  };
  if (atOnce) void tick();
  else wait();
  const stop = (): void => {
    control.abort();
    if (handle !== undefined) timers.clear(handle);
  };
  const replan = (): void => {
    if (control.signal.aborted || handle === undefined) return;
    const again = followDelayMs(running(), failures);
    // Only when the new wait is shorter than what is left of the old one: a question already due soon is never made later.
    if (dueAt === undefined || again >= dueAt - clock()) return;
    timers.clear(handle);
    wait();
  };
  return Object.assign(stop, { replan });
};

export interface UseFollowing {
  /** Whether asking should go on: the file is open, shown, the page visible, the machine online and unlocked. */
  readonly on: boolean;
  readonly running: boolean;
  readonly ask: (signal: AbortSignal) => Promise<void>;
  readonly timers?: FollowTimers | undefined;
}

/** Asks while `on`. The newest `ask` and `running` are always the ones used, so changing them restarts nothing. */
export const useFollowing = ({ on, running, ask, timers }: UseFollowing): void => {
  const latest = useRef({ ask, running });
  latest.current = { ask, running };
  // Whether asking was running and was switched off: only then does coming back ask at once. A file that has only just opened was read
  // a moment ago, so its first question waits a turn like every other.
  const phase = useRef<'never' | 'on' | 'off'>('never');
  const loop = useRef<Following | undefined>(undefined);
  useEffect(() => {
    if (!on) {
      if (phase.current === 'on') phase.current = 'off';
      return undefined;
    }
    const atOnce = phase.current === 'off';
    phase.current = 'on';
    const following = startFollowing({
      ask: signal => latest.current.ask(signal),
      running: () => latest.current.running,
      atOnce,
      ...(timers === undefined ? {} : { timers }),
    });
    loop.current = following;
    return () => {
      following();
      loop.current = undefined;
    };
  }, [on, timers]);
  // A ferret that has just started working must not wait out a ten-second pace planned while it was quiet.
  const was = useRef(running);
  useEffect(() => {
    if (running && !was.current) loop.current?.replan();
    was.current = running;
  }, [running]);
};

/**
 * Whether the element is on screen (a hidden tab or a closed sheet is not): an `IntersectionObserver` on it, re-attached when `watch`
 * changes (the element it is on can be replaced). Where there is no observer (a test, an old browser) it is taken to be on screen.
 */
export const useOnScreen = (element: RefObject<Element | null>, watch: string): boolean => {
  const [shown, setShown] = useState(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `watch` is the signal that the element behind the ref may be another one.
  useEffect(() => {
    const target = element.current;
    if (target === null || typeof IntersectionObserver === 'undefined') {
      setShown(true);
      return undefined;
    }
    const observer = new IntersectionObserver(entries => {
      const last = entries.at(-1);
      if (last !== undefined) setShown(last.isIntersecting);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [element, watch]);
  return shown;
};
