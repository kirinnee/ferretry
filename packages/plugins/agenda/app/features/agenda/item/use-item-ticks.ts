/**
 * HIS TICKS ON A TO-DO, as the page holds them: a tick shows at once, is sent, and goes back with a sentence when the machine refuses it.
 * What the machine says (the read's ticks) wins over what this device only believes: when the read changes, every tick that is no longer in
 * flight is dropped, so a second device's change shows here and this device's own settled ticks agree with it.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { isStaleTick, type ItemPageView, type Tick, tickRefusal } from '../../../lib/item-page.ts';

export interface ItemTicks {
  readonly isDone: (step: string) => boolean;
  /** Flips one step. */
  readonly toggle: (step: string) => void;
  /** Ticks every step not yet done; true when the machine kept all of them. */
  readonly tickAll: () => Promise<boolean>;
  /** The sentence of the last refused tick, until the next one. */
  readonly refused: string | null;
}

export function useItemTicks(args: {
  readonly page: ItemPageView;
  readonly round: number;
  readonly canTick: boolean;
  readonly onTick: (tick: Tick) => Promise<void>;
  /** The machine says a step's words changed since it was drawn: the round is read again. */
  readonly onStale?: (() => void) | undefined;
}): ItemTicks {
  const { page, round, canTick, onTick, onStale } = args;
  const [local, setLocal] = useState<Readonly<Record<string, boolean>>>({});
  const [refused, setRefused] = useState<string | null>(null);
  /** How many requests are on their way per step, and the number of the newest press. */
  const flying = useRef(new Map<string, number>());
  const newest = useRef(new Map<string, number>());
  const serverKey = `${String(round)}:${[...page.done].sort().join(',')}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the read changing is the signal
  useEffect(() => {
    setLocal(held => {
      const kept: Record<string, boolean> = {};
      for (const [step, value] of Object.entries(held)) if ((flying.current.get(step) ?? 0) > 0) kept[step] = value;
      return kept;
    });
  }, [serverKey]);

  const isDone = useCallback((step: string): boolean => local[step] ?? page.done.has(step), [local, page.done]);

  const send = useCallback(
    async (step: string, done: boolean): Promise<boolean> => {
      const mine = (newest.current.get(step) ?? 0) + 1;
      newest.current.set(step, mine);
      flying.current.set(step, (flying.current.get(step) ?? 0) + 1);
      setLocal(held => ({ ...held, [step]: done }));
      try {
        // The words of the step as drawn: the machine refuses a tick for a step that reads otherwise by now.
        const text = page.steps.find(each => each.id === step)?.text ?? '';
        await onTick({ round, step, text, done });
        return true;
      } catch (failure) {
        // Only the newest press puts it back: an older, refused one must not undo a later tick that was kept.
        if (newest.current.get(step) === mine) {
          setLocal(held => {
            const { [step]: _gone, ...rest } = held;
            return rest;
          });
        }
        setRefused(tickRefusal(failure));
        if (isStaleTick(failure)) onStale?.();
        return false;
      } finally {
        flying.current.set(step, Math.max(0, (flying.current.get(step) ?? 1) - 1));
      }
    },
    [onTick, onStale, page.steps, round],
  );

  const toggle = useCallback(
    (step: string): void => {
      if (!canTick) return;
      setRefused(null);
      void send(step, !isDone(step));
    },
    [canTick, isDone, send],
  );

  const tickAll = useCallback(async (): Promise<boolean> => {
    if (!canTick) return false;
    setRefused(null);
    const open = page.steps.filter(step => !isDone(step.id));
    const kept = await Promise.all(open.map(step => send(step.id, true)));
    return kept.every(Boolean);
  }, [canTick, isDone, page.steps, send]);

  return { isDone, toggle, tickAll, refused };
}
