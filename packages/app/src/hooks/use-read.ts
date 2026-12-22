import { type DependencyList, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { startFeedAwarePoll } from '../poll/feed-aware-poll.ts';
import type { ReadPress } from '../ui/read-press.ts';

/**
 * What one read adds to its call; spread it in, or hand it straight to an endpoint (`api.list(call)`). `signal` ends the
 * request once its answer is no longer wanted. `quiet` is `false` for a person's own "Try again", which may open the
 * passkey prompt at once, and `true` for a poll, which never opens it.
 */
export type ReadCall = { readonly signal: AbortSignal } & ReadPress;

/** What a screen knows of one thing it reads from the daemon. */
export interface Read<Value> {
  /** The last good answer: a later failure leaves it here. `undefined` until the first one. */
  readonly value: Value | undefined;
  /** Why the newest read failed; `undefined` once one succeeds, or once a person has pressed to try again. */
  readonly error: unknown;
  /** A person's "Try again". Only a button calls it. */
  readonly reload: () => Promise<void>;
  /** The page's own re-read (after a write, a sign-in, a dialog closing). Neither ever rejects. */
  readonly refresh: () => Promise<void>;
  /** Puts an answer the screen already holds on it (what a write just returned). A read in flight is asked again. */
  readonly set: (next: (current: Value | undefined) => Value | undefined) => void;
}

/** One subject of one mounted hook: `deps` changing starts another, and nothing the old one hears is shown. */
interface Subject {
  live: boolean;
  /** The read in flight. */
  reading: AbortController | undefined;
}

/**
 * READS ONE THING FROM THE DAEMON AND KEEPS IT ON SCREEN. Every screen needs the same rules, so they are here once: a
 * read is cancelled by a newer one, by `deps` changing and by the screen closing, and its answer is then never drawn;
 * the last good answer stays through a failure; a poll rests while the tab is hidden and never cancels a slow read; and
 * a change of `deps` starts from nothing, so one machine's answer is never drawn under another's name.
 *
 * `read` may be a new function on every render: `deps` alone says when it is a different thing being read.
 *
 * ```ts
 * const lessons = useRead(call => api.list(call), [api]);
 * const scan = useRead(call => api.scan(call), [api], { every: scan => (scan?.running ? 2_000 : undefined) });
 * ```
 */
export function useRead<Value>(
  read: (call: ReadCall) => Promise<Value>,
  deps: DependencyList,
  options: {
    /** Milliseconds between reads while the tab is shown, or what the answer on screen makes them; absent, it reads once. */
    readonly every?: number | ((value: Value | undefined) => number | undefined) | undefined;
    /** With `every`: also read at once each time the tab is shown again, for an answer a slow poll leaves minutes old. */
    readonly onReturn?: boolean;
  } = {},
): Read<Value> {
  const latest = useRef(read);
  latest.current = read;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` IS the identity of what is read
  const subject = useMemo<Subject>(() => ({ live: true, reading: undefined }), deps);
  const [held, setHeld] = useState<{
    readonly subject: Subject;
    readonly value?: Value | undefined;
    readonly error?: unknown;
  }>({ subject });

  /** Draws `next` of what this subject has on screen, unless the screen has moved on. */
  const show = useCallback(
    (next: (value: Value | undefined) => { readonly value: Value | undefined; readonly error?: unknown }) => {
      if (subject.live)
        setHeld(current => ({ subject, ...next(current.subject === subject ? current.value : undefined) }));
    },
    [subject],
  );
  const ask = useCallback(
    async (cause: ReadPress) => {
      subject.reading?.abort();
      const reading = new AbortController();
      subject.reading = reading;
      const { signal } = reading;
      try {
        const value = await latest.current({ signal, ...cause });
        if (!signal.aborted) show(() => ({ value }));
      } catch (error) {
        if (!signal.aborted) show(value => ({ value, error }));
      } finally {
        if (subject.reading === reading) subject.reading = undefined;
      }
    },
    [subject, show],
  );
  const refresh = useCallback(() => ask({}), [ask]);
  const reload = useCallback(() => {
    show(value => ({ value }));
    return ask({ quiet: false });
  }, [ask, show]);
  const set = useCallback<Read<Value>['set']>(
    next => {
      show(value => ({ value: next(value) }));
      // A read that began before this answer may carry what was true before it: ask again.
      if (subject.live && subject.reading !== undefined) void refresh();
    },
    [subject, show, refresh],
  );

  useEffect(() => {
    subject.live = true;
    void refresh();
    return () => {
      subject.live = false;
      subject.reading?.abort();
    };
  }, [subject, refresh]);

  const shown = held.subject === subject ? held : undefined;
  const every = typeof options.every === 'function' ? options.every(shown?.value) : options.every;
  const { onReturn } = options;
  useEffect(() => {
    if (every === undefined) return;
    const read = () => (subject.reading === undefined ? ask({ quiet: true }) : undefined);
    return startFeedAwarePoll({ read, everyMs: every, liveEveryMs: every, immediate: false, onReturn });
  }, [subject, ask, every, onReturn]);

  return { value: shown?.value, error: shown?.error, reload, refresh, set };
}
