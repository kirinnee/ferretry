/**
 * HIS TICKS ON A TO-DO, as the page holds them: a tick shows at once, is sent, and goes back with a sentence when the machine refuses it.
 *
 * What the machine last CONFIRMED is remembered for each step, and a refused tick goes back to THAT (never to the read from before his
 * earlier ticks). A step's requests go one after the other, each sending the newest wish, so two quick taps can never arrive in the wrong
 * order. After any failure the round is read again (the tick may have been kept and only its answer lost). Every NEW read drops what this
 * device only believes: a tick no request is still carrying is the machine's again, so a second device's change shows here.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { type ItemPageView, type Tick, tickRefusal } from '../../../lib/item-page.ts';

export interface ItemTicks {
  readonly isDone: (step: string) => boolean;
  /** Flips one step. */
  readonly toggle: (step: string) => void;
  /** Ticks every step not yet done and waits for every step's requests; true only when the machine HOLDS every step as done. */
  readonly tickAll: () => Promise<boolean>;
  /** The sentence of the last refused tick, until the next one. */
  readonly refused: string | null;
}

export function useItemTicks(args: {
  readonly page: ItemPageView;
  readonly round: number;
  readonly canTick: boolean;
  readonly onTick: (tick: Tick) => Promise<void>;
  /** A new read of the round (any new object): what is only believed here is let go. */
  readonly stamp: unknown;
  /** The round is read again (after a failure, or when the machine says a step's words changed). */
  readonly onRefresh?: (() => void) | undefined;
}): ItemTicks {
  const { page, round, canTick, onTick, stamp, onRefresh } = args;
  const [local, setLocal] = useState<Readonly<Record<string, boolean>>>({});
  const [refused, setRefused] = useState<string | null>(null);
  /** What the machine last said for each step (from a read, or a tick it kept). */
  const confirmed = useRef(new Map<string, boolean>());
  /** The newest wish per step, with the words and the round he SAW when he tapped, and how many requests of a step are queued or on their way. */
  const wish = useRef(new Map<string, { readonly done: boolean; readonly text: string; readonly round: number }>());
  const pending = useRef(new Map<string, number>());
  const queue = useRef(new Map<string, Promise<boolean>>());
  const live = useRef({ page, round, onTick, onRefresh });
  live.current = { page, round, onTick, onRefresh };

  /** What the machine holds for a step right now: the last thing it confirmed, else the read. */
  const held = useCallback(
    (step: string): boolean => confirmed.current.get(step) ?? live.current.page.done.has(step),
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new read (`stamp`) is the signal; the rest is read from `live`
  useEffect(() => {
    const next = new Map<string, boolean>();
    for (const [step, value] of confirmed.current) if ((pending.current.get(step) ?? 0) > 0) next.set(step, value);
    confirmed.current = next;
    setLocal(held => {
      const kept: Record<string, boolean> = {};
      for (const [step, value] of Object.entries(held)) if ((pending.current.get(step) ?? 0) > 0) kept[step] = value;
      return kept;
    });
  }, [stamp]);

  const isDone = useCallback(
    (step: string): boolean => (Object.hasOwn(local, step) ? (local[step] as boolean) : held(step)),
    [local, held],
  );

  /**
   * One request of a step: sends the newest wish when the machine does not hold it yet. True only when the machine holds what was wished;
   * a wish an earlier refusal threw away is not held (false), so nothing downstream counts it as kept.
   */
  const run = useCallback(async (step: string): Promise<boolean> => {
    const { onTick: send, onRefresh: refresh } = live.current;
    const target = wish.current.get(step);
    if (target === undefined) return false;
    const current = confirmed.current.get(step) ?? live.current.page.done.has(step);
    if (target.done === current) return true;
    try {
      // The words and the round are the ones he saw when he TAPPED: the machine refuses a tick for a step that reads otherwise by now.
      await send({ round: target.round, step, text: target.text, done: target.done });
      confirmed.current.set(step, target.done);
      return true;
    } catch (failure) {
      // Back to what the machine last confirmed, and the round is read again: the tick may have been kept and only its answer lost.
      wish.current.delete(step);
      const back = confirmed.current.get(step) ?? live.current.page.done.has(step);
      setLocal(prev => ({ ...prev, [step]: back }));
      setRefused(tickRefusal(failure));
      refresh?.();
      return false;
    }
  }, []);

  const request = useCallback(
    (step: string, done: boolean): Promise<boolean> => {
      const { page: now, round } = live.current;
      wish.current.set(step, { done, text: now.steps.find(each => each.id === step)?.text ?? '', round });
      setLocal(prev => ({ ...prev, [step]: done }));
      pending.current.set(step, (pending.current.get(step) ?? 0) + 1);
      const tail = queue.current.get(step) ?? Promise.resolve(true);
      const next = tail
        .then(() => run(step))
        .finally(() => pending.current.set(step, (pending.current.get(step) ?? 1) - 1));
      queue.current.set(step, next);
      return next;
    },
    [run],
  );

  const toggle = useCallback(
    (step: string): void => {
      if (!canTick) return;
      setRefused(null);
      void request(step, !isDone(step));
    },
    [canTick, isDone, request],
  );

  const tickAll = useCallback(async (): Promise<boolean> => {
    if (!canTick) return false;
    setRefused(null);
    const steps = live.current.page.steps;
    for (const step of steps) if (!isDone(step.id)) void request(step.id, true);
    // Every step's queue is waited for, also a tick still on its way that already LOOKS done: the answer never overtakes a tick.
    await Promise.all(steps.map(step => queue.current.get(step.id) ?? Promise.resolve(true)));
    return live.current.page.steps.every(step => held(step.id));
  }, [canTick, isDone, request, held]);

  return { isDone, toggle, tickAll, refused };
}
