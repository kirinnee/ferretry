import { useCallback, useEffect, useRef, useState } from 'react';

/** A spinner appears only after this long, so an action that answers at once never flickers one. */
export const BUSY_SPINNER_AFTER_MS = 150;
/** How long the "done" mark (a Copied check) stays once the action has finished. */
export const BUSY_DONE_MS = 1600;
/** An error shown beside a control stays short. */
const ERROR_MAX_CHARS = 140;
const ERROR_FALLBACK = 'That did not work. Try again.';

/** What a person is told when an action fails: the error's own words if it has some, kept to one short line. */
export function busyErrorText(reason: unknown): string {
  const words = reason instanceof Error ? reason.message.trim() : typeof reason === 'string' ? reason.trim() : '';
  if (words === '') return ERROR_FALLBACK;
  return words.length > ERROR_MAX_CHARS ? `${words.slice(0, ERROR_MAX_CHARS - 1)}…` : words;
}

export interface BusyActionOptions {
  /** Show a "done" mark for `BUSY_DONE_MS` after a success (a copy). Off by default. */
  readonly flashDone?: boolean;
  /** Turn a failure into the line shown beside the control. */
  readonly describeError?: (reason: unknown) => string;
  /** Override `BUSY_SPINNER_AFTER_MS`. */
  readonly spinnerAfterMs?: number;
}

export interface BusyAction<Args extends readonly unknown[]> {
  /** Starts the action. A second press while one is running does nothing. Never rejects. Resolves true on success. */
  readonly run: (...args: Args) => Promise<boolean>;
  /** The action is running: the control is disabled and `aria-busy` from the first moment. */
  readonly pending: boolean;
  /** The action has been running long enough to draw a spinner (`BUSY_SPINNER_AFTER_MS`). */
  readonly spinner: boolean;
  /** The action just succeeded and `flashDone` asked for a brief mark. */
  readonly done: boolean;
  /** The short line to show beside the control after a failure; null otherwise. */
  readonly error: string | null;
  readonly clearError: () => void;
}

/**
 * THE ONE BUSY ACTION (B5-24): run an action that waits, and say so on the control that started it.
 *
 * `pending` is true for the whole wait (disable the control with it, so it cannot be pressed twice); `spinner` turns true
 * only after 150 ms, so a fast action draws nothing. When the action finishes the control is free again; a failure is
 * caught and becomes a short `error` line (nothing is left to reject unhandled). `ActionButton` is the usual way to use
 * it; use the hook directly for a control that is not a button (a switch, a link, a form's submit).
 */
export function useBusyAction<Args extends readonly unknown[]>(
  action: (...args: Args) => unknown,
  options: BusyActionOptions = {},
): BusyAction<Args> {
  const { flashDone = false, describeError = busyErrorText, spinnerAfterMs = BUSY_SPINNER_AFTER_MS } = options;
  const [pending, setPending] = useState(false);
  const [spinner, setSpinner] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const alive = useRef(true);
  const timers = useRef<{ spinner?: ReturnType<typeof setTimeout>; done?: ReturnType<typeof setTimeout> }>({});
  const latest = useRef({ action, describeError });
  latest.current = { action, describeError };

  useEffect(() => {
    alive.current = true;
    const held = timers.current;
    return () => {
      alive.current = false;
      clearTimeout(held.spinner);
      clearTimeout(held.done);
    };
  }, []);

  const run = useCallback(
    async (...args: Args): Promise<boolean> => {
      if (running.current) return false;
      running.current = true;
      clearTimeout(timers.current.done);
      setError(null);
      setDone(false);
      setPending(true);
      timers.current.spinner = setTimeout(() => {
        if (alive.current) setSpinner(true);
      }, spinnerAfterMs);
      let ok = false;
      let failure: string | null = null;
      try {
        await latest.current.action(...args);
        ok = true;
      } catch (reason: unknown) {
        failure = latest.current.describeError(reason);
      }
      running.current = false;
      clearTimeout(timers.current.spinner);
      if (!alive.current) return ok;
      setPending(false);
      setSpinner(false);
      if (failure !== null) setError(failure);
      if (ok && flashDone) {
        setDone(true);
        timers.current.done = setTimeout(() => {
          if (alive.current) setDone(false);
        }, BUSY_DONE_MS);
      }
      return ok;
    },
    [flashDone, spinnerAfterMs],
  );

  const clearError = useCallback(() => setError(null), []);
  return { run, pending, spinner, done, error, clearError };
}
