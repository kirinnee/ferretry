/**
 * SORT QUICKLY: one open ask at a time, over the place it was opened from (Inbox or Requests). A card IS the ask page of that item
 * (`AskPage`, same parts, same buttons, same real message box); this file only brings the next one, keeps the undo window, and lets
 * a finger or the arrow keys press the card's own answers where `swipe-rules.ts` allows it.
 *
 * The list is taken ONCE when the deck opens. An item answered or closed elsewhere drops out; one raised since waits for "All sorted",
 * which offers it. X, leaving the page or a hidden tab sends the answer that waits, once, and goes back to the list.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { Button } from '../../shell.ts';
import { AskPage } from '../agenda/ask-page.tsx';
import { arrivals, keepOpen, openDeck } from './deck-order.ts';
import type { AskDeckSeam } from './deck-seam.ts';
import { SwipeCard } from './swipe-card.tsx';
import { type Direction, ownsKeys } from './swipe-gesture.ts';
import { type DeckFacts, directionOfKey, swipeKind, swipeMap } from './swipe-rules.ts';
import { createUndoHold } from './undo-hold.ts';
import './deck.css';

/** The arrow keys are for a screen with room; a phone has fingers. */
const WIDE = '(min-width: 768px)';

/** Motion is off when the system asks for it or Settings › Appearance › Motion says reduced. */
const motionIsReduced = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.documentElement.dataset.motion === 'reduced';

export interface DeckProps {
  readonly runtime: AgendaRuntime;
  /** The open rows right now: the deck drops the ones that left and offers the ones that came. */
  readonly rows: readonly AskRow[];
  /** The rows the deck sorts, as the place listed them when the owner pressed the button. */
  readonly start: readonly AskRow[];
  readonly place: 'Inbox' | 'Requests';
  /** Back to the list. */
  readonly onClose: () => void;
}

const NO_FACTS: DeckFacts = {
  ask: undefined,
  notesReady: false,
  answers: [],
  ownedByPlugin: false,
  round: undefined,
  asking: false,
};

export function Deck({ runtime, rows, start, place, onClose }: DeckProps) {
  const [opened, setOpened] = useState(() => openDeck(start));
  /** Items passed (answered into the window, or skipped for now): the deck does not come back to them unless Undo says so. */
  const [passed, setPassed] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ readonly id: string; readonly message: string } | null>(null);
  const [reported, setReported] = useState<{ readonly id: string; readonly facts: DeckFacts } | null>(null);
  const hold = useMemo(() => createUndoHold(), []);
  const waiting = useSyncExternalStore(hold.subscribe, hold.waiting, hold.waiting);
  const handle = useRef<AskDeckSeam['handle']['current']>(null);
  const [reduced] = useState(motionIsReduced);
  const live = keepOpen(opened, rows);
  const current = live.find(id => !passed.has(id));
  const position = current === undefined ? opened.length : opened.indexOf(current) + 1;
  const later = arrivals(opened, rows);
  const where = runtime.name;
  const focusNext = useRef<HTMLDivElement | null>(null);

  const pass = useCallback((id: string) => setPassed(before => new Set(before).add(id)), []);
  const bring = useCallback(
    (id: string) =>
      setPassed(before => {
        const next = new Set(before);
        next.delete(id);
        return next;
      }),
    [],
  );

  const seam = useMemo<AskDeckSeam>(
    () => ({
      facts: (id, facts) => setReported({ id, facts }),
      handle,
      where,
      hold: (id, held) => {
        pass(id);
        setRefusal(null);
        hold.hold({
          ...held,
          restore: returned => {
            // The words go back first, so the card that comes back finds them.
            held.restore(returned);
            bring(id);
            if (returned.why === 'refused') setRefusal({ id, message: returned.message });
          },
        });
      },
      onSent: pass,
    }),
    [hold, where, pass, bring],
  );

  const leave = useCallback(async () => {
    await hold.flush();
    onClose();
  }, [hold, onClose]);

  // Leaving the page, or hiding the tab, sends what waits; so does closing the deck any other way (unmount).
  useEffect(() => {
    const hidden = (): void => {
      if (document.visibilityState === 'hidden') void hold.flush();
    };
    const gone = (): void => void hold.flush();
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', gone);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', gone);
      void hold.flush();
    };
  }, [hold]);

  // What a card says about itself counts only for the card on screen: the one before it may report a moment later.
  const facts = reported !== null && reported.id === current ? reported.facts : NO_FACTS;
  const kind = swipeKind(facts);
  const map = swipeMap(kind, facts.answers);
  const says = useMemo<Partial<Record<Direction, string>>>(() => {
    const words: Partial<Record<Direction, string>> = { down: 'Next: stays open' };
    for (const [direction, answer] of Object.entries(map)) words[direction as Direction] = `Send: ${answer.label}`;
    return words;
  }, [map]);

  const press = (direction: Direction): boolean => {
    if (current === undefined) return false;
    if (direction === 'down') {
      pass(current);
      return true;
    }
    const answer = map[direction];
    return answer === undefined ? false : (handle.current?.answer(answer.key) ?? false);
  };

  // On a wide screen the arrow keys do the same. No key does anything while a field has the focus.
  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!window.matchMedia(WIDE).matches || ownsKeys(event.target)) return;
      const direction = directionOfKey(event.key);
      if (direction === undefined) return;
      if (pressRef.current(direction)) event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Focus lands on the next card.
  useEffect(() => {
    if (current !== undefined) focusNext.current?.focus({ preventScroll: true });
  }, [current]);

  const undo = (): void => {
    hold.undo();
  };

  return (
    <section aria-label={`Sort quickly: ${place}`} className="fy-deck" data-deck="" data-place={place}>
      <header className="fy-deck__bar">
        <p className="fy-deck__count" data-deck-count="" role="status">
          {current === undefined ? 'All sorted' : `${position} of ${opened.length}`}
        </p>
        {current === undefined ? null : (
          <Button data-deck-next="" onClick={() => pass(current)} size="sm" type="button" variant="quiet">
            Next
          </Button>
        )}
        {waiting === undefined ? null : (
          <p className="fy-deck__undo" data-deck-undo="" role="status">
            {waiting}{' '}
            <Button data-deck-undo-button="" onClick={undo} size="sm" type="button" variant="quiet">
              Undo
            </Button>
          </p>
        )}
      </header>
      {refusal === null ? null : (
        <p className="fy-ask-page__error" data-deck-refused="" role="alert">
          {refusal.message}
        </p>
      )}
      {current === undefined ? (
        <div className="fy-deck__done" data-deck-done="">
          <h2 className="fy-deck__done-title">All sorted</h2>
          <p>
            {later.length === 0
              ? 'Nothing else is open.'
              : `${later.length} new ${later.length === 1 ? 'item' : 'items'} came in while you sorted.`}
          </p>
          <div className="fy-deck__done-tools">
            {later.length === 0 ? null : (
              <Button
                onClick={() => {
                  setOpened(openDeck(later));
                  setPassed(new Set());
                }}
                type="button"
                variant="primary"
              >
                Sort the new ones
              </Button>
            )}
            <Button onClick={() => void leave()} type="button" variant="secondary">
              Back to {place}
            </Button>
          </div>
        </div>
      ) : (
        <SwipeCard key={current} onCommit={press} reduced={reduced} says={says}>
          <div data-deck-focus="" ref={focusNext} tabIndex={-1}>
            <AskPage
              ask={current}
              closeLabel={`Back to ${place}`}
              deck={seam}
              onBack={() => void leave()}
              runtime={runtime}
            />
          </div>
        </SwipeCard>
      )}
      {current === undefined ? null : (
        <p className="fy-deck__hint" data-deck-hint="">
          {kind === 'none'
            ? 'Swipe down for the next one. It stays open.'
            : 'Swipe to answer. Swipe down for the next one: it stays open.'}
        </p>
      )}
    </section>
  );
}
