/**
 * THE DECK'S LIST AND ITS PASSES. `opened` is every id the deck has held (what "new" is measured from); `order` is the pass on screen:
 * the first pass is `opened`, a review pass is the skipped ones alone in the order they were shown.
 *
 * AN ITEM THAT CAME BACK: one answered or put off here is "handled". Once the list has been seen without it, it has left; if it stands in the
 * list again after that (a Later fell due, something happened and it reopened), it is open like any new one. Until the list has dropped it,
 * it is only on its way out and is not counted.
 */

import { useCallback, useEffect, useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { openDeck } from './deck-order.ts';

type Id = AskRow['id'];

export interface DeckLap {
  readonly opened: readonly Id[];
  readonly order: readonly Id[];
  /** An id that comes again at the end of the pass on screen (a refused answer, an Undo). One the deck does not hold changes nothing. */
  readonly toEnd: (id: string) => void;
  /** An id that is on screen again where it was (an Undo of a Later from an earlier pass): it joins the pass if it is not in it. */
  readonly join: (id: string) => void;
  /** Rows taken in after the deck opened. */
  readonly addNew: (rows: readonly AskRow[]) => void;
  /** Starts a pass with exactly these ids. */
  readonly startPass: (ids: readonly Id[]) => void;
  /** Ids that were answered or put off here, the list dropped them, and the list holds them again. */
  readonly back: ReadonlySet<string>;
  /** An id answered or put off here: the list has not dropped it yet. */
  readonly handle: (id: string) => void;
  /** Ids put off by a Later the machine took and no Undo took back, with the time each comes back, until the list shows them so under Later. */
  readonly putOff: ReadonlyMap<string, Date>;
  readonly putOffAdd: (id: string, at: Date) => void;
  readonly putOffDrop: (id: string) => void;
}

export function useDeckLap(
  start: readonly AskRow[],
  rows: readonly Pick<AskRow, 'id'>[],
  later: readonly Pick<AskRow, 'id' | 'snoozedUntil'>[] = [],
): DeckLap {
  const [opened, setOpened] = useState<readonly Id[]>(() => [...openDeck(start)]);
  const [pass, setPass] = useState<readonly Id[] | null>(null);
  const [putOff, setPutOff] = useState<ReadonlyMap<string, Date>>(new Map());
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const handle = useCallback((id: string) => {
    setHandled(held => new Set(held).add(id));
    setGone(held => {
      if (!held.has(id)) return held;
      const next = new Set(held);
      next.delete(id);
      return next;
    });
  }, []);
  // The list is seen without a handled item: it has left.
  useEffect(() => {
    const open = new Set<string>(rows.map(row => row.id));
    setGone(held => {
      const left = [...handled].filter(id => !open.has(id) && !held.has(id));
      return left.length === 0 ? held : new Set([...held, ...left]);
    });
  }, [rows, handled]);
  const listed = new Set<string>(rows.map(row => row.id));
  const back = new Set([...gone].filter(id => listed.has(id)));
  const toEnd = useCallback((id: string) => {
    // The id is taken from the deck's own list, so what moves is always one the deck holds.
    const again = (held: readonly Id[]): readonly Id[] => {
      const same = held.find(each => each === id);
      return same === undefined ? held : [...held.filter(each => each !== id), same];
    };
    setOpened(again);
    setPass(held => (held === null ? null : again(held)));
  }, []);
  const join = useCallback(
    (id: string) => {
      const same = opened.find(each => each === id);
      if (same === undefined) return;
      setPass(held => (held === null || held.some(each => each === id) ? held : [...held, same]));
    },
    [opened],
  );
  const addNew = useCallback((more: readonly AskRow[]) => {
    const ids = openDeck(more);
    const take = (held: readonly Id[]) => [...held.filter(id => !ids.some(each => each === id)), ...ids];
    setOpened(take);
    setPass(held => (held === null ? null : take(held)));
    const without = (held: ReadonlySet<string>) => new Set([...held].filter(id => !ids.some(each => each === id)));
    setHandled(without);
    setGone(without);
  }, []);
  const startPass = useCallback((ids: readonly Id[]) => setPass(ids), []);
  const putOffAdd = useCallback((id: string, at: Date) => setPutOff(held => new Map(held).set(id, at)), []);
  const putOffDrop = useCallback(
    (id: string) =>
      setPutOff(held => {
        if (!held.has(id)) return held;
        const next = new Map(held);
        next.delete(id);
        return next;
      }),
    [],
  );
  // The list shows it under Later with that very time: from here on the list knows best, also when its ferret closes it.
  useEffect(() => {
    for (const [id, at] of putOff)
      if (later.some(row => row.id === id && Date.parse(row.snoozedUntil ?? '') === at.getTime())) putOffDrop(id);
  }, [later, putOff, putOffDrop]);
  return { opened, order: pass ?? opened, toEnd, join, addNew, startPass, back, handle, putOff, putOffAdd, putOffDrop };
}
