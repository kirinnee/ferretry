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
 *  - Order: every read is numbered when it BEGINS; an answer or a refusal is shown when its number is higher than the
 *    last one shown, so a read overtaken by a newer answer is dropped, but redraws that come faster than answers never
 *    starve the page (a read is not cancelled by the next one beginning). A save's answer ({@link QuietPage.replace})
 *    counts as showing the newest number begun so far: every read begun before it stays out. Leaving the page or the
 *    machine drops every read still out.
 */
import { isCarrierOutage } from '@ferretry/app';
import { useCallback, useEffect, useRef, useState } from 'react';

type QuietState<T> =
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
  /** The number of the newest read begun. */
  const begun = useRef(0);
  /** The number of the newest read (or save) shown; an answer is shown only above it. */
  const shownAt = useRef(0);
  /** Bumped when the page or the machine is left: reads still out belong to the past. */
  const epoch = useRef(0);
  /** The daemon a ready answer is standing for, when one is. */
  const standing = useRef<string | undefined>(undefined);
  const answered = useRef(onAnswer);
  answered.current = onAnswer;

  // Declared before the read's own effect, so a new machine has dropped the old reads before it begins its own.
  // biome-ignore lint/correctness/useExhaustiveDependencies: leaving a machine is the trigger itself; nothing in the body reads it
  useEffect(() => {
    epoch.current += 1;
    shownAt.current = begun.current;
    standing.current = undefined;
    return () => {
      epoch.current += 1;
    };
  }, [daemonId]);

  useEffect(() => {
    const mine = epoch.current;
    begun.current += 1;
    const number = begun.current;
    read().then(
      value => {
        if (epoch.current !== mine || number <= shownAt.current) return;
        shownAt.current = number;
        standing.current = daemonId;
        setHeld({ daemonId, state: { kind: 'ready', value } });
        answered.current?.(value);
      },
      (cause: unknown) => {
        if (epoch.current !== mine || number <= shownAt.current) return;
        // The connection closed with something standing: nothing was said, so nothing is shown and nothing is overtaken.
        if (standing.current === daemonId && isCarrierOutage(cause)) return;
        shownAt.current = number;
        standing.current = undefined;
        setHeld({ daemonId, state: { kind: 'failed', cause } });
      },
    );
  }, [read, daemonId]);

  const replace = useCallback(
    (value: T) => {
      shownAt.current = begun.current;
      standing.current = daemonId;
      setHeld({ daemonId, state: { kind: 'ready', value } });
    },
    [daemonId],
  );

  return { state: held.daemonId === daemonId ? held.state : LOADING, replace };
}
