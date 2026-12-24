/** What an ask page tells its deck: one fact (id, version, the Later it can do), published when one of them changes. */

import { useEffect, useRef } from 'react';
import type { AskDeckSeam, LaterAct } from './deck-seam.ts';

export function DeckReporter({
  deck,
  id,
  version,
  later,
}: {
  readonly deck: AskDeckSeam;
  readonly id: string;
  readonly version: string;
  readonly later: LaterAct | null;
}) {
  // The page makes a new function on every render; the deck gets one that never changes for this item and calls the newest.
  const newest = useRef(later);
  // Once an item is put off its page draws with no Later of its own; the act the bar holds (Undo, Change) must still work.
  if (later !== null) newest.current = later;
  const canLater = later !== null;
  const stable = useRef<LaterAct>(
    until => newest.current?.(until) ?? Promise.reject(new Error('This item cannot be put off.')),
  );
  useEffect(() => {
    deck.facts({ id, version, later: canLater ? stable.current : null });
  }, [deck, id, version, canLater]);
  return null;
}
