/**
 * THE WAYS OUT OF A PAGE THAT CAN GET STUCK: the frame hands the page "Decide later" (recorded LATER, never done or skipped) and, for a
 * page that was shown and then found it has nothing to ask, "pass over" (the frame's own not-needed, pressed by the person). Only the
 * setup frame provides them; a page drawn anywhere else (a test, a preview) has none and draws no button.
 */
import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';

/**
 * ONE clock for one page visit: Next held by the panel, then by the page it draws, then by its save is ONE hold, not three that each start
 * their own 10 s. It starts when the first holder takes hold, says "stuck" once `STUCK_AFTER_MS` have passed, and starts over when
 * nobody has held for a moment (a handover from one holder to the next is not a moment).
 */
export class HoldClock {
  #holders = 0;
  #stuck = false;
  #wait: ReturnType<typeof setTimeout> | undefined;
  #drop: ReturnType<typeof setTimeout> | undefined;
  readonly #listeners = new Set<() => void>();
  get stuck(): boolean {
    return this.#stuck;
  }
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #say(stuck: boolean): void {
    if (this.#stuck === stuck) return;
    this.#stuck = stuck;
    for (const listener of this.#listeners) listener();
  }
  acquire(): void {
    clearTimeout(this.#drop);
    this.#holders += 1;
    if (this.#holders === 1 && this.#wait === undefined) this.#wait = setTimeout(() => this.#say(true), STUCK_AFTER_MS);
  }
  release(): void {
    this.#holders = Math.max(0, this.#holders - 1);
    if (this.#holders > 0) return;
    clearTimeout(this.#drop);
    this.#drop = setTimeout(() => {
      if (this.#holders > 0) return;
      clearTimeout(this.#wait);
      this.#wait = undefined;
      this.#say(false);
    }, 0);
  }
}

export interface WaysOut {
  readonly later: () => void;
  readonly passOver: () => void;
  readonly hold: HoldClock;
}
export const DecideLaterContext = createContext<WaysOut | null>(null);

/** How long a page may hold Next (reading, saving, waiting for facts) before it offers "Decide later" on its own. */
const STUCK_AFTER_MS = 10_000;
/** A new read has this long before a failure count may offer the button (a double tap on Try again). */
const FRESH_MS = 1_000;

/**
 * Whether the page is stuck: it has held Next for `STUCK_AFTER_MS` without a break (one clock for the whole visit), or what it reads failed
 * twice running. It lets go the moment Next is free again. The failure count does not speak in the first second of a new read.
 */
export function useStuck(held: boolean, failures: number): boolean {
  const shared = useContext(DecideLaterContext)?.hold;
  const own = useRef<HoldClock | null>(null);
  own.current ??= new HoldClock();
  const clock = shared ?? own.current;
  const [, redraw] = useState(0);
  const [fresh, setFresh] = useState(false);
  useLayoutEffect(() => clock.subscribe(() => redraw(count => count + 1)), [clock]);
  useLayoutEffect(() => {
    if (!held) {
      setFresh(false);
      return;
    }
    setFresh(true);
    clock.acquire();
    const young = setTimeout(() => setFresh(false), FRESH_MS);
    return () => {
      clearTimeout(young);
      clock.release();
    };
  }, [held, clock]);
  return (held && clock.stuck) || (failures >= 2 && !(held && fresh));
}

/** "Decide later": drawn only where the frame offers the way out. */
export function DecideLaterButton({ show }: { readonly show: boolean }): ReactNode {
  const ways = useContext(DecideLaterContext);
  if (!show || ways === null) return null;
  return (
    <button
      type="button"
      className="fy-inline-action fy-decide-later"
      data-permissions-decide-later=""
      onClick={ways.later}
    >
      Decide later
    </button>
  );
}

/** "Go on": the page has nothing to ask for the tools picked, and the person passes it over. */
export function PassOverButton(): ReactNode {
  const ways = useContext(DecideLaterContext);
  if (ways === null) return null;
  return (
    <button type="button" className="fy-inline-action" data-permissions-pass-over="" onClick={ways.passOver}>
      Go on
    </button>
  );
}
