/**
 * ROWS THAT HOLD STILL UNDER A FINGER. A ferret that changes moves to the top of its group (the list sorts by when each last
 * did something), and a row that jumps just as a thumb lands on it is a wrong tap. While a pointer is down on the list, and for
 * {@link AFTER_POINTER_MS} after it lifts, and for {@link AFTER_KEY_MS} after the last arrow or Tab inside it, the rows keep the
 * order they had: a row's values change in place, a row that left stays, a row that arrived waits. Then the list moves once.
 * (Focus alone does not hold the list: a clicked row keeps focus for hours.)
 */

import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { ListedFerret } from '../../../contract/index.ts';
import { realTimers, type Timers } from './use-timed.ts';

export const AFTER_POINTER_MS = 600;
export const AFTER_KEY_MS = 3000;

const MOVING_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'Tab', 'Home', 'End', 'PageUp', 'PageDown']);

/** What to put on the list's container so it knows a hand is on it. */
export interface ListFreeze {
  readonly frozen: boolean;
  readonly handlers: {
    readonly onPointerDown: () => void;
    readonly onPointerUp: () => void;
    readonly onPointerCancel: () => void;
    readonly onKeyDown: (event: KeyboardEvent) => void;
  };
}

export function useListFreeze(timers: Timers = realTimers): ListFreeze {
  const [down, setDown] = useState(false);
  const [timed, setTimed] = useState(false);
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const hold = (ms: number): void => {
    cancel.current?.();
    setTimed(true);
    cancel.current = timers.after(ms, () => setTimed(false));
  };
  const lift = (): void => {
    setDown(false);
    hold(AFTER_POINTER_MS);
  };
  return {
    frozen: down || timed,
    handlers: {
      onPointerDown: () => setDown(true),
      onPointerUp: lift,
      onPointerCancel: lift,
      onKeyDown: event => {
        if (MOVING_KEYS.has(event.key)) hold(AFTER_KEY_MS);
      },
    },
  };
}

/** The rows as they are drawn: the current ones, or, while frozen, the ones last drawn with their values brought up to date. */
export function useSettledRows(ferrets: readonly ListedFerret[], frozen: boolean): readonly ListedFerret[] {
  const drawn = useRef<readonly ListedFerret[]>(ferrets);
  const settled = useMemo<readonly ListedFerret[]>(() => {
    if (!frozen) return ferrets;
    const now = new Map(ferrets.map(ferret => [ferret.id, ferret] as const));
    return drawn.current.map(old => {
      const current = now.get(old.id);
      if (current === undefined) return old;
      return current.stateAt === old.stateAt ? current : { ...current, stateAt: old.stateAt };
    });
  }, [ferrets, frozen]);
  drawn.current = settled;
  return settled;
}
