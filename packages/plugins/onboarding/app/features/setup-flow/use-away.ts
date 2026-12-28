/**
 * WHETHER THE MACHINE BEING SET UP IS AWAY, and how often it has come back: the closing page says that it does not answer instead of
 * "Checking…" without an end, and what the machine did not take is sent again by itself when it is back. A cut too short to be called away
 * is not said, but it counts as a return too: a reply lost in it leaves an answer without its "saved".
 */
import { useEffect, useRef, useState } from 'react';

/** Not online for this long without a break is away (the app's own number, `MACHINE_AWAY_MS`): a dial through the relay is often slower than a second. */
const AWAY_MS = 3_000;

/** A machine that is back but locked to this device is not back yet: a send nobody pressed must not raise the passkey prompt. */
export function useAway(
  online: boolean,
  locked: boolean,
): {
  readonly away: boolean;
  readonly returns: number;
  /** Whether a send nobody pressed may go out now. */
  readonly open: boolean;
} {
  const [away, setAway] = useState(false);
  const [returns, setReturns] = useState(0);
  /** The machine was online in this run, and has been offline since. */
  const seen = useRef(false);
  const lost = useRef(false);
  useEffect(() => {
    if (online) {
      setAway(false);
      seen.current = true;
      if (locked) return;
      if (lost.current) setReturns(count => count + 1);
      lost.current = false;
      return;
    }
    lost.current = seen.current;
    const timer = setTimeout(() => setAway(true), AWAY_MS);
    return () => clearTimeout(timer);
  }, [online, locked]);
  return { away: away && !online, returns, open: online && !locked };
}
