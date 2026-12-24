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
  newest.current = later;
  const canLater = later !== null;
  const stable = useRef<LaterAct>(until => {
    const act = newest.current;
    return act === null ? Promise.reject(new Error('This item cannot be put off.')) : act(until);
  });
  const capture = useRef(() => newest.current);
  useEffect(() => {
    deck.facts({ id, version, later: canLater ? stable.current : null, capture: capture.current });
  }, [deck, id, version, canLater]);
  return null;
}
