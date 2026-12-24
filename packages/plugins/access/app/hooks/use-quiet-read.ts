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
 *    starve the page (a read is not cancelled by the next one beginning). A save is numbered when it STARTS, like a read
 *    ({@link QuietPage.begin}); its answer ({@link QuietPage.commit}) shows only if nothing newer was shown, so it stands
 *    over every read begun before it and gives way to a refusal or an answer that began after it; one fresh read begins
 *    behind it. Leaving the page or the machine drops every read still out.
 *  - A machine that locked itself while the page is open takes the rights, devices and entries off the screen at once,
 *    also while the unlock prompt is up: a read nobody pressed for waits for the unlock and never settles, so the page asks
 *    the shell's own set of locked machines (`useLockedDaemons`, which the page's own 401 fills too). While the machine is in
 *    it nothing is standing (a closed connection cannot bring the old page back); after the unlock the waiting read answers.
 */
import { isCarrierOutage, useLockedDaemons } from '@ferretry/app';
import { useCallback, useEffect, useRef, useState } from 'react';

type QuietState<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'failed'; readonly cause: unknown };

export interface QuietPage<T> {
  /** What this page shows for the daemon it is drawn for; `loading` for a daemon nothing was read for yet. */
  readonly state: QuietState<T>;
  /** Numbers a save (or a re-read the page makes itself) at the moment it starts. */
  readonly begin: () => Ticket;
  /** Its answer: shown when nothing newer was shown; then one fresh read begins behind it (unless the answer was itself a read: `fresh: false`). */
  readonly commit: (ticket: Ticket, value: T, fresh?: boolean) => void;
  /** Whether the shell says this machine is locked: the page is empty and what was typed there is to go. */
  readonly locked: boolean;
}

/** A save's place in line: its number and the machine it was begun for. */
interface Ticket {
  readonly number: number;
  readonly epoch: number;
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
  const locked = useLockedDaemons().includes(daemonId);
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

  const latestRead = useRef(read);
  latestRead.current = read;

  const run = useCallback(
    (load: () => Promise<T>) => {
      const mine = epoch.current;
      begun.current += 1;
      const number = begun.current;
      load().then(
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
    },
    [daemonId],
  );

  useEffect(() => {
    run(read);
  }, [read, run]);

  // The moment the machine is locked, what was read is dropped for good: after the unlock the page is a loader until it answers.
  // Every read begun until now is older than the lock and is never shown; the unlock reads once more, so the page is back.
  const wasLocked = useRef(false);
  useEffect(() => {
    if (!locked) {
      if (wasLocked.current) {
        wasLocked.current = false;
        run(latestRead.current);
      }
      return;
    }
    wasLocked.current = true;
    shownAt.current = begun.current;
    standing.current = undefined;
    setHeld({ daemonId, state: LOADING });
  }, [locked, daemonId, run]);

  const begin = useCallback((): Ticket => {
    begun.current += 1;
    return { number: begun.current, epoch: epoch.current };
  }, []);

  const commit = useCallback(
    (ticket: Ticket, value: T, fresh = true) => {
      if (ticket.epoch !== epoch.current) return;
      if (ticket.number > shownAt.current) {
        shownAt.current = ticket.number;
        standing.current = daemonId;
        setHeld({ daemonId, state: { kind: 'ready', value } });
      }
      // What was read while the save was out may or may not include it: one fresh read settles that.
      if (fresh) run(latestRead.current);
    },
    [daemonId, run],
  );

  return { state: held.daemonId === daemonId && !locked ? held.state : LOADING, begin, commit, locked };
}
