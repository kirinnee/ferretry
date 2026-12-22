import { useCallback, useEffect, useRef, useState } from 'react';

/** One thing a person can press for, and how the last press went. */
export interface Action<Args extends readonly unknown[], Answer> {
  /** What the press in flight was for (`save.pending?.[0] === row.id`); `undefined` while nothing runs. */
  readonly pending: Args | undefined;
  readonly busy: boolean;
  /** Why the last press failed; cleared by the next one. */
  readonly error: unknown;
  /** Never rejects: a failure becomes `error`, and the answer is then `undefined`. A press while one runs does nothing. */
  readonly run: (...args: Args) => Promise<Answer | undefined>;
}

/**
 * RUNS ONE PRESS AT A TIME: busy while it runs, its failure kept to show, and nothing drawn once the screen has closed.
 * `act` may be a new function on every render; the newest one runs.
 *
 * ```ts
 * const save = useAction((text: string) => api.write({ body: { text } }));
 * <Button busy={save.busy} onClick={() => void save.run(draft)} />
 * ```
 */
export function useAction<Args extends readonly unknown[], Answer>(
  act: (...args: Args) => Promise<Answer>,
): Action<Args, Answer> {
  const latest = useRef(act);
  latest.current = act;
  const live = useRef(true);
  const running = useRef(false);
  const [state, setState] = useState<{ readonly pending?: Args | undefined; readonly error?: unknown }>({});
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const run = useCallback(async (...args: Args): Promise<Answer | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setState({ pending: args });
    const finish = (next: { readonly error?: unknown }): void => {
      running.current = false;
      if (live.current) setState(next);
    };
    try {
      const answer = await latest.current(...args);
      finish({});
      return answer;
    } catch (error) {
      finish({ error });
      return undefined;
    }
  }, []);

  return { pending: state.pending, busy: state.pending !== undefined, error: state.error, run };
}
