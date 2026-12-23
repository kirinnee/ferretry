/**
 * What an ask page, drawn as a deck card, tells the deck: what it has read (so the deck knows what may be swiped) and the one
 * handle that presses an answer through the page's own path. A component of its own so its hooks stay above any early return of the page.
 */

import { useEffect, useRef } from 'react';
import type { AskChoice } from '../agenda/ask-need.tsx';
import type { AskDeckSeam } from './deck-seam.ts';
import type { DeckFacts } from './swipe-rules.ts';

export function DeckReporter({
  deck,
  id,
  facts,
  choices,
  ready,
  heldNow,
}: {
  readonly deck: AskDeckSeam;
  readonly id: string;
  readonly facts: DeckFacts;
  readonly choices: readonly AskChoice[];
  /** Whether an answer may be held right now: swipeable, nothing typed, nothing on its way, no answer held already. */
  readonly ready: () => boolean;
  /** Set by the page when the last press was held. */
  readonly heldNow: { current: boolean };
}) {
  const key = JSON.stringify(facts);
  const latest = useRef({ choices, facts, ready });
  latest.current = { choices, facts, ready };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the facts are compared by value (`key`): a new object of the same facts is not news
  useEffect(() => {
    deck.facts(id, latest.current.facts);
  }, [deck, id, key]);
  useEffect(() => {
    deck.handle.current = {
      answer: (answerKey, label) => {
        const choice = latest.current.choices.find(each => each.key === answerKey && each.label === label);
        if (choice === undefined || !latest.current.ready()) return false;
        heldNow.current = false;
        choice.onPress();
        return heldNow.current;
      },
    };
    return () => {
      deck.handle.current = null;
    };
  }, [deck, heldNow]);
  return null;
}
