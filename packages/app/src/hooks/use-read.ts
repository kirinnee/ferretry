import { type DependencyList, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { startFeedAwarePoll } from '../poll/feed-aware-poll.ts';

/** What a screen knows of one thing it reads from the daemon. */
export interface Read<Value> {
  /** The last good answer: a later failure leaves it on screen. `undefined` until the first one. */
  readonly value: Value | undefined;
  /** Why the newest read failed; `undefined` once a read succeeds again. */
  readonly error: unknown;
  /** Reads again now. Never rejects: a failure becomes `error`. */
  readonly reload: () => Promise<void>;
  /** Puts an answer the screen already holds on it (what a write just returned), with no read. */
  readonly set: (next: (current: Value | undefined) => Value | undefined) => void;
}

/** One subject of one mounted hook: `deps` changing starts another, and nothing an old one hears is shown. */
interface Subject {
  live: boolean;
  /** Counts reads, so an answer that arrives after a newer one is dropped. */
  asked: number;
  shown: number;
}

/**
 * READS ONE THING FROM THE DAEMON AND KEEPS IT ON SCREEN. Every screen needs the same four rules, so they are here once:
 * an answer that arrives after the screen closed, after `deps` changed or after a newer answer is dropped; the last good
 * answer stays through a failure; a poll rests while the tab is hidden and never piles up behind a slow read; and a
 * change of `deps` starts from nothing, so one machine's answer is never drawn under another's name.
 *
 * `read` may be a new function on every render: `deps` alone says when it is a different thing being read.
 *
 * ```ts
 * const lessons = useRead(() => api.list(), [api]);
 * const scan = useRead(() => api.scan(), [api], { every: scan => (scan?.running ? 2_000 : undefined) });
 * ```
 */
export function useRead<Value>(
  read: () => Promise<Value>,
  deps: DependencyList,
  options: {
    /** Milliseconds between reads while the tab is shown, or what the answer on screen makes them; absent, it reads once. */
    readonly every?: number | ((value: Value | undefined) => number | undefined) | undefined;
  } = {},
): Read<Value> {
  const latest = useRef(read);
  latest.current = read;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` IS the identity of what is read
  const subject = useMemo<Subject>(() => ({ live: true, asked: 0, shown: 0 }), deps);
  const [held, setHeld] = useState<{
    readonly subject: Subject;
    readonly value?: Value | undefined;
    readonly error?: unknown;
  }>({
    subject,
  });

  const set = useCallback<Read<Value>['set']>(
    next => {
      if (!subject.live) return;
      setHeld(current => ({ subject, value: next(current.subject === subject ? current.value : undefined) }));
    },
    [subject],
  );

  const reload = useCallback(async () => {
    subject.asked += 1;
    const turn = subject.asked;
    const land = (show: () => void): void => {
      if (!subject.live || turn < subject.shown) return;
      subject.shown = turn;
      show();
    };
    try {
      const value = await latest.current();
      land(() => setHeld({ subject, value }));
    } catch (error) {
      land(() =>
        setHeld(current => ({ subject, value: current.subject === subject ? current.value : undefined, error })),
      );
    }
  }, [subject]);

  useEffect(() => {
    subject.live = true;
    void reload();
    return () => {
      subject.live = false;
    };
  }, [subject, reload]);

  const shown = held.subject === subject ? held : undefined;
  const every = typeof options.every === 'function' ? options.every(shown?.value) : options.every;
  useEffect(() => {
    if (every === undefined) return;
    return startFeedAwarePoll({ read: reload, everyMs: every, liveEveryMs: every, immediate: false });
  }, [reload, every]);

  return { value: shown?.value, error: shown?.error, reload, set };
}
