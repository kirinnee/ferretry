/** What an ask page tells its deck, in one place so the page keeps one small tag: its version and the Later it can do. */

import { useEffect } from 'react';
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
  useEffect(() => deck.facts(id, version), [deck, id, version]);
  useEffect(() => {
    deck.later.current = later;
    return () => {
      if (deck.later.current === later) deck.later.current = null;
    };
  }, [deck, later]);
  return null;
}
