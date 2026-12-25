import { createContext, type RefObject, useContext, useEffect, useMemo, useRef } from 'react';

/**
 * A BACK OR FORWARD THAT WOULD LOSE SOMETHING IS HELD UNTIL THE PERSON ANSWERS (the phone's Back key, a swipe, `history.go`).
 *
 * The browser has ALREADY moved when `popstate` comes, and a page drawn for the new address drops the form being asked about. So
 * the event is stopped before anything reads it, the address goes home again, and only THEN is the question asked: a Stay finds the
 * page, the address and the trail exactly as they were, and no entry is ever added. A Leave makes the step that was asked for, once.
 *
 * Only a step between two entries the router knows is held (`fyIndex` differs). An entry a sheet pushed for its own Back carries the
 * index of the page under it (`ui/hooks/use-back-dismiss.ts`), so closing that sheet asks nothing. A step to another document never
 * comes here: the browser's own `beforeunload` prompt covers it.
 */

/** What stands between a step and the page: the unsaved-changes guard (`compose/unsaved-guard.tsx`) takes this seat. */
export interface StepGate {
  /** Whether leaving now would lose something. */
  readonly holds: () => boolean;
  /** Asks the person, with the address already home; `proceed` makes the step they had asked for. */
  readonly ask: (proceed: () => void) => void;
}

/** `returning`: on the way home from a held step to the entry at `to`. `leaving`: the next step is let through. */
type Phase = { readonly kind: 'idle' | 'leaving' } | { readonly kind: 'returning'; readonly to: number };

const IDLE: Phase = { kind: 'idle' };
const LEAVING: Phase = { kind: 'leaving' };
/** Another Back can land before the way home does: the rest is made up for once the steps have stopped coming. */
const SETTLED_MS = 60;

export const StepGateContext = createContext<RefObject<StepGate | null> | null>(null);

interface HeldSteps {
  readonly seat: RefObject<StepGate | null>;
  /** The router is about to step back itself, for somebody who has already answered. */
  readonly letThrough: () => void;
  /** The router went somewhere else: a step still let through is over. */
  readonly forget: () => void;
}

/** `here`: the index of the entry on screen. `indexOf`: the index a `history.state` carries, if it is one of the router's. */
export function useHeldSteps(
  browser: Window,
  here: () => number,
  indexOf: (state: unknown) => number | undefined,
): HeldSteps {
  const seat = useRef<StepGate | null>(null);
  const phase = useRef<Phase>(IDLE);
  const reads = useRef({ here, indexOf });
  reads.current = { here, indexOf };

  useEffect(() => {
    let settling: ReturnType<typeof setTimeout> | undefined;
    // The address is home whenever this runs, and `to` is another entry: never `go(0)`, which reloads the page.
    const step = (to: number): void => {
      phase.current = LEAVING;
      browser.history.go(to - reads.current.here());
    };
    const onStep = (event: Event): void => {
      const home = reads.current.here();
      const at = reads.current.indexOf(browser.history.state);
      const now = phase.current;
      if (now.kind === 'returning') {
        event.stopImmediatePropagation();
        clearTimeout(settling);
        if (at !== home) {
          // From an entry without an index: one entry nearer, and the next step says the rest.
          const by = at === undefined ? Math.sign(home - now.to) : home - at;
          settling = setTimeout(() => browser.history.go(by), SETTLED_MS);
          return;
        }
        phase.current = IDLE;
        const gate = seat.current;
        if (gate === null) step(now.to);
        else gate.ask(() => step(now.to));
        return;
      }
      if (now.kind === 'leaving') {
        phase.current = IDLE;
        return;
      }
      if (at === undefined || at === home || seat.current?.holds() !== true) return;
      event.stopImmediatePropagation();
      phase.current = { kind: 'returning', to: at };
      browser.history.go(home - at);
    };
    // CAPTURE: at the window these run before every other listener, so a held step is seen by no part of the page.
    browser.addEventListener('popstate', onStep, { capture: true });
    return () => {
      clearTimeout(settling);
      browser.removeEventListener('popstate', onStep, { capture: true });
    };
  }, [browser]);

  return useMemo<HeldSteps>(
    () => ({
      seat,
      letThrough: () => {
        phase.current = LEAVING;
      },
      forget: () => {
        if (phase.current.kind === 'leaving') phase.current = IDLE;
      },
    }),
    [],
  );
}

/** Takes the seat for as long as the caller is mounted. Outside a router (a form drawn on its own) there is no step to hold. */
export function useStepGate(gate: StepGate): void {
  const seat = useContext(StepGateContext);
  useEffect(() => {
    if (seat === null) return;
    seat.current = gate;
    return () => {
      if (seat.current === gate) seat.current = null;
    };
  }, [seat, gate]);
}
