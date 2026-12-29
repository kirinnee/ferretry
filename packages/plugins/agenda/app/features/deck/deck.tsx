/**
 * SORT QUICKLY: one open ask at a time, over the place it was opened from (the Inbox). A card IS the ask page of that item
 * (`AskPage`, same parts, same buttons, same real message box). A swipe NEVER answers: left is Skip (nothing sent, the item stays
 * open, the next card), right is Later (the page's own snooze, with Change and Undo). An answer is only ever pressed on the page.
 *
 * AN ANSWER AND A LATER DO NOT WAIT FOR THE MACHINE (Kirin, 2026-12-25: "it should be instant"): the card leaves as soon as the act is on
 * this device (`ask-answers.ts`), and one the machine refuses comes back at the END of the deck, with the reason and the owner's words.
 * Undo and Change do wait: they are about a Later that must have arrived first. While an act is being kept, or an Undo or a Change is on
 * its way, the deck holds ONE lock ({item, act}) and every button, key and swipe is off (X excepted). Where this device can keep nothing
 * an answer holds the lock until the machine has said. A new card is inert for half a second, whole, so the thumb that pressed the last one cannot act on it.
 *
 * The list is taken ONCE when the deck opens. An item answered, put off or closed elsewhere drops out; one raised since waits for
 * "All sorted", which offers it.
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
import { askReference } from '@ferretry/core-asks/contract/v2';
import { X } from 'lucide-react';
import type { AskRow } from '../../../contract/index.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import type { AnswerOutcome, PostedAnswer } from '../../lib/ask-answers.ts';
import { Button, QuoteSource, useOwnOverlayHead } from '../../shell.ts';
import { type Onward, onwardTo } from '../../hooks/use-next-item.ts';
import { AskPage } from '../agenda/ask-page.tsx';
import { type DeckHead, DeckHeadContext } from './deck-head.ts';
import { useSortPreferences } from '../../lib/sort-preferences.ts';
import { deckActions } from './deck-actions.ts';
import { arrivals, isTyped, keepOpen, openDeck } from './deck-order.ts';
import type { AskDeckSeam, DeckFact, LaterAct } from './deck-seam.ts';
import { plainTitle } from '../../lib/ask-view.ts';
import { NOT_SURE, refusedLine, sentLine } from '../../lib/answer-words.ts';
import { CHANGED, type DeckSide, ONLY_SKIP } from './deck-words.ts';
import { backAt, LATER_CHOICES, ownTime } from '../../lib/later-times.ts';
import { SwipeCard } from './swipe-card.tsx';
import { type Direction, directionOfKey, overlayOpen, ownsKeys } from './swipe-gesture.ts';
import './deck.css';

/** The arrow keys are for a screen with room; a phone has fingers. */
const WIDE = '(min-width: 768px)';
/** A finger can swipe a card; a mouse cannot. */
const COARSE = '(pointer: coarse)';
const subscribeCoarse = (onChange: () => void): (() => void) => {
  const query = window.matchMedia(COARSE);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};
const isCoarse = (): boolean => window.matchMedia(COARSE).matches;
const subscribeWide = (onChange: () => void): (() => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};
const isWide = (): boolean => window.matchMedia(WIDE).matches;

/** Motion is off when the system asks for it or Settings › Appearance › Motion says reduced. */
const motionIsReduced = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.documentElement.dataset.motion === 'reduced';

/** How long a new card is inert. */
const FRESH_MS = 500;

export interface DeckProps {
  readonly runtime: AgendaRuntime;
  /** The open rows of the SAME place and filter the deck was opened from, right now: the deck drops the ones that left and offers the ones that came. */
  readonly rows: readonly AskRow[];
  /** The rows the deck sorts, as the place listed them when the owner pressed the button. */
  readonly start: readonly AskRow[];
  readonly place: 'Inbox';
  /** Back to the list. */
  readonly onClose: (notice?: string) => void;
  /** Runs `fn` after `ms` and returns how to cancel it: a test passes its own, so no real wait is armed. */
  readonly after?: (ms: number, fn: () => void) => () => void;
}

const realAfter = (ms: number, fn: () => void): (() => void) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/** What the bar says until the next act. */
type Bar =
  | { readonly kind: 'sent'; readonly text: string }
  | {
      readonly kind: 'later';
      readonly id: string;
      /** The title of the card that went, so the line names it while the NEXT card is already on screen. */
      readonly title: string;
      readonly at: Date;
      readonly later: LaterAct;
      /** How the Later ended on the machine: an Undo and a Change go after it, never before. */
      readonly gone: Promise<AnswerOutcome>;
      /** The Change row is open. */
      readonly changing: boolean;
    };

/** The one act on its way: which item, which act. */
interface Lock {
  readonly item: string;
  readonly act: 'answer' | 'later' | 'undo' | 'change';
}

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that.';

export function Deck({ runtime, rows, start, place, onClose, after = realAfter }: DeckProps) {
  // The item's head is the only one: the sheet the list stands in draws none over it.
  useOwnOverlayHead();
  const sort = useSortPreferences();
  const actions = deckActions(sort);
  /** How Skip and Later are shown on this device: swiped (and the Later button), in the card's "…", or as two buttons. */
  const swipes = sort.show === 'swipe';
  const coarse = useSyncExternalStore(subscribeCoarse, isCoarse, () => true);
  /** Skip is a button in mode Buttons, and with a mouse in mode Swipe (a card cannot be swiped there); the arrow keys stand in its title. */
  const wide = useSyncExternalStore(subscribeWide, isWide, () => true);
  const skipButton = sort.show === 'buttons' || (swipes && !coarse);
  const laterPick = useRef<NonNullable<AskDeckSeam['laterAt']>>(() => undefined);
  const skipNow = useRef<() => void>(() => undefined);
  const onwardNow = useRef<() => Onward>(() => onwardTo(undefined, () => undefined));
  const [opened, setOpened] = useState(() => openDeck(start));
  /** Items passed: skipped, put off, or answered (the deck does not come back to them unless Undo says so). */
  const [passed, setPassed] = useState<ReadonlySet<string>>(new Set());
  /** Items skipped on the way: they stay open, and the end says so. */
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [bar, setBar] = useState<Bar | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fact, setFact] = useState<DeckFact | null>(null);
  const [reduced] = useState(motionIsReduced);
  /** THE lock: set at once (a second press in the same frame sees it), drawn from state. */
  const lockNow = useRef<Lock | null>(null);
  const [lock, setLock] = useState<Lock | null>(null);
  /** An item whose answer nobody knows arrived: its card stays until the owner looks and moves on. */
  const [unsure, setUnsure] = useState<string | null>(null);
  /** An item answered in typed words: its card stays for a further line, until the owner goes on. */
  const [stays, setStays] = useState<string | null>(null);
  const take = useCallback((item: string, act: Lock['act']): boolean => {
    if (lockNow.current !== null) return false;
    lockNow.current = { item, act };
    setLock(lockNow.current);
    return true;
  }, []);
  const free = useCallback((): void => {
    lockNow.current = null;
    setLock(null);
  }, []);

  // The card of the item on its way stays on screen while it runs; nothing stays pinned after it settles.
  const live = keepOpen(
    opened,
    rows,
    new Set([lock?.item, unsure, stays].filter((id): id is string => id !== undefined && id !== null)),
  );
  const current = live.find(id => !passed.has(id));
  const currentNow = useRef<string | undefined>(undefined);
  currentNow.current = current;
  /** A card is new for half a second: worked out while drawing, never in an effect, so its first paint is already still. */
  // A mount token, not the item id: the same item coming back (Undo, A to B to A) is a new card again.
  const seen = useRef<{ id: string | undefined; token: number }>({ id: undefined, token: 0 });
  if (seen.current.id !== current) seen.current = { id: current, token: seen.current.token + 1 };
  const token = seen.current.token;
  const [readyToken, setReadyToken] = useState(0);
  const fresh = current !== undefined && readyToken !== token;
  const freshNow = useRef(fresh);
  freshNow.current = fresh;
  useEffect(() => {
    if (current === undefined) return;
    return after(FRESH_MS, () => setReadyToken(token));
  }, [current, token, after]);
  // Once it can take a touch the card takes focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it moves when the card becomes ready
  useEffect(() => {
    if (current !== undefined && readyToken === token) focusNext.current?.focus({ preventScroll: true });
  }, [readyToken]);
  // At the end there is no card: the deck itself takes focus, so Escape still reaches it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it moves when the card runs out
  useEffect(() => {
    if (current === undefined) surface.current?.focus({ preventScroll: true });
  }, [current]);
  const position = current === undefined ? opened.length : opened.indexOf(current) + 1;
  const later = arrivals(opened, rows);
  const typed = rows.filter(isTyped).length;
  const stay = rows.filter(row => skipped.has(row.id)).length;
  const endTitle = stay === 0 ? 'All sorted.' : 'That was the last one.';
  const focusNext = useRef<HTMLDivElement | null>(null);
  const surface = useRef<HTMLElement | null>(null);

  const pass = useCallback((id: string, add: boolean) => {
    setPassed(before => {
      const next = new Set(before);
      if (add) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // A card that left on the press and was then refused: it comes back at the end, never under the thumb that is on another card.
  const daemon = runtime.connection.daemonId;
  const { outbox } = runtime.answers;
  const refusals = useSyncExternalStore(outbox.subscribe, outbox.refusals, outbox.refusals);
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const refusal of refusals) {
      const id = opened.find(each => each === refusal.itemId);
      if (refusal.daemonId !== daemon || id === undefined || !passed.has(id) || told.current.has(refusal.id)) continue;
      told.current.add(refusal.id);
      // A further line was not taken, and the item itself stays answered: its card does not come again.
      if (refusal.more === true) {
        setNotice(refusedLine(plainTitle(refusal.title ?? ''), refusal.message));
        continue;
      }
      setOpened(known => [...known.filter(each => each !== id), id]);
      pass(id, false);
      setBar(held => (held?.kind === 'later' && held.id === id ? null : held));
      setNotice(`${refusedLine(plainTitle(refusal.title ?? ''), refusal.message)} It comes again at the end.`);
    }
  }, [refusals, opened, passed, pass, daemon]);

  const seam = useMemo<AskDeckSeam>(
    () => ({
      facts: setFact,
      laterAt: (seen, at) => laterPick.current(seen, at),
      onSending: id => !freshNow.current && take(id, 'answer'),
      onSent: (id, sent) => {
        if (lockNow.current?.item !== id || lockNow.current.act !== 'answer') return;
        pass(id, true);
        setUnsure(null);
        setNotice(null);
        setBar(sent?.sent === 'closed' ? null : { kind: 'sent', text: sentLine(sent) });
        free();
      },
      onStays: id => {
        if (lockNow.current?.item !== id || lockNow.current.act !== 'answer') return;
        setStays(id);
        setUnsure(null);
        setNotice(null);
        setBar(null);
        free();
      },
      onward: () => onwardNow.current(),
      onUndone: id => {
        setOpened(known => [...known.filter(each => each !== id), ...known.filter(each => each === id)]);
        pass(id, false);
        setNotice('It is back. It comes again at the end.');
      },
      onRefused: id => {
        if (lockNow.current?.item === id && lockNow.current.act === 'answer') free();
      },
      onUnknown: id => {
        if (lockNow.current?.item !== id || lockNow.current.act !== 'answer') return;
        setUnsure(id);
        setNotice(NOT_SURE);
        free();
      },
    }),
    [pass, take, free],
  );

  /** The one fact of the card on screen: an id never pairs with another item's version or Later. */
  const shown = fact !== null && fact.id === current ? fact : null;
  const canLater = shown !== null && shown.later !== null;
  /** What a side does on THIS card: a Later this card cannot take is not named; arrow keys only work with a wide window and the swipe mode. */
  const sideOf = (act: DeckSide): DeckSide =>
    done && act !== 'nothing' ? 'next' : act === 'later' && !canLater ? 'nothing' : act;
  const arrowOf = (act: 'skip' | 'later'): string =>
    !swipes || !wide
      ? ''
      : actions.left === act && sideOf(act) === act
        ? ' (Left arrow)'
        : actions.right === act && sideOf(act) === act
          ? ' (Right arrow)'
          : '';
  const shownNow = useRef(shown);
  shownNow.current = shown;

  /** This card's words went and nothing is left to answer on it (they were not refused): every way off it is "Next". */
  const done = current !== undefined && stays === current && !rows.some(row => row.id === current);
  const skip = (): void => {
    if (current === undefined || lockNow.current !== null || freshNow.current) return;
    pass(current, true);
    setStays(null);
    setSkipped(before => new Set(before).add(current));
    setUnsure(null);
    setNotice(null);
    setBar(null);
  };

  /** Runs one act on `item` under the lock. A Later that is on this device is a yes at once; every other act is one when the machine says so. */
  const run = async (
    item: string,
    act: Lock['act'],
    send: () => Promise<PostedAnswer>,
    yes: (gone: Promise<AnswerOutcome>) => void,
    no: (failure: string | undefined) => void,
  ): Promise<void> => {
    if (!take(item, act)) return;
    setNotice(null);
    try {
      const posted = await send();
      if ((act === 'later' && posted.kept) || (await posted.outcome) === 'sent') yes(posted.outcome);
      else no(undefined);
    } catch (failure) {
      no(wordsOf(failure));
    } finally {
      free();
    }
  };

  const doLater = (held: { readonly id: string; readonly version: string } | undefined, picked?: Date): void => {
    const now = shownNow.current;
    if (current === undefined || lockNow.current !== null || freshNow.current) return;
    if (now === null) return;
    // Only for what the finger saw: the same item at the same version. Asked FIRST: a rewritten item has no Later while its notes are read again,
    // and "Only Skip here" would then be the wrong reason.
    if (held !== undefined && (held.id !== now.id || held.version !== now.version)) {
      setNotice(CHANGED);
      return;
    }
    if (now.later === null) {
      setNotice(ONLY_SKIP);
      return;
    }
    // No version is no act.
    if (held !== undefined && now.version === '') {
      setNotice(CHANGED);
      return;
    }
    // The act of THIS press: what the bar keeps for Undo and Change, whatever the page draws afterwards.
    const act = now.capture();
    if (act === null || act === 'changed') {
      setNotice(act === null ? ONLY_SKIP : CHANGED);
      return;
    }
    const at = picked ?? actions.laterAt(new Date());
    void run(
      now.id,
      'later',
      () => act(at.toISOString()),
      gone => {
        pass(now.id, true);
        setBar({
          kind: 'later',
          id: now.id,
          title: plainTitle(rows.find(each => each.id === now.id)?.title ?? '').trim(),
          at,
          later: act,
          gone,
          changing: false,
        });
      },
      failure => {
        // Nobody knows: the card stays until the owner looks and moves on.
        if (failure === undefined) setUnsure(now.id);
        setNotice(failure ?? NOT_SURE);
      },
    );
  };

  laterPick.current = (seen, at) => doLater(seen, at);
  const following = live.find(id => id !== current && !passed.has(id));
  onwardNow.current = () =>
    onwardTo(
      rows.find(row => row.id === following),
      () => skipNow.current(),
    );
  skipNow.current = skip;

  const undo = (shown: Extract<Bar, { kind: 'later' }>): void =>
    freshNow.current
      ? undefined
      : void run(
          shown.id,
          'undo',
          () => shown.gone.catch(() => undefined).then(() => shown.later(null)),
          () => {
            pass(shown.id, false);
            setBar(null);
          },
          failure => setNotice(failure === undefined ? NOT_SURE : `Could not undo: ${failure}`),
        );

  /** Change is exactly one new snooze (the item is already put off): the old time stands until the machine takes the new one. */
  const change = (shown: Extract<Bar, { kind: 'later' }>, at: Date): void =>
    freshNow.current
      ? undefined
      : void run(
          shown.id,
          'change',
          () => shown.gone.catch(() => undefined).then(() => shown.later(at.toISOString())),
          () => setBar({ ...shown, at, changing: false }),
          failure => setNotice(failure ?? NOT_SURE),
        );

  /** What a swipe or an arrow key does is read from one small object (`deck-actions.ts`), so a setting can replace it later. */
  const act = (direction: Direction, held?: { readonly id: string; readonly version: string }): void => {
    const what = actions[direction];
    if (what === 'skip' || (done && what === 'later')) skip();
    else if (what === 'later') doLater(held);
  };

  // On a wide screen the arrow keys do the same, read on the deck's own surface: not a repeat, not in a field, not under a menu.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key === 'Escape' && current === undefined && !ownsKeys(event.target) && !overlayOpen()) {
      event.preventDefault();
      onClose();
      return;
    }
    if (!swipes || !window.matchMedia(WIDE).matches || ownsKeys(event.target) || overlayOpen()) return;
    const direction = directionOfKey(event.key);
    if (direction === undefined || current === undefined) return;
    event.preventDefault();
    const now = shownNow.current;
    act(direction, now === null ? undefined : { id: now.id, version: now.version });
  };

  const busy = lock !== null;
  /** What this deck adds to the item's own head: where in the row it is, and Skip where it is a button. */
  const head: DeckHead = {
    at: position,
    of: opened.length,
    still: busy || fresh,
    laterTitle: `Later${arrowOf('later')}`,
    tools: skipButton ? (
      <Button data-deck-skip-button="" onClick={skip} title={`Skip${arrowOf('skip')}`} type="button" variant="quiet">
        Skip
      </Button>
    ) : null,
  };
  return (
    <section
      aria-label={`Answer quickly: ${place}`}
      className="fy-deck"
      data-deck=""
      data-place={place}
      onKeyDown={onKeyDown}
      ref={surface}
      tabIndex={-1}
    >
      {current === undefined ? (
        <header className="fy-deck__bar">
          <Button
            aria-label={`Back to ${place}`}
            data-deck-close=""
            onClick={() => onClose()}
            size="sm"
            type="button"
            variant="quiet"
          >
            <X aria-hidden="true" size={20} />
          </Button>
        </header>
      ) : null}
      {bar === null ? null : bar.kind === 'sent' ? (
        <p className="fy-deck__bar-note" data-deck-sent="" role="status">
          {bar.text}
        </p>
      ) : (
        <div data-deck-later="" role="status">
          <p className="fy-deck__bar-note">
            <span className="fy-deck__bar-text">
              {bar.title === '' ? null : <span className="fy-deck__bar-title">{bar.title}</span>}
              <span className="fy-deck__bar-when">
                {bar.title === '' ? 'Back at' : ': back at'} {backAt(bar.at, new Date())}
              </span>
            </span>
            <Button
              data-deck-change=""
              disabled={busy || fresh}
              onClick={() => setBar({ ...bar, changing: !bar.changing })}
              type="button"
              variant="outline"
            >
              Change
            </Button>
            <Button
              data-deck-undo-button=""
              disabled={busy || fresh}
              onClick={() => undo(bar)}
              type="button"
              variant="outline"
            >
              Undo
            </Button>
          </p>
          {bar.changing ? <ChangeRow busy={busy} onPick={at => change(bar, at)} /> : null}
        </div>
      )}
      {notice === null ? null : (
        <p className="fy-ask-page__error" data-deck-notice="" role="alert">
          {notice}
        </p>
      )}
      {current === undefined ? (
        <div className="fy-deck__done" data-deck-done="">
          <h2 className="fy-deck__done-title">{endTitle}</h2>
          {stay === 0 ? null : (
            <p data-deck-stay="">
              {stay} stay{stay === 1 ? 's' : ''} open.
            </p>
          )}
          {/* One heading and one line: what stays, or that nothing is open; a further line only when new items came meanwhile. */}
          {stay === 0 && later.length === 0 && typed === 0 ? <p>Nothing is open.</p> : null}
          {later.length === 0 ? null : (
            <p>{`${later.length} new ${later.length === 1 ? 'item' : 'items'} came in while you sorted.`}</p>
          )}
          {typed === 0 ? null : (
            <p data-deck-typed="">
              {typed === 1 ? '1 item wants a typed value.' : `${typed} items want a typed value.`}{' '}
              {typed === 1 ? 'It is' : 'They are'} in the list.
            </p>
          )}
          <div className="fy-deck__done-tools">
            {later.length === 0 ? null : (
              <Button
                onClick={() => {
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
          capture={() =>
            shownNow.current === null || shownNow.current.version === ''
              ? null
              : { id: shownNow.current.id, version: shownNow.current.version }
          }
          disabled={busy || fresh || !swipes}
          key={current}
          onCommit={act}
          reduced={reduced}
          says={direction => sideOf(actions[direction])}
        >
          <DeckHeadContext.Provider value={head}>
            <div className="fy-deck__still" data-deck-focus="" ref={focusNext} tabIndex={-1}>
              <QuoteSource daemon={runtime.connection.daemonId} token={askReference(current)}>
                <AskPage
                  ask={current}
                  closeLabel={`Back to ${place}`}
                  deck={seam}
                  onBack={() => onClose()}
                  onSkip={skip}
                  runtime={runtime}
                />
              </QuoteSource>
            </div>
          </DeckHeadContext.Provider>
        </SwipeCard>
      )}
    </section>
  );
}

/** The times Change offers: an hour, four hours, tomorrow 9 AM, and the device's own date and time. */
function ChangeRow({ onPick, busy }: { readonly onPick: (at: Date) => void; readonly busy: boolean }) {
  const [own, setOwn] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="fy-deck__change" data-deck-change-row="">
      {LATER_CHOICES.map(choice => (
        <Button
          disabled={busy}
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
        disabled={busy}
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
