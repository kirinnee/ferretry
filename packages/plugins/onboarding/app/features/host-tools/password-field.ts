/**
 * THE RULES OF THE PASSWORD FIELD, ONE SHARED HOOK (Custom's tools page, Express and Settings). They were the tools page's own and are
 * MOVED here, not changed. The field is UNCONTROLLED: React never holds what is typed, the page keeps only whether it is filled.
 *   - READ ONCE, by the press: `take()` returns the value and the field is empty at once.
 *   - EMPTIED, five ways: by the press (`take`), by Back (`close`), after two minutes without an answer, when the page goes to the
 *     background, and when the step is left (the hook unmounts).
 *   - the two minutes run only while the field is `open` and start anew with every key (the timer knows nothing of what was typed).
 * The pause and the tries left are the DAEMON's: `usePasswordPause` only reads the machine again until it says the pause is over.
 */
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ToolsView } from '../../../contract/index.ts';
import { PASSWORD_IDLE_MS } from './tools-model.ts';

const PAUSE_RETRY_MS = 5000;

export interface PasswordField {
  /** Handed to `PasswordAsk` as `secret`. */
  readonly ref: RefObject<HTMLInputElement | null>;
  readonly filled: boolean;
  /** The two minutes passed without an answer: the field is empty and closed until `again()`. */
  readonly timedOut: boolean;
  /** Something was typed: remembers only whether the field is filled, and starts the two minutes anew. */
  readonly onInput: (filled: boolean) => void;
  /** THE one read: the value leaves the field and the field is empty at once. `undefined` when nothing was typed. */
  readonly take: () => string | undefined;
  /** Back (or any leave of the view): the field is empty and the two minutes are not counted. */
  readonly close: () => void;
  /** After the two minutes: the field comes back. */
  readonly again: () => void;
}

export function usePasswordField({ open }: { readonly open: boolean }): PasswordField {
  const ref = useRef<HTMLInputElement | null>(null);
  const [filled, setFilled] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const empty = useCallback((): void => {
    if (ref.current !== null) ref.current.value = '';
    setFilled(false);
  }, []);
  const restartIdle = useCallback((): void => {
    clearTimeout(idle.current);
    idle.current = setTimeout(() => {
      empty();
      setTimedOut(true);
    }, PASSWORD_IDLE_MS);
  }, [empty]);
  const take = useCallback((): string | undefined => {
    const given = ref.current?.value;
    empty();
    return given === undefined || given === '' ? undefined : given;
  }, [empty]);
  const close = useCallback((): void => {
    clearTimeout(idle.current);
    setTimedOut(false);
    empty();
  }, [empty]);
  const again = useCallback((): void => setTimedOut(false), []);
  const onInput = useCallback(
    (isFilled: boolean): void => {
      setFilled(isFilled);
      restartIdle();
    },
    [restartIdle],
  );

  // two minutes: only while the field is open and not timed out; "Try again" (timedOut false) starts them anew
  useEffect(() => {
    if (!open || timedOut) return;
    restartIdle();
    return () => clearTimeout(idle.current);
  }, [open, timedOut, restartIdle]);
  // the page goes to the background
  useEffect(() => {
    const hide = (): void => {
      if (document.visibilityState === 'hidden') empty();
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [empty]);
  // the step is left: emptied while the node is still attached (a layout cleanup runs before React lets go of the ref)
  useLayoutEffect(
    () => () => {
      clearTimeout(idle.current);
      if (ref.current !== null) ref.current.value = '';
    },
    [],
  );

  return { ref, filled, timedOut, onInput, take, close, again };
}

/**
 * A pause the page was told of by a job but not yet by the machine, or a pause with its end time: the PAGE never decides when it ends (its
 * clock may differ from the machine's by seconds, and a read can fail). Read, and read again every few seconds, until the machine says there
 * is no pause; stop when the page goes away.
 */
export function usePasswordPause({
  pausedUntil,
  toldByJob,
  read,
  onRead,
  onOver,
}: {
  readonly pausedUntil: string | undefined;
  /** The id of a finished job that said "paused" while the machine did not (yet), else undefined. */
  readonly toldByJob: string | undefined;
  readonly read: () => Promise<ToolsView>;
  /** A fresh reading arrived. */
  readonly onRead: (view: ToolsView) => void;
  /** The machine says the pause is over: the old "paused" of a job no longer hides the field. */
  readonly onOver: () => void;
}): void {
  const latest = useRef({ onRead, onOver });
  latest.current = { onRead, onOver };
  const told = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (toldByJob === undefined || pausedUntil !== undefined || told.current === toldByJob) return;
    told.current = toldByJob;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      read().then(
        next => {
          if (live) latest.current.onRead(next);
        },
        () => {
          if (live) timer = setTimeout(look, PAUSE_RETRY_MS);
        },
      );
    };
    look();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [toldByJob, pausedUntil, read]);
  useEffect(() => {
    if (pausedUntil === undefined) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      read().then(
        next => {
          if (!live) return;
          latest.current.onRead(next);
          if (next.password?.pausedUntil !== undefined) {
            // the machine still says paused (this page's clock ran ahead): ask again soon
            timer = setTimeout(look, PAUSE_RETRY_MS);
            return;
          }
          latest.current.onOver();
        },
        () => {
          if (live) timer = setTimeout(look, PAUSE_RETRY_MS);
        },
      );
    };
    timer = setTimeout(look, Math.max(0, Date.parse(pausedUntil) - Date.now()) + 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [pausedUntil, read]);
}
