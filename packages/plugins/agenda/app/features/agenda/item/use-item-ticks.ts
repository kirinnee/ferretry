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
  /** The newest wish per step, and how many requests of a step are queued or on their way, and the tail of its queue. */
  const wish = useRef(new Map<string, boolean>());
  const pending = useRef(new Map<string, number>());
  const queue = useRef(new Map<string, Promise<boolean>>());
  const live = useRef({ page, round, onTick, onRefresh });
  live.current = { page, round, onTick, onRefresh };

  const confirmedOf = useCallback(
    (step: string): boolean => confirmed.current.get(step) ?? page.done.has(step),
    [page.done],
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
    (step: string): boolean => (Object.hasOwn(local, step) ? (local[step] as boolean) : confirmedOf(step)),
    [local, confirmedOf],
  );

  /** One request of a step: sends the newest wish when the machine does not hold it yet. */
  const run = useCallback(async (step: string): Promise<boolean> => {
    const { page: current, round: now, onTick: send, onRefresh: refresh } = live.current;
    const target = wish.current.get(step);
    const held = confirmed.current.get(step) ?? current.done.has(step);
    if (target === undefined || target === held) return true;
    try {
      // The words of the step as drawn: the machine refuses a tick for a step that reads otherwise by now.
      const text = current.steps.find(each => each.id === step)?.text ?? '';
      await send({ round: now, step, text, done: target });
      confirmed.current.set(step, target);
      return true;
    } catch (failure) {
      // Back to what the machine last confirmed, and the round is read again: the tick may have been kept and only its answer lost.
      wish.current.delete(step);
      const back = confirmed.current.get(step) ?? current.done.has(step);
      setLocal(prev => ({ ...prev, [step]: back }));
      setRefused(tickRefusal(failure));
      refresh?.();
      return false;
    }
  }, []);

  const request = useCallback(
    (step: string, done: boolean): Promise<boolean> => {
      wish.current.set(step, done);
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
    const open = page.steps.filter(step => !isDone(step.id));
    const kept = await Promise.all(open.map(step => request(step.id, true)));
    return kept.every(Boolean);
  }, [canTick, isDone, page.steps, request]);

  return { isDone, toggle, tickAll, refused };
}
