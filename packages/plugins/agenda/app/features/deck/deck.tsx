/**
 * SORT QUICKLY: one open ask at a time, over the place it was opened from (Inbox or Requests). A card IS the ask page of that item
 * (`AskPage`, same parts, same buttons, same real message box). A swipe NEVER answers: left is Skip (nothing sent, the item stays
 * open, the next card), right is Later (the page's own snooze, sent at once, with Change and Undo). An answer is only ever
 * pressed on the page, goes out through the page's own path and, once the machine has it, the card leaves by itself.
 *
 * The list is taken ONCE when the deck opens. An item answered, put off or closed elsewhere drops out; one raised since waits for
 * "All sorted", which offers it. X goes back to the list: nothing waits in the deck, so there is nothing to send on the way out.
 */

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { Button } from '../../shell.ts';
import { AskPage } from '../agenda/ask-page.tsx';
import { DECK_ACTIONS, STAMP } from './deck-actions.ts';
import { arrivals, keepOpen, openDeck } from './deck-order.ts';
import type { AskDeckSeam, LaterAct } from './deck-seam.ts';
import { CHANGED, NOT_SURE, ONLY_SKIP, WITH_YOUR_FERRET } from './deck-words.ts';
import { backAt, LATER_CHOICES, ownTime } from './later-times.ts';
import { SwipeCard } from './swipe-card.tsx';
import { directionOfKey, type Direction, ownsKeys } from './swipe-gesture.ts';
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
  /** Back to the list. */
  readonly onClose: (notice?: string) => void;
  /** The clock a new card's half-second is read from (a test passes its own). */
  readonly now?: () => number;
}

/** What the bar says until the next act. */
type Bar =
  | { readonly kind: 'sent'; readonly text: string }
  | {
      readonly kind: 'later';
      readonly id: string;
      readonly at: Date;
      readonly act: LaterAct;
      /** The Change row is open. */
      readonly changing: boolean;
      /** An act on it is on its way: Undo and Change wait. */
      readonly busy: boolean;
    };

/** What is said about a card that did not go: a refusal or a doubt (the card stays), or a plain word. */
interface Notice {
  readonly message: string;
}

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that.';

export function Deck({ runtime, rows, start, place, onClose, now = Date.now }: DeckProps) {
  const [opened, setOpened] = useState(() => openDeck(start));
  /** Items passed: skipped, put off, or answered (the deck does not come back to them unless Undo or a refusal says so). */
  const [passed, setPassed] = useState<ReadonlySet<string>>(new Set());
  /** Items this device itself is acting on: kept on screen until the machine has it, and kept in the list when a Later hides them. */
  const [keep, setKeep] = useState<ReadonlySet<string>>(new Set());
  const [bar, setBar] = useState<Bar | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reported, setReported] = useState<{ readonly id: string; readonly version: string } | null>(null);
  const laterNow = useRef<LaterAct | null>(null);
  /** The item whose pressed answer is on its way: nothing else (Skip, Later, a key) may act on it until the machine has answered. */
  const answering = useRef<string | null>(null);
  const currentNow = useRef<string | undefined>(undefined);
  const [reduced] = useState(motionIsReduced);
  const live = keepOpen(opened, rows, keep);
  const current = live.find(id => !passed.has(id));
  currentNow.current = current;
  const position = current === undefined ? opened.length : opened.indexOf(current) + 1;
  const later = arrivals(opened, rows);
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

  const seam = useMemo<AskDeckSeam>(
    () => ({
      facts: (id, version) => setReported({ id, version }),
      later: laterNow,
      onSending: id => {
        answering.current = id;
        mark(id, true, setKeep);
      },
      onSent: (id, label) => {
        if (answering.current === id) answering.current = null;
        mark(id, true, setPassed);
        mark(id, false, setKeep);
        // A late word about a card that is no longer the one on screen does not overwrite what the screen says now.
        if (currentNow.current !== id) return;
        setNotice(null);
        setBar({ kind: 'sent', text: label === undefined ? WITH_YOUR_FERRET : `${WITH_YOUR_FERRET}: ${label}` });
      },
      // Refused: the card stays pinned (the list may not show it for a moment) with the page's own words.
      onRefused: id => {
        if (answering.current === id) answering.current = null;
      },
      // Unknown: the card stays pinned and says so; it is never marked passed.
      onUnknown: id => {
        if (answering.current === id) answering.current = null;
        if (currentNow.current === id) setNotice({ message: NOT_SURE });
      },
    }),
    [mark],
  );

  /** What the card on screen shows: only the card on screen counts, the one before it may report a moment later. */
  const version = reported !== null && reported.id === current ? reported.version : undefined;
  const versionNow = useRef(version);
  versionNow.current = version;
  const canLater = laterNow.current !== null;

  const skip = (): void => {
    if (current === undefined || answering.current === current) return;
    mark(current, true, setPassed);
    setNotice(null);
    setBar(null);
  };

  /** Puts `id` off until `until` through its own page's Later; the card leaves at once and comes back on Undo, a refusal or a doubt. */
  /** One act on a Later at a time: Undo and Change wait for the first Later to settle, and a second press while one runs is nothing. */
  const busy = useRef(false);
  const settle = (patch: { at?: Date }): void =>
    setBar(before => (before !== null && before.kind === 'later' ? { ...before, ...patch, busy: false } : before));
  const putOff = async (id: string, act: LaterAct, until: Date): Promise<void> => {
    mark(id, true, setPassed);
    mark(id, true, setKeep);
    setNotice(null);
    busy.current = true;
    setBar({ kind: 'later', id, at: until, act, changing: false, busy: true });
    try {
      const outcome = await act(until.toISOString());
      settle({});
      // Nobody knows it arrived: the bar stays, so Undo can still take it back.
      if (outcome === 'maybe') setNotice({ message: NOT_SURE });
    } catch (failure) {
      // Refused: nothing was put off, the item is back with the machine's words.
      mark(id, false, setPassed);
      setBar(null);
      setNotice({ message: wordsOf(failure) });
    } finally {
      busy.current = false;
    }
  };

  const doLater = (held?: string): void => {
    if (current === undefined || answering.current === current) return;
    const act = laterNow.current;
    if (act === null) {
      setNotice({ message: ONLY_SKIP });
      return;
    }
    // A card rewritten while the finger was down is not put off for what it shows now.
    if (held !== undefined && held !== versionNow.current) {
      setNotice({ message: CHANGED });
      return;
    }
    void putOff(current, act, DECK_ACTIONS.laterAt(new Date()));
  };

  const undo = async (shown: Extract<Bar, { kind: 'later' }>): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setBar({ ...shown, busy: true, changing: false });
    try {
      const outcome = await shown.act(null);
      if (outcome === 'maybe') {
        settle({});
        setNotice({ message: NOT_SURE });
      } else {
        mark(shown.id, false, setPassed);
        setBar(null);
      }
    } catch (failure) {
      settle({});
      setNotice({ message: wordsOf(failure) });
    } finally {
      busy.current = false;
    }
  };

  /** Change is exactly one new snooze (the item is already put off): the old time stands until the machine takes the new one. */
  const change = async (shown: Extract<Bar, { kind: 'later' }>, at: Date): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setBar({ ...shown, busy: true, changing: false });
    try {
      const outcome = await shown.act(at.toISOString());
      settle(outcome === 'maybe' ? {} : { at });
      if (outcome === 'maybe') setNotice({ message: NOT_SURE });
    } catch (failure) {
      settle({});
      setNotice({ message: wordsOf(failure) });
    } finally {
      busy.current = false;
    }
  };

  /** What a swipe or an arrow key does is read from one small object (`deck-actions.ts`), so a setting can replace it later. */
  const act = (direction: Direction, held?: string): void => {
    if (DECK_ACTIONS[direction] === 'skip') skip();
    else doLater(held);
  };
  const commit = (direction: Direction, held: string | undefined): void => act(direction, held);

  // On a wide screen the arrow keys do the same, read on the deck's own surface: not a repeat, not in a field, not under a menu.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key === 'Escape' && current === undefined && !ownsKeys(event.target) && !overlayOpen()) {
      event.preventDefault();
      onClose();
      return;
    }
    if (!window.matchMedia(WIDE).matches || ownsKeys(event.target) || overlayOpen()) return;
    const direction = directionOfKey(event.key);
    if (direction === undefined || current === undefined) return;
    event.preventDefault();
    act(direction);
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
      </header>
      {bar === null ? null : bar.kind === 'sent' ? (
        <p className="fy-deck__bar-note" data-deck-sent="" role="status">
          {bar.text}
        </p>
      ) : (
        <div data-deck-later="" role="status">
          <p className="fy-deck__bar-note">
            <span>Back at {backAt(bar.at, new Date())}</span>
            <Button
              data-deck-change=""
              disabled={bar.busy}
              onClick={() => setBar({ ...bar, changing: !bar.changing })}
              size="sm"
              type="button"
              variant="quiet"
            >
              Change
            </Button>
            <Button
              data-deck-undo-button=""
              disabled={bar.busy}
              onClick={() => void undo(bar)}
              size="sm"
              type="button"
              variant="quiet"
            >
              Undo
            </Button>
          </p>
          {bar.changing ? <ChangeRow onPick={at => void change(bar, at)} /> : null}
        </div>
      )}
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
            <Button onClick={() => onClose()} type="button" variant="secondary">
              Back to {place}
            </Button>
          </div>
        </div>
      ) : (
        <SwipeCard
          canRight={canLater}
          capture={() => versionNow.current}
          key={current}
          onCommit={commit}
          onRefuse={() => setNotice({ message: ONLY_SKIP })}
          reduced={reduced}
          says={{ left: STAMP[DECK_ACTIONS.left], right: STAMP[DECK_ACTIONS.right] }}
        >
          <Fresh now={now}>
            <div data-deck-focus="" ref={focusNext} tabIndex={-1}>
              <AskPage
                ask={current}
                closeLabel={`Back to ${place}`}
                deck={seam}
                onBack={() => onClose()}
                onSkip={skip}
                runtime={runtime}
              />
            </div>
          </Fresh>
        </SwipeCard>
      )}
    </section>
  );
}

/**
 * A NEW card ignores presses on its answers for half a second: the thumb that just pressed the last card's answer is still on the
 * same place on the screen, and must not answer the next one.
 */
const FRESH_MS = 500;
function Fresh({ children, now }: { readonly children: ReactNode; readonly now: () => number }) {
  const born = useRef(now());
  return (
    <div
      data-deck-fresh=""
      onClickCapture={event => {
        if (
          now() - born.current < FRESH_MS &&
          event.target instanceof Element &&
          event.target.closest('[data-answer]')
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      style={{ display: 'contents' }}
    >
      {children}
    </div>
  );
}

/** The times Change offers: an hour, four hours, tomorrow 9 AM, and the device's own date and time. */
function ChangeRow({ onPick }: { readonly onPick: (at: Date) => void }) {
  const [own, setOwn] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="fy-deck__change" data-deck-change-row="">
      {LATER_CHOICES.map(choice => (
        <Button
          key={choice.key}
          onClick={() => onPick(choice.at(new Date()))}
          size="sm"
          type="button"
          variant="secondary"
        >
          {choice.label}
        </Button>
      ))}
      <input
        aria-label="Own date and time"
        data-deck-own-time=""
        onChange={event => setOwn(event.target.value)}
        type="datetime-local"
        value={own}
      />
      <Button
        onClick={() => {
          const at = ownTime(own, new Date());
          if (at === undefined) setProblem('Pick a time that is ahead.');
          else onPick(at);
        }}
        size="sm"
        type="button"
        variant="secondary"
      >
        Set
      </Button>
      {problem === null ? null : <span role="alert">{problem}</span>}
    </div>
  );
}
