import { useCallback, useEffect, useRef, useState } from 'react';

/** One thing a person can press for, and how the last press went. */
export interface Action<Args extends readonly unknown[], Answer> {
  /** What the press in flight was for (`save.pending?.[0] === row.id`); `undefined` while nothing runs. */
  readonly pending: Args | undefined;
  readonly busy: boolean;
  /** What the last press answered; cleared by the next one. */
  readonly answer: Answer | undefined;
  /** Why the last press failed; cleared by the next one. */
  readonly error: unknown;
  /** Never rejects: a failure becomes `error`, and the answer is then `undefined`. A press while one runs does nothing. */
  readonly run: (...args: Args) => Promise<Answer | undefined>;
  /** Forgets what the last press said (a dismissed note); a press in flight goes on. */
  readonly clear: () => void;
}

/**
 * RUNS ONE PRESS AT A TIME: busy while it runs, its failure kept to show, and nothing drawn once the screen has closed.
 * `act` may be a new function on every render; the newest one runs. The arguments stay in React state while it runs, so a
 * secret is never one of them (nor a function that holds it): read the secret field inside `act`.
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
  const [state, setState] = useState<{ readonly pending?: Args; readonly answer?: Answer; readonly error?: unknown }>(
    {},
  );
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
    const finish = (next: { readonly answer?: Answer; readonly error?: unknown }): void => {
      running.current = false;
      if (live.current) setState(next);
    };
    try {
      const answer = await latest.current(...args);
      finish({ answer });
      return answer;
    } catch (error) {
      finish({ error });
      return undefined;
    }
  }, []);

  const clear = useCallback(() => setState(({ pending }) => (pending === undefined ? {} : { pending })), []);

  return {
    pending: state.pending,
    busy: state.pending !== undefined,
    answer: state.answer,
    error: state.error,
    run,
    clear,
  };
}
