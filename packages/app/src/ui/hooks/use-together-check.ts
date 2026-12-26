/**
 * The state of the "Check now" under a kind of "What is left" (`TogetherCheck`): which kind is being checked, and what came of the
 * last press of each. It does not know what a check is: the caller's `run` does it (reads the logins, reads the list again) and answers
 * with the words to show, or nothing where a number now stands there.
 *
 * Only `onCheck` starts a run, and `onCheck` does nothing while a run is out, so a double press, a second kind and a re-render never
 * check twice. Nothing here runs on mount or on a timer. A press clears the words of its own kind first, so a stale line never stands
 * beside "Checking…".
 */
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { TogetherCheck } from '../quota-together.tsx';

export interface TogetherCheckResult {
  /** Why there is no number, or why the check could not be made; absent where a number now stands. */
  readonly said?: ReactNode;
}

export function useTogetherCheck(run: (kindId: string) => Promise<TogetherCheckResult>): TogetherCheck {
  const [running, setRunning] = useState<string | undefined>(undefined);
  const [said, setSaid] = useState<Readonly<Record<string, ReactNode>>>({});
  const busy = useRef(false);
  const alive = useRef(true);
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const onCheck = useCallback((kindId: string) => {
    if (busy.current) return;
    busy.current = true;
    setRunning(kindId);
    setSaid(({ [kindId]: _gone, ...rest }) => rest);
    void latest
      .current(kindId)
      .then(
        result => result,
        (error: unknown): TogetherCheckResult => ({
          said: error instanceof Error ? error.message : 'The check did not finish.',
        }),
      )
      .then(result => {
        busy.current = false;
        if (!alive.current) return;
        setRunning(undefined);
        if (result.said !== undefined) setSaid(previous => ({ ...previous, [kindId]: result.said }));
      });
  }, []);
  return { ...(running === undefined ? {} : { running }), said, onCheck };
}
