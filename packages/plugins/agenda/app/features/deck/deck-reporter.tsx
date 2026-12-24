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
  // The act that was really pressed: once an item is put off its page draws with no Later, yet Undo and Change go on with that very act.
  const kept = useRef<LaterAct | null>(null);
  const canLater = later !== null;
  const stable = useRef<LaterAct>(until => {
    const act = newest.current ?? kept.current;
    if (act === null) return Promise.reject(new Error('This item cannot be put off.'));
    return act(until).then(outcome => {
      // Only an act the machine took is kept (an Undo ends it): a refused or unsure first Later keeps nothing.
      if (outcome === 'sent') kept.current = until === null ? null : act;
      return outcome;
    });
  });
  useEffect(() => {
    deck.facts({ id, version, later: canLater ? stable.current : null });
  }, [deck, id, version, canLater]);
  return null;
}
