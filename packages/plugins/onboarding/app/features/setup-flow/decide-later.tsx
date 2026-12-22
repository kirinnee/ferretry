/**
 * "DECIDE LATER" FOR A PAGE THAT CAN GET STUCK: the frame hands the page the one way to leave it recorded LATER (never done, never
 * skipped), so a page that is waiting on a machine that does not answer is never a dead end. Only the setup frame provides it; a page drawn
 * anywhere else (a test, a preview) has none and draws no button.
 */
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';

export const DecideLaterContext = createContext<(() => void) | null>(null);

/** How long a page may hold Next (reading, waiting for facts) before it offers "Decide later" on its own. */
export const STUCK_AFTER_MS = 10_000;

/**
 * Whether the page is stuck: it has held Next for `ms` without a break, or what it reads failed twice running. It lets go the moment
 * Next is free again (`held` false and no failure counted).
 */
export function useStuck(held: boolean, failures: number, ms: number = STUCK_AFTER_MS): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!held) {
      setWaited(false);
      return;
    }
    const timer = setTimeout(() => setWaited(true), ms);
    return () => clearTimeout(timer);
  }, [held, ms]);
  return (held && waited) || failures >= 2;
}

/** The button: drawn only where the frame offers the way out. */
export function DecideLaterButton({ show }: { readonly show: boolean }): ReactNode {
  const leave = useContext(DecideLaterContext);
  if (!show || leave === null) return null;
  return (
    <button type="button" className="fy-inline-action" data-permissions-decide-later="" onClick={leave}>
      Decide later
    </button>
  );
}
