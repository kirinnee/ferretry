/**
 * SORT QUICKLY: one open ask at a time, over the place it was opened from (Inbox or Requests). A card IS the ask page of that item
 * (`AskPage`, same parts, same buttons, same real message box); this file only brings the next one, keeps the undo window, and lets
 * a finger or the arrow keys press the card's own answers where `swipe-rules.ts` allows it.
 *
 * The list is taken ONCE when the deck opens. An item answered or closed elsewhere drops out; one raised since waits for "All sorted",
 * which offers it. X, leaving the page or a hidden tab sends the answer that waits, once, and goes back to the list — unless the last
 * answer came back refused or unknown, when the card stays with the reason.
 */

import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { Button } from '../../shell.ts';
import { AskPage } from '../agenda/ask-page.tsx';
import { arrivals, keepOpen, openDeck } from './deck-order.ts';
import type { AskDeckSeam } from './deck-seam.ts';
import { CHANGED, MAY_BE_OPEN, NEXT, NEXT_STAMP, NOT_SURE, TYPED_SOMETHING } from './deck-words.ts';
import { SwipeCard } from './swipe-card.tsx';
import { type Direction, ownsKeys } from './swipe-gesture.ts';
import {
  type DeckFacts,
  directionOfKey,
  resolveSwipe,
  type Snapshot,
  snapshotOf,
  swipeBlocked,
  swipeKind,
  swipeMap,
} from './swipe-rules.ts';
import { createUndoHold } from './undo-hold.ts';
import './deck.css';

/** The arrow keys are for a screen with room; a phone has fingers. */
const WIDE = '(min-width: 768px)';

/** Motion is off when the system asks for it or Settings › Appearance › Motion says reduced. */
const motionIsReduced = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.documentElement.dataset.motion === 'reduced';

/** Whether a menu or a dialog is open anywhere: then the arrow keys are theirs. */
const overlayOpen = (): boolean => document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]') !== null;

export interface DeckProps {
  readonly runtime: AgendaRuntime;
  /** The open rows of the SAME place and filter the deck was opened from, right now: the deck drops the ones that left and offers the ones that came. */
  readonly rows: readonly AskRow[];
  /** The rows the deck sorts, as the place listed them when the owner pressed the button. */
  readonly start: readonly AskRow[];
  readonly place: 'Inbox' | 'Requests';
  /** Back to the list; `notice` says what the list should still tell the owner (an answer that may not have arrived). */
  readonly onClose: (notice?: string) => void;
}

const NO_FACTS: DeckFacts = {
  ask: undefined,
  fromFerret: false,
  notesReady: false,
  boxEmpty: true,
  answers: [],
  ownedByPlugin: false,
  round: undefined,
  asking: false,
  version: '',
};

/** What is said under the bar, and about which card. */
interface Notice {
  readonly id: string | null;
  readonly message: string;
  /** A refusal or a doubt: X does not close over it. */
  readonly serious: boolean;
}

export function Deck({ runtime, rows, start, place, onClose }: DeckProps) {
  const [opened, setOpened] = useState(() => openDeck(start));
  /** Items passed (answered into the window, or skipped): the deck does not come back to them unless Undo says so. */
  const [passed, setPassed] = useState<ReadonlySet<string>>(new Set());
  /** Items a button answered at once and the machine has not yet taken: kept on screen until it has. */
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeNow = useRef<Notice | null>(null);
  noticeNow.current = notice;
  const [reported, setReported] = useState<{ readonly id: string; readonly facts: DeckFacts } | null>(null);
  const hold = useMemo(() => createUndoHold(), []);
  const waiting = useSyncExternalStore(hold.subscribe, hold.waiting, hold.waiting);
  const handle = useRef<AskDeckSeam['handle']['current']>(null);
  const [reduced] = useState(motionIsReduced);
  const live = keepOpen(opened, rows, sending);
  const current = live.find(id => !passed.has(id));
  const position = current === undefined ? opened.length : opened.indexOf(current) + 1;
  const later = arrivals(opened, rows);
  const where = runtime.name;
  const focusNext = useRef<HTMLDivElement | null>(null);
  const surface = useRef<HTMLElement | null>(null);

  const mark = useCallback(
    (id: string, add: boolean, set: typeof setPassed) =>
      set(before => {
        const next = new Set(before);
        if (add) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const pass = useCallback((id: string) => mark(id, true, setPassed), [mark]);
  const bring = useCallback((id: string) => mark(id, false, setPassed), [mark]);

  const seam = useMemo<AskDeckSeam>(
    () => ({
      facts: (id, facts) => setReported({ id, facts }),
      handle,
      where,
      hold: (id, held) => {
        pass(id);
        setNotice(null);
        hold.hold({
          ...held,
          restore: returned => {
            held.restore(returned);
            // The card comes back: with the machine's own words after a refusal, and with its own sentence when nobody knows.
            bring(id);
            if (returned.why === 'refused') setNotice({ id, message: returned.message, serious: true });
            if (returned.why === 'maybe') setNotice({ id, message: NOT_SURE, serious: true });
          },
        });
      },
      flush: () => void hold.flush(),
      onSending: id => mark(id, true, setSending),
      onSent: id => {
        mark(id, false, setSending);
        pass(id);
      },
      onRefused: id => mark(id, false, setSending),
    }),
    [hold, where, pass, bring, mark],
  );

  /** Back to the list: sends what waits, stays on a card whose answer came back refused or unknown, never waits on a dead line. */
  const leave = useCallback(async () => {
    const result = await hold.leave();
    if (noticeNow.current?.serious === true) return;
    onClose(result === 'late' ? MAY_BE_OPEN : undefined);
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
  const factsNow = useRef(facts);
  factsNow.current = facts;
  const kind = swipeKind(facts);
  const map = swipeMap(kind, facts.answers);
  const says = useMemo<Partial<Record<Direction, string>>>(() => {
    const words: Partial<Record<Direction, string>> = { down: NEXT_STAMP };
    for (const [direction, answer] of Object.entries(map)) words[direction as Direction] = `Send: ${answer.label}`;
    return words;
  }, [map]);

  /** What this card shows right now, for a gesture to carry from the moment the finger locked. */
  const capture = useCallback((): Snapshot => snapshotOf(factsNow.current), []);

  const press = (direction: Direction, held?: Snapshot): boolean => {
    if (current === undefined) return false;
    if (direction === 'down') {
      pass(current);
      setNotice(null);
      return true;
    }
    const now = snapshotOf(factsNow.current);
    const resolved = resolveSwipe(direction, held ?? now, now);
    if (resolved.kind === 'changed') {
      setNotice({ id: current, message: CHANGED, serious: false });
      return false;
    }
    if (resolved.kind === 'none') {
      // Something typed is the one reason worth saying: the buttons and Send do the answering then.
      if (factsNow.current.ask !== undefined && !factsNow.current.boxEmpty)
        setNotice({ id: current, message: TYPED_SOMETHING, serious: false });
      return false;
    }
    return handle.current?.answer(resolved.answer.key, resolved.answer.label) ?? false;
  };

  // On a wide screen the arrow keys do the same, read on the deck's own surface: not a repeat, not in a field, not under a menu.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key === 'Escape' && current === undefined && !ownsKeys(event.target) && !overlayOpen()) {
      event.preventDefault();
      void leave();
      return;
    }
    if (!window.matchMedia(WIDE).matches || ownsKeys(event.target) || overlayOpen()) return;
    const direction = directionOfKey(event.key);
    if (direction === undefined) return;
    if (press(direction)) event.preventDefault();
  };

  // Focus lands on the next card (or on the end of the deck).
  // biome-ignore lint/correctness/useExhaustiveDependencies: it moves when the card does
  useEffect(() => {
    (focusNext.current ?? surface.current)?.focus({ preventScroll: true });
  }, [current]);

  return (
    <section
      aria-label={`Sort quickly: ${place}`}
      className="fy-deck"
      data-deck=""
      data-place={place}
      onKeyDown={onKeyDown}
      ref={surface}
      tabIndex={-1}
    >
      <header className="fy-deck__bar">
        <p className="fy-deck__count" data-deck-count="" role="status">
          {current === undefined ? 'All sorted' : `${position} of ${opened.length}`}
        </p>
        {current === undefined ? null : (
          <Button data-deck-next="" onClick={() => press('down')} size="sm" type="button" variant="quiet">
            {NEXT}
          </Button>
        )}
        {waiting === undefined ? null : (
          <p className="fy-deck__undo" data-deck-undo="" role="status">
            {waiting}{' '}
            <Button data-deck-undo-button="" onClick={() => hold.undo()} size="sm" type="button" variant="quiet">
              Undo
            </Button>
          </p>
        )}
      </header>
      {notice === null ? null : (
        <p className="fy-ask-page__error" data-deck-notice="" role="alert">
          {notice.message}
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
                  // The ids it already knew stay, so an Undo or a refusal still finds its card.
                  setOpened(known => [...known, ...openDeck(later)]);
                  setNotice(null);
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
        <SwipeCard capture={capture} key={current} onCommit={press} reduced={reduced} says={says}>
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
          {kind === 'none' ? swipeHintNone(facts) : `Swipe to answer. Swipe down: ${NEXT_STAMP.toLowerCase()}.`}
        </p>
      )}
    </section>
  );
}

/** The one short line on a card that cannot be swiped: why, when the owner can do something about it. */
const swipeHintNone = (facts: DeckFacts): string =>
  (facts.ask === undefined ? undefined : swipeBlocked(facts)) ?? 'Use the buttons. Swipe down for the next one.';
