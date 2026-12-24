/**
 * A PAGE THAT READS AGAIN BEHIND WHAT STANDS THERE. Access's settings pages read their machine on every trigger of
 * their own (`read` changes when the connection, the client factory or a press of "Confirm it's you" does, and the shell
 * redraws all of them), and a read that began by emptying the page lost typed text and open panels at the first redraw.
 * Here the read runs on the SAME triggers and only the emptying is gone, so what the machine says now still replaces
 * what the page shows (a right taken away elsewhere, a phone paired elsewhere) and nothing is held back by a new rule.
 *
 *  - An answer replaces the data; whatever else the page keeps (typed text, open panels, a held code) is not touched.
 *  - Fail closed: ONLY a failure that is clearly "no answer, the connection closed" (`isCarrierOutage`) keeps what
 *    stands, and only when something already stands. A refusal and every failure nobody can name show at once.
 *  - Another machine starts from nothing in the SAME render (the state is read through the daemon id it belongs to).
 *  - A read is dropped when a newer read began, or when a save's answer ({@link QuietPage.replace}) arrived after it began.
 */
import { isCarrierOutage } from '@ferretry/app';
import { useCallback, useEffect, useRef, useState } from 'react';

export type QuietState<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'failed'; readonly cause: unknown };

export interface QuietPage<T> {
  /** What this page shows for the daemon it is drawn for; `loading` for a daemon nothing was read for yet. */
  readonly state: QuietState<T>;
  /** A save's own answer: it stands over every read that began before it came back. */
  readonly replace: (value: T) => void;
}

interface Held<T> {
  readonly daemonId: string;
  readonly state: QuietState<T>;
}

const LOADING: QuietState<never> = { kind: 'loading' };

/**
 * `read` must change exactly when the page should read again (wrap it in `useCallback` over the connection, the client
 * factory and the press count). `onAnswer` runs once for each answer that is shown, never for one that was dropped.
 */
export function useQuietRead<T>(daemonId: string, read: () => Promise<T>, onAnswer?: (value: T) => void): QuietPage<T> {
  const [held, setHeld] = useState<Held<T>>({ daemonId, state: LOADING });
  const latest = useRef(0);
  const answered = useRef(onAnswer);
  answered.current = onAnswer;

  useEffect(() => {
    latest.current += 1;
    const mine = latest.current;
    read().then(
      value => {
        if (latest.current !== mine) return;
        setHeld({ daemonId, state: { kind: 'ready', value } });
        answered.current?.(value);
      },
      (cause: unknown) => {
        if (latest.current !== mine) return;
        setHeld(previous =>
          previous.daemonId === daemonId && previous.state.kind === 'ready' && isCarrierOutage(cause)
            ? previous
            : { daemonId, state: { kind: 'failed', cause } },
        );
      },
    );
    return () => {
      latest.current += 1;
    };
  }, [read, daemonId]);

  const replace = useCallback(
    (value: T) => {
      latest.current += 1;
      setHeld({ daemonId, state: { kind: 'ready', value } });
    },
    [daemonId],
  );

  return { state: held.daemonId === daemonId ? held.state : LOADING, replace };
}
