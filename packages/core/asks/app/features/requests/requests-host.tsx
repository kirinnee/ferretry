/**
 * THE REQUESTS MODAL: the cards waiting on THIS machine show as a modal, one at a time, as ONE QUEUE: the oldest first, a new one always at the end, whatever
 * it is about. What is open is never replaced or moved by a new one. A card that runs out in minutes (a code) keeps its place too: the window says how long
 * it has left and opens it on a press. The window comes WHEN THE OWNER ASKS FOR IT (a tap, `openRequest`, Next, the bar's Open) or after a pause in typing:
 * with cards waiting and no window up, ONE quiet line in the frame's status strip says so (the request's title, or "3 requests wait for you") with Open and
 * Put away, and the Needs-you count stays. The shell mounts it once per paired
 * machine at the frame root (`shell.background`, so it is there on every page, phone included), and it draws nothing
 * while no card is waiting. Asks owns it; a plugin gives it cards through the shell's request seam
 * (`useRegisterRequestKind`), and each card draws itself. Vault's code card is the first kind.
 *
 * - ONE MODAL AT A TIME, APP-WIDE. Every open dialog makes the rest of the page inert, so two machines' dialogs open
 *   together would lock each other out. A host with a card waits for its seat (`modalSeat`) and draws when it holds it;
 *   it keeps reading in the meantime. The Dialog stays MOUNTED while it waits and after it closes (`open` goes false
 *   rather than the host returning nothing), so the focus goes back to where it was and never to the page body.
 * - THE LIST is every registered kind's own, read on mount, whenever THAT kind says it changed, and every few seconds
 *   while a card is on screen (the daemon re-observes a card's target on its own; Send comes back by itself). Each kind
 *   has its own model (last good list, one read at most in flight, a dirty mark): a change during a read re-reads the
 *   kind once when it finishes, so a finished read is never discarded for a newer one; a kind that is slow shows nothing
 *   of its own yet and holds nobody else back; one that cannot be read keeps showing what it last listed, and is asked again by
 *   itself (`TRY_AGAIN_MS`): what waits there is told to nobody until it is read. The queue is
 *   published whenever any kind's list or the set of kinds changes, so a kind that leaves takes its cards and the seat
 *   with it at once (down to no kinds at all).
 * - A TAP names a card: `?ask=A3` on a notification's routed address opens exactly that card (`notificationOpened`),
 *   and so does the shell's `openRequest` (any plugin's app half may call it); an app opened COLD by the tap has the
 *   address instead, and the first host to mount reads it from there. The tap stays PENDING until a kind lists the card
 *   or a deadline passes, and nothing else is opened in the meantime. A tap the app was opened with (cold, or made before
 *   the modal mounted) cannot know the kinds are all registered (Vault registers a moment after Asks), so only
 *   `TAP_WAIT.boot` (10 s) gives it up; a tap made while the app runs is also given up once every registered kind has
 *   listed since it without the card, or after `TAP_WAIT.ms`.
 * - NO WINDOW BY ITSELF. A window opens only for what the owner pressed and stays while it is open. Every other waiting card is the
 *   quiet bar: it covers nothing (a line in the status strip, as the passkey bar is), stands once however many wait, can be put
 *   away (the count in Needs you stays), and a new request brings it back. A second window opening, empty, at the very place
 *   of the first sent a password typed again to the OTHER ferret's terminal.
 * - CLOSED IS CLOSED. The cards whose window was closed, and those whose bar was put away, are kept as ids in this tab
 *   (`requests-closed.ts`): a reload or a page change opens nothing again. An id is forgotten when its request is settled.
 * - THE OPEN CARD STAYS when the list drops it before its own answer (the daemon tells the list BEFORE it answers a Send), and no
 *   other card takes its place; a card a page begins to draw is left to the page.
 * - A STALE CARD (older than the kind says) is observed by its kind the moment it opens, and then read again.
 * - A DONE CARD stays to say what happened until Next or Close; one with `leaveAfterMs` closes by itself after that long, and
 *   only while nothing else waits (the owner is never moved to another card by a timer).
 * - A LOCKED MACHINE says so on the card and points at the Unlock on that machine's page: its reads wait for the
 *   unlock, and a card that quietly never refreshes is a failure nobody sees.
 * - NOTHING SECRET is read or kept here: a card is facts and a drawing, and the value is typed into the card's own form,
 *   which sends it and forgets it. While the modal is open `<html data-fy-input-modal="open">` says so.
 *
 * The one Dialog call is below; the full-screen variant is a one-line change there.
 */
import { ASK_REFERENCE_SIGIL_CLASS } from '../../../contract/v2/index.ts';
import {
  type BackgroundViewProps,
  type RequestCard,
  type RequestKind,
  isRequestOnScreen,
  publishRequestCards,
  publishRequestFeed,
  noteRequestPress,
  openRequest,
  RequestBody,
  useAnswersSince,
  useHoldsPage,
  useLockedDaemons,
  useRequestKinds,
  useRequestsOnScreen,
  useRequestsMustWait,
} from '@ferretry/app';
import { Dialog, isStepUpRefusal } from '@ferretry/app/ui';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { listKind, notForThisDevice, wantsUnlock, whenKindAnswers } from './kind-reads.ts';
import { chooseCard, isNamed, isStale, leftWords, orderCards, runsOutNext, TAP_WAIT } from './requests-model.ts';
import { readClosed, writeClosed } from './requests-closed.ts';
import { POPUP, pressedHere, useLiveAfter, useTypingPause } from './popup-guards.ts';
import { quietThePage, takesText } from './page-tap-guard.ts';
import { holdModalSignal, modalSeat, takeColdAsk, tappedAsks } from './requests-seat.ts';

const POLL_MS = 3_000;
/** How long a card that left the list, with no press of this person behind it, stays before it gives way (it was answered elsewhere). */
const ANSWERED_ELSEWHERE_MS = 1_500;
/** A press on a card counts as an answer on its way for this long; after it only while the card greys that button (a press may have been "Show me the end"). */
const JUST_PRESSED_MS = 3_000;

/** The bar's words for one request: its title without the ask's number ("^A237 · "), which a person does not need to read. */
const barWords = (title: string | undefined): string =>
  title === undefined ? 'A ferret waits' : title.replace(new RegExp(`^${ASK_REFERENCE_SIGIL_CLASS}A\\d+ · `, 'u'), '');

/**
 * A card a page took from the open window and lost again this soon rests (`POPUP.backAgainMs`), and then the window comes again: words that came in may have
 * pushed it out of sight for good, and a request must not be left behind there: only Later puts one off. Each time in a row it rests longer, for the window's own
 * coming and going may be what moves the page, and the two would take it from each other in every frame. The line at the top stands for it all the while.
 * Shorter than a page may say that a card is only coming.
 */
const TAKEN_BACK_MS = 2_000;
const LONGEST_REST_MS = 300_000;
/** Whether no window comes for a card now: put off with Later, or it rests. */
const isAside = (
  now: { readonly dismissed: ReadonlySet<string>; readonly resting: ReadonlyMap<string, unknown> },
  key: string,
): boolean => now.dismissed.has(key) || now.resting.has(key);

/** How long a window the person is on waits before it looks again whether it may leave. */
const HELD_LOOK_MS = 1_000;

/**
 * Whether the person is on the window right now: a mouse that MOVED over it after the answer (at a desk the mouse lies over the window right
 * after the press, and a finger leaves :hover stuck on what it touched: neither is the person being on it), a control in it reached by keyboard, or Details opened. (The window's own
 * focus trap keeps the focus inside, so "focus in the window" alone would hold it forever.)
 */
function personIsOn(modal: Element, mouseMoved: boolean): boolean {
  const test = (check: () => boolean): boolean => {
    try {
      return check();
    } catch {
      return false;
    }
  };
  return (
    // A finger leaves :hover stuck on what it touched last: the pointer counts only where there is a real one that can move away.
    (mouseMoved && test(() => modal.matches(':hover'))) ||
    test(() => modal.querySelector(':focus-visible') !== null) ||
    modal.querySelector('details[open]') !== null
  );
}

/** Whether words stand in a field of this part (they go with the card that is left; a tick is no word). */
const hasTyped = (part: ParentNode | null): boolean =>
  [
    ...(part?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input:not([type="checkbox"]):not([type="radio"]), textarea',
    ) ?? []),
  ].some(field => field.value !== '');

/**
 * The card behind this one that runs out first: how long it has left, and a press that opens it now. The card on screen keeps its place in the queue.
 *
 * - It stands in the window's last row with the count, no higher than the buttons there: when it comes or goes, no answer moves under a finger.
 * - Its button is dead for its first half second, as a new card is, and while an answer of the open card is on its way (that answer is still to be told).
 * - Words typed in the open card go with it, so the first press says that and the second one opens.
 */
function RunsOut({
  children,
  card,
  isSending,
  isTyped,
  onOpen,
}: {
  /** The count it stands beside; on a phone, under. */
  readonly children: ReactNode;
  readonly card: RequestCard;
  readonly isSending: () => boolean;
  readonly isTyped: () => boolean;
  readonly onOpen: () => void;
}) {
  // Looked at again every second, and by a press that comes too early.
  const [, setLooks] = useState(0);
  const [warned, setWarned] = useState(false);
  useEffect(() => {
    const every = setInterval(() => setLooks(count => count + 1), 1_000);
    return () => clearInterval(every);
  }, []);
  const live = useLiveAfter(`${card.key} ${String(warned)}`);
  const left = leftWords(card.runsOutAt, Date.now());
  if (left === undefined) return children;
  const press = (): void => {
    if (isSending()) setLooks(count => count + 1);
    else if (isTyped() && !warned) setWarned(true);
    else onOpen();
  };
  return (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 flex-col md:flex-row md:gap-3">
        {/* The words of a second press need the whole room. */}
        {warned ? null : children}
        <p
          className="m-0 flex min-w-0 text-meta text-warn md:flex-1"
          data-requests-runs-out={card.key}
          title={barWords(card.title)}
        >
          {warned ? (
            <span>Press again. This clears what you typed.</span>
          ) : (
            <>
              <span className="truncate">
                <span className="sr-only md:not-sr-only">Also waiting: </span>
                {barWords(card.title)}
              </span>
              <span className="shrink-0">
                {`, ${left}`}
                <span className="sr-only md:not-sr-only"> left</span>
              </span>
            </>
          )}
        </p>
      </div>
      <button
        aria-label={`Open: ${barWords(card.title)}`}
        className="kt-btn shrink-0"
        data-requests-open-now=""
        disabled={!live || isSending()}
        onClick={press}
        type="button"
      >
        Open
      </button>
    </div>
  );
}

/**
 * How long after a read that failed the kind is asked again: soon, for a computer that was only busy, then less and less often. The last
 * gap repeats, for a question must not wait unseen; news of the kind reads at once and begins again at the first.
 */
const TRY_AGAIN_MS = [3_000, 10_000, 30_000, 60_000, 300_000] as const;

/** One kind's own read model: what it last listed, whether a read of it is out, and whether it changed meanwhile. */
interface KindState {
  cards: readonly RequestCard[] | undefined;
  /** Its last read failed. */
  failed: boolean;
  /** It failed because the machine wants the unlock: read once it is unlocked, never by the clock (that could open the prompt). */
  wantsUnlock: boolean;
  /** How often in a row it was asked again by itself, and the timer of the next time. */
  tries: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  inFlight: boolean;
  dirty: boolean;
}

export function RequestsHost({ daemon }: BackgroundViewProps) {
  const kinds = useRequestKinds(daemon);
  const [cards, setCards] = useState<readonly RequestCard[]>([]);
  const [currentKey, setCurrentKey] = useState<string | undefined>();
  // The card that has settled (sent, refused, cancelled), by ITS key: a late answer of a card the owner has already left
  // must never settle the one now on screen.
  const [settledKey, setSettledKey] = useState<string | undefined>();
  // The tap (by its number) no read has confirmed yet: a locked machine never answers, and the owner is told why.
  const [tappedWait, setTappedWait] = useState<number | undefined>();
  // The card the owner asked for (a tap, openRequest, Next): it opens even while a page draws another request.
  const [askedKey, setAskedKey] = useState<string | undefined>();
  // The bar's own memory changed (put away, remembered): draw it again.
  const [, setBarVersion] = useState(0);
  const locked = useLockedDaemons().includes(daemon);
  // What the choosing reads between renders. The card on screen is kept as last read: once it is sent the daemon stops
  // listing it, and the card must still say what happened rather than vanish.
  const live = useRef({
    cards: [] as readonly RequestCard[],
    currentKey: undefined as string | undefined,
    settledKey: undefined as string | undefined,
    dismissed: new Set<string>(),
    // The cards whose quiet bar the owner put away (ids only): the bar is drawn for the rest.
    barAway: new Set<string>(),
    // Every card this load has seen listed: an id is forgotten only after it was seen and is gone (a kind that registers late
    // has not listed yet, and its put-off ids must survive until it does).
    seen: new Set<string>(),
    pinnedAsk: undefined as string | undefined,
    // A tap the app was opened with (cold, or made before the modal mounted): the registered kinds are not known to be
    // complete, so only the deadline gives it up.
    pinnedAtBoot: false,
    tapGen: 0,
    kept: undefined as RequestCard | undefined,
    // Per kind (by the kind itself): its own model. A kind no longer registered has none.
    states: new Map<RequestKind, KindState>(),
    kinds: [] as readonly RequestKind[],
    // The kinds that have finished a read begun since the tap.
    reported: new Set<RequestKind>(),
    // The asks whose own card is on the page now (Vault's card host, the item's page): the window never draws those twice.
    onScreen: new Set<string>() as ReadonlySet<string>,
    // By ask: when a page took its card from the open window, and the card's key (see TAKEN_BACK_MS).
    takenAt: new Map<string, { readonly key: string; readonly at: number }>(),
    // By key: how often in a row a page lost it again at once, and the cards that rest for it now, each with the timer that ends it.
    lostTimes: new Map<string, number>(),
    resting: new Map<string, ReturnType<typeof setTimeout>>(),
    /** The card the person opened from the line at the top: a page that takes it brings it into view, or the press would only blink. */
    fromBar: undefined as string | undefined,
    alive: true,
    // The card the window last showed: it stays while a page starts to draw a different request.
    shownKey: undefined as string | undefined,
    // The card on screen that left the list before its own answer (the daemon tells the list BEFORE it answers a Send): the window
    // keeps it, as last read, until its answer comes or the owner closes it, and no other card takes its place.
    leftKey: undefined as string | undefined,
    // The card a button of which was pressed in this window (not a Details toggle): only its answer can be on its way from HERE.
    pressedKey: undefined as string | undefined,
    pressedButton: undefined as Element | undefined,
    pressedAt: Number.NEGATIVE_INFINITY,
    // Set by Next: the card chosen next is the owner's pick.
    ownerStep: false,
    // The person's own changes that were made HERE (they pressed on this device just before): only these open at once; on their other
    // devices such a change waits in the list. Decided once for each change, when it is first listed, and then kept.
    ownHere: new Set<string>(),
    ownJudged: new Set<string>(),
    // How many cards of this batch the owner has already passed (answered or Next): "2 of 3". Back to 0 when nothing waits.
    passed: 0,
    // Reads every kind again (set below): what the other places that draw a card ask for.
    relist: (): void => undefined,
  });

  /** Remembers what the owner put off in this tab (ids only), so a reload or a page change opens nothing again. */
  const remember = useCallback((): void => {
    const now = live.current;
    writeClosed(daemon, 'window', now.dismissed);
    writeClosed(daemon, 'bar', now.barAway);
    setBarVersion(version => version + 1);
  }, [daemon]);

  const reselect = useCallback((list: readonly RequestCard[], read = true): void => {
    const now = live.current;
    // A tap is honoured once: by the card it named, or (a tap made while the app was running) by reads that find this
    // machine has no such card (every registered kind has listed since the tap and none had it); until then it is held,
    // and no other card is chosen. A tap the app was opened with waits for its card or the deadline.
    if (read && now.pinnedAsk !== undefined) {
      const named = now.pinnedAsk;
      const found = orderCards(list).some(card => isNamed(card, named));
      const asked = !now.pinnedAtBoot && now.kinds.length > 0 && now.kinds.every(kind => now.reported.has(kind));
      if (found || asked) {
        // A card that was found is chosen below by this very tap; one that was not lets the queue order take over.
        if (!found) now.pinnedAsk = undefined;
        setTappedWait(undefined);
      }
    }
    const pinned = now.pinnedAsk;
    const key = chooseCard({
      cards: list,
      currentKey: now.currentKey,
      settled: now.settledKey !== undefined && now.settledKey === now.currentKey,
      dismissed: new Set([...now.dismissed, ...now.resting.keys()]),
      pinnedAsk: pinned,
      // The person who steps through with Next sees these too.
      elsewhere: now.ownerStep
        ? new Set()
        : new Set(list.filter(card => card.own === true && !now.ownHere.has(card.key)).map(card => card.key)),
    });
    // The open window's card left the list (and not because a PAGE began to draw it): the daemon dropped it, so its answer is on
    // its way. Nothing else opens by itself from now on, and when another card would take its place and nobody chose that (no
    // tap, no Next), the window keeps this one, as last read, until its answer comes or the owner closes it. With no other card only one that
    // asks for it is kept (`staysForAnswer`), and only while its answer is truly on its way from HERE: its button works or stands greyed.
    const kept = now.kept;
    if (
      now.currentKey !== undefined &&
      now.currentKey === now.shownKey &&
      pinned === undefined &&
      !now.ownerStep &&
      now.settledKey !== now.currentKey &&
      kept?.key === now.currentKey &&
      !list.some(card => card.key === now.currentKey) &&
      (kept.ask === undefined || !now.onScreen.has(kept.ask))
    ) {
      const sending =
        now.pressedKey === now.currentKey && now.pressedButton?.matches(':disabled, [aria-busy="true"]') === true;
      if (key === undefined ? kept.staysForAnswer === true && sending : key !== now.currentKey) {
        now.leftKey = now.currentKey;
        return;
      }
    }
    if (read && pinned !== undefined && list.some(card => card.key === key && isNamed(card, pinned)))
      now.pinnedAsk = undefined;
    if (
      key !== undefined &&
      (now.ownerStep || (pinned !== undefined && list.some(c => c.key === key && isNamed(c, pinned))))
    ) {
      now.ownerStep = false;
      setAskedKey(key);
    }
    if (key !== now.currentKey) {
      now.currentKey = key;
      setCurrentKey(key);
    }
  }, []);

  /** What every registered kind last listed, kind by kind: a kind no longer registered is left out. Run on every change. */
  const publish = useCallback((): void => {
    const now = live.current;
    const open = now.kinds
      .flatMap(kind => now.states.get(kind)?.cards ?? [])
      .filter(card => card.ask === undefined || !now.onScreen.has(card.ask));
    for (const card of open) {
      const change = `${card.key} ${card.raisedAt} ${card.version ?? ''}`;
      if (card.own !== true || now.ownJudged.has(change)) continue;
      now.ownJudged.add(change);
      if (pressedHere(Date.now())) now.ownHere.add(card.key);
    }
    now.cards = open;
    setCards(open);
    // A request that is settled is forgotten: only once every registered kind has listed, so a kind that is still reading
    // never loses what the owner put off.
    if (now.kinds.length > 0 && now.kinds.every(kind => now.states.get(kind)?.cards !== undefined)) {
      const listed = new Set(now.kinds.flatMap(kind => now.states.get(kind)?.cards ?? []).map(card => card.key));
      for (const id of listed) now.seen.add(id);
      let changed = false;
      for (const set of [now.dismissed, now.barAway])
        for (const id of [...set]) {
          if (listed.has(id) || !now.seen.has(id)) continue;
          set.delete(id);
          changed = true;
        }
      if (changed) remember();
    }
    // Every other place that draws a card (a chat, an item, a list) draws from this very list: one reader, and a card on a page is in it too.
    const states = now.kinds.map(kind => now.states.get(kind));
    publishRequestFeed(daemon, {
      cards: states.flatMap(state => state?.cards ?? []),
      reading: states.filter(state => state?.cards === undefined && state?.failed !== true).length,
      failed: states.filter(state => state?.failed === true).length,
      read: () => live.current.relist(),
    });
    // The lists of Requests learn here which of them open a card.
    publishRequestCards(
      daemon,
      open.flatMap(card => (card.pending && card.ask !== undefined ? [card.ask] : [])),
    );
    reselect(open);
  }, [daemon, reselect, remember]);

  /**
   * Reads ONE kind. At most one read of a kind is out: a change (or poll) that comes while it is out marks the kind dirty,
   * and it is read once more when that read finishes, so a finished read is always shown and never discarded for a newer
   * one. A kind that cannot be read keeps what it last listed, and is asked again after a while (`TRY_AGAIN_MS`), it alone; not when only
   * the person's passkey or another right can change the answer.
   */
  const read = useCallback(
    function readKind(kind: RequestKind, fresh = true, byItself = false): void {
      const now = live.current;
      let state = now.states.get(kind);
      if (state === undefined) {
        state = {
          cards: undefined,
          failed: false,
          wantsUnlock: false,
          tries: 0,
          timer: undefined,
          inFlight: false,
          dirty: false,
        };
        now.states.set(kind, state);
      }
      clearTimeout(state.timer);
      state.timer = undefined;
      if (!byItself) state.tries = 0;
      if (state.inFlight) {
        state.dirty = true;
        return;
      }
      const own = state;
      own.inFlight = true;
      own.dirty = false;
      const tap = now.tapGen;
      void (async () => {
        let list: readonly RequestCard[] | undefined;
        let refusal: unknown;
        try {
          list = await listKind(kind, { fresh });
        } catch (reason) {
          refusal = reason;
        }
        own.inFlight = false;
        // Gone with the modal, or the kind has left meanwhile: nothing of this read is shown.
        if (!now.alive || now.states.get(kind) !== own) return;
        const failedBefore = own.failed;
        own.failed = list === undefined;
        own.wantsUnlock = list === undefined && wantsUnlock(refusal);
        if (list === undefined && !failedBefore) publish();
        const mayHelp = !own.wantsUnlock && !isStepUpRefusal(refusal) && !notForThisDevice(refusal);
        if (list === undefined && !own.dirty && mayHelp) {
          own.timer = setTimeout(
            () => readKind(kind, true, true),
            TRY_AGAIN_MS[Math.min(own.tries, TRY_AGAIN_MS.length - 1)],
          );
          own.tries += 1;
        }
        if (list !== undefined) {
          own.cards = list;
          if (tap === now.tapGen) now.reported.add(kind);
          publish();
        }
        if (own.dirty) readKind(kind, true);
      })();
    },
    [publish],
  );

  const relist = useCallback((): void => {
    for (const kind of live.current.kinds) read(kind);
  }, [read]);
  live.current.relist = relist;

  const openAsk = useCallback(
    (ask: string, atBoot: boolean): void => {
      const now = live.current;
      // The ask's own card is on the page: a tap opens no window (the shell has brought that card into view).
      if (isRequestOnScreen(daemon, ask)) return;
      now.pinnedAsk = ask;
      now.pinnedAtBoot = atBoot;
      now.tapGen += 1;
      now.reported = new Set();
      setTappedWait(now.tapGen);
      // The card may already be in hand: show it now; the reads below confirm (or find the machine has no such card).
      reselect(now.cards, false);
      relist();
    },
    [daemon, reselect, relist],
  );

  // The computer came back after a gap (the phone slept, the line was down), or the tab is shown again: an announcement missed
  // meanwhile never comes, so every kind is read once more (the lists of Needs you do the same: `use-request-cards.ts`). The first
  // value is the opening, whose reads are already out.
  const since = useAnswersSince();
  const openedSince = useRef(since);
  useEffect(() => {
    if (since !== openedSince.current) relist();
  }, [since, relist]);

  // What this tab put off before (a reload, a page change): read once, before the first read of any kind.
  useEffect(() => {
    const now = live.current;
    for (const id of readClosed(daemon, 'window')) now.dismissed.add(id);
    for (const id of readClosed(daemon, 'bar')) now.barAway.add(id);
    setBarVersion(version => version + 1);
  }, [daemon]);

  // The asks drawn on the page: the window leaves them out of its queue and its seat, and takes them back when the page goes.
  const onScreen = useRequestsOnScreen(daemon);
  useEffect(() => {
    const now = live.current;
    const shown = now.shownKey === undefined ? undefined : now.kept;
    if (shown?.ask !== undefined && shown.key === now.shownKey && onScreen.has(shown.ask)) {
      now.takenAt.set(shown.ask, { key: shown.key, at: Date.now() });
      if (now.fromBar === shown.key) openRequest({ daemon, ask: shown.ask });
      now.fromBar = undefined;
    }
    for (const [ask, { key, at }] of [...now.takenAt]) {
      if (onScreen.has(ask)) continue;
      now.takenAt.delete(ask);
      if (Date.now() - at >= TAKEN_BACK_MS) {
        now.lostTimes.delete(key);
        continue;
      }
      const times = now.lostTimes.get(key) ?? 0;
      now.lostTimes.set(key, times + 1);
      clearTimeout(now.resting.get(key));
      now.resting.set(
        key,
        setTimeout(
          () => {
            now.resting.delete(key);
            publish();
          },
          Math.min(POPUP.backAgainMs * 8 ** times, LONGEST_REST_MS),
        ),
      );
    }
    now.onScreen = onScreen;
    publish();
  }, [daemon, onScreen, publish]);

  // The registered kinds: a kind that leaves takes its cards (and, with the last one, the modal's seat) at once; one that
  // arrives is read and heard. This runs on every membership change, even down to no kinds at all.
  useEffect(() => {
    const now = live.current;
    now.kinds = kinds;
    for (const [kind, state] of [...now.states]) {
      if (kinds.includes(kind)) continue;
      clearTimeout(state.timer);
      now.states.delete(kind);
    }
    publish();
    const cancels = kinds.flatMap(kind => [
      kind.subscribe?.(() => read(kind)),
      // Another place read it well (the person confirmed there, say): that answer is taken, with no ask of its own.
      whenKindAnswers(kind, () => {
        const state = now.states.get(kind);
        if (state?.failed === true && !state.inFlight) read(kind, false);
      }),
    ]);
    // Opening: another reader (the first page's Needs you) may already have the answer. A kind that was here before one came or left has
    // been read and is heard, so it is not asked again.
    for (const kind of kinds) if (!now.states.has(kind)) read(kind, false);
    return () => {
      for (const cancel of cancels) cancel?.();
    };
  }, [kinds, publish, read]);

  useEffect(() => {
    const now = live.current;
    now.alive = true;
    const first = tappedAsks.take(daemon) ?? takeColdAsk(daemon);
    if (first !== undefined) openAsk(first, true);
    const unsubscribe = tappedAsks.subscribe(who => {
      if (who !== daemon) return;
      const ask = tappedAsks.take(daemon);
      if (ask !== undefined) openAsk(ask, false);
    });
    return () => {
      now.alive = false;
      for (const state of now.states.values()) clearTimeout(state.timer);
      now.states.clear();
      for (const timer of now.resting.values()) clearTimeout(timer);
      now.resting.clear();
      unsubscribe();
      publishRequestCards(daemon, []);
      publishRequestFeed(daemon, undefined);
    };
  }, [daemon, openAsk]);

  // Unlocked: what the machine refused for want of it is read now. (A read that still waits for the unlock goes by itself.)
  useEffect(() => {
    if (locked) return;
    for (const [kind, state] of [...live.current.states]) if (state.wantsUnlock) read(kind);
  }, [locked, read]);

  // A tap is waited for a short while, and then given up (the queue order takes over). A locked machine's reads wait for the
  // unlock, so its notice stays until the owner says "Not now".
  useEffect(() => {
    if (tappedWait === undefined || locked) return;
    const timer = setTimeout(
      () => {
        const now = live.current;
        if (now.pinnedAsk === undefined) return;
        now.pinnedAsk = undefined;
        setTappedWait(undefined);
        reselect(now.cards, false);
      },
      live.current.pinnedAtBoot ? TAP_WAIT.boot : TAP_WAIT.ms,
    );
    return () => clearTimeout(timer);
  }, [tappedWait, locked, reselect]);

  const card =
    cards.find(each => each.key === currentKey) ??
    (currentKey !== undefined && (settledKey === currentKey || live.current.leftKey === currentKey)
      ? live.current.kept
      : undefined);
  if (card !== undefined && card.key === currentKey) live.current.kept = card;
  const settled = card !== undefined && settledKey === card.key;
  // A tap on a locked machine has no card to show yet: the notice alone is drawn, so the tap is never met by nothing.
  const noticeOnly = card === undefined && locked && tappedWait !== undefined;
  // EVERY request opens by itself (owner order, Dec 28), but only after a pause in typing, and never over a page that must be finished first (a new device's
  // passkey); one the person put off (Later) never again.
  const mustWait = useRequestsMustWait();
  const paused = useTypingPause(card !== undefined && card.pending);
  const madeHere = (each: RequestCard): boolean => each.own !== true || live.current.ownHere.has(each.key);
  const mayOpen =
    card === undefined ||
    card.key === askedKey ||
    card.key === live.current.shownKey ||
    (paused && !mustWait && card.pending && !live.current.dismissed.has(card.key) && madeHere(card));
  const wants = (card !== undefined && mayOpen) || noticeOnly;

  // Join the queue while there is something to show; leave when there is not (a passive effect, so a closing card has
  // put the focus back before the next machine's modal opens).
  useEffect(() => (wants ? modalSeat.join(daemon) : undefined), [wants, daemon]);
  const seated = useSyncExternalStore(modalSeat.subscribe, () => modalSeat.holds(daemon));
  const open = wants && seated;
  useEffect(() => {
    live.current.shownKey = open ? currentKey : undefined;
  }, [open, currentKey]);
  // The window went (a press, Later, or by itself): the page under it takes no tap for half a second, so a second tap meant for Allow never
  // lands on a button of the page.
  const wasOpen = useRef(false);
  /** Where the answers of the card stand: at the foot of the window, once it is drawn. */
  const [answersAt, setAnswersAt] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (wasOpen.current && !open) quietThePage();
    wasOpen.current = open;
  }, [open]);

  // The one plain signal that a modal is up (read by the parts of the app that must not move the screen under it).
  useEffect(() => (open ? holdModalSignal() : undefined), [open]);
  // A page that would load itself anew waits: something may be typed here, or an answer be on its way.
  useHoldsPage(open);

  // While a card is on screen: read again every few seconds.
  useEffect(() => {
    if (!open || currentKey === undefined || settled) return;
    const timer = setInterval(relist, POLL_MS);
    return () => clearInterval(timer);
  }, [open, currentKey, settled, relist]);

  // A stale card was last observed a while ago: its kind looks at the target again the moment it opens, and the cards
  // are read again for what it saw.
  const shownKey = open ? currentKey : undefined;
  useEffect(() => {
    const opened = live.current.cards.find(each => each.key === shownKey);
    if (opened?.observe === undefined || live.current.settledKey === opened.key || !isStale(opened, Date.now())) return;
    void opened
      .observe()
      .catch(() => undefined)
      .then(() => relist());
  }, [shownKey, relist]);

  // A card that has just been drawn takes no press for half a second: its content is inert until then.
  const cardLive = useLiveAfter(open && card !== undefined ? `${card.key}@${card.version ?? ''}` : undefined);
  const content = useRef<HTMLDivElement | null>(null);
  const guard = useCallback(
    (node: HTMLDivElement | null) => {
      content.current = node;
      node?.toggleAttribute('inert', !cardLive);
    },
    [cardLive],
  );
  /** Presses on a button that takes none yet: it looks alive, so the card says that nothing was sent. */
  const [early, setEarly] = useState(0);
  const pressedEarly = (event: MouseEvent): void => {
    if (cardLive || answeredElsewhere) return;
    const isUnder = [...(content.current?.querySelectorAll('button') ?? [])].some(button => {
      const { left, right, top, bottom } = button.getBoundingClientRect();
      return event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom;
    });
    if (isUnder) setEarly(count => count + 1);
  };
  /** Later stands where Next stood: the second tap on Next puts nothing off. */
  const nextAt = useRef(Number.NEGATIVE_INFINITY);
  const [soonFor, setSoonFor] = useState<string | undefined>();
  const laterTooSoon = card !== undefined && soonFor === card.key;
  const pressLater = (): void => {
    const isEarly = performance.now() - nextAt.current < POPUP.liveAfterMs;
    setSoonFor(isEarly ? card?.key : undefined);
    if (!isEarly) later();
  };
  const waiting =
    card === undefined
      ? []
      : orderCards(cards).filter(each => each.key !== card.key && !isAside(live.current, each.key));
  const next = (): void => {
    // The window goes: a second tap of the same finger must not count on a card that stood under it.
    noteRequestPress();
    nextAt.current = performance.now();
    setSoonFor(undefined);
    const now = live.current;
    if (card !== undefined) {
      now.dismissed.add(card.key);
      // The count is of what still waits: passing the LAST one ends the batch (a Request that comes later is "1" again, never "2 of 2").
      now.passed = waiting.length === 0 ? 0 : now.passed + 1;
      remember();
    }
    now.ownerStep = true;
    now.leftKey = undefined;
    now.currentKey = undefined;
    now.kept = undefined;
    setCurrentKey(undefined);
    reselect(now.cards);
    now.ownerStep = false;
  };
  // A done card that asked for it leaves by itself, the way Close does, unless another card waits.
  const leaveAfter = open && settled && waiting.length === 0 ? card?.leaveAfterMs : undefined;
  const leaveKey = leaveAfter === undefined ? undefined : card?.key;
  const leave = useRef(next);
  leave.current = next;
  useEffect(() => {
    if (leaveKey === undefined || leaveAfter === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Only a mouse that moves over the window AFTER the answer holds it.
    let mouseMoved = false;
    const onMove = (event: Event): void => {
      const modal = document.querySelector('[data-requests-modal]');
      if (
        (event as PointerEvent).pointerType === 'mouse' &&
        event.target instanceof Node &&
        modal?.contains(event.target)
      )
        mouseMoved = true;
    };
    document.addEventListener('pointermove', onMove, true);
    const fire = (): void => {
      // Looked at again as it fires: a card or a tap that came in this very moment must never be closed for the done one.
      const now = live.current;
      const waits = orderCards(now.cards).some(
        each => each.key !== leaveKey && each.notHere !== true && !isAside(now, each.key),
      );
      if (now.currentKey !== leaveKey || now.settledKey !== leaveKey || now.pinnedAsk !== undefined || waits) return;
      // It stays while the person is on it: the pointer over it, a control reached by keyboard, or Details opened. Looked at again a moment later.
      const modal = document.querySelector('[data-requests-modal]');
      if (modal !== null && personIsOn(modal, mouseMoved)) timer = setTimeout(fire, HELD_LOOK_MS);
      else leave.current();
    };
    timer = setTimeout(fire, leaveAfter);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointermove', onMove, true);
    };
  }, [leaveKey, leaveAfter]);
  // A card that left the list while NOBODY pressed in this window was answered elsewhere (an answer from here has a press behind it): after a
  // moment it gives way, the next card comes by the usual rules (with its own half second), or the window closes when none waits.
  const goneKey =
    open && card !== undefined && settledKey !== card.key && !cards.some(each => each.key === card.key)
      ? card.key
      : undefined;
  // No answer was pressed HERE for it: nothing can come for it any more, so its buttons go dead at once and the window says so; it goes a
  // moment later unless half-written words stand in it or another dialog (the passkey's) is open over it. A card an answer was pressed on
  // here keeps its place as last read until that answer comes, however long it takes.
  const answeredElsewhere = goneKey !== undefined && live.current.pressedKey !== goneKey;
  useEffect(() => {
    if (goneKey === undefined) return;
    const fire = (): void => {
      const now = live.current;
      if (now.currentKey !== goneKey || now.settledKey === goneKey) return;
      if (now.pressedKey === goneKey) return;
      const modal = document.querySelector('[data-requests-modal]');
      // Only a field that takes text holds words (a tick box always has a value).
      const words = [
        ...(modal?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea') ?? []),
      ].some(field => takesText(field) && field.value.trim() !== '' && !field.hasAttribute('data-request-prefilled'));
      const another = document.querySelectorAll('[role="dialog"]').length > 1;
      if (words || another) {
        timer = setTimeout(fire, ANSWERED_ELSEWHERE_MS);
        return;
      }
      now.leftKey = undefined;
      leave.current();
    };
    let timer = setTimeout(fire, ANSWERED_ELSEWHERE_MS);
    return () => clearTimeout(timer);
  }, [goneKey]);
  const later = (): void => {
    const now = live.current;
    for (const each of now.cards) now.dismissed.add(each.key);
    remember();
    // A tap that was waiting on a locked machine is put off with the rest.
    now.pinnedAsk = undefined;
    setTappedWait(undefined);
    next();
    // Later puts the whole batch off: what comes back (or comes new) is counted from one.
    now.passed = 0;
  };
  const settle = (key: string): void => {
    live.current.settledKey = key;
    setSettledKey(key);
    relist();
  };

  // The asked card is forgotten the moment it is no longer listed here (a page began to draw it, or it was answered): when it comes
  // back, nobody asked for it, so it is the bar's and no window opens over whatever the person is doing.
  useEffect(() => {
    if (askedKey !== undefined && !cards.some(each => each.key === askedKey)) setAskedKey(undefined);
  }, [askedKey, cards]);

  // The quiet bar: cards wait, no window is up, and the owner has not put it away.
  const barCards = open
    ? []
    : orderCards(cards).filter(
        each => !live.current.barAway.has(each.key) && (each.own !== true || live.current.ownHere.has(each.key)),
      );
  /** Opens exactly this card, the person's own pick. */
  const pick = (target: RequestCard): void => {
    const now = live.current;
    now.leftKey = undefined;
    now.kept = undefined;
    now.currentKey = target.key;
    setCurrentKey(target.key);
    setAskedKey(target.key);
  };
  /** Opens exactly the card the line stands for (the first of it), whatever was closed before or put away. */
  const openFromBar = (): void => {
    const now = live.current;
    const target = barCards[0];
    if (target === undefined) return;
    now.dismissed.delete(target.key);
    clearTimeout(now.resting.get(target.key));
    now.resting.delete(target.key);
    now.fromBar = target.key;
    remember();
    pick(target);
  };
  const runsOut = runsOutNext(waiting, Date.now());
  /** An answer of the open card is on its way: one of its buttons was pressed a moment ago, or stands greyed since. */
  const isSending = (): boolean => {
    const { pressedAt, pressedButton, pressedKey } = live.current;
    if (settled || card === undefined || pressedKey !== card.key) return false;
    return performance.now() - pressedAt < JUST_PRESSED_MS || pressedButton?.matches(':disabled') === true;
  };
  const count = (
    <p className="m-0 shrink-0 text-meta text-muted" data-requests-more="">
      {laterTooSoon
        ? 'Too soon, nothing was put off. Press again.'
        : live.current.passed + waiting.length === 0
          ? ''
          : `${live.current.passed + 1} of ${live.current.passed + waiting.length + 1}`}
    </p>
  );
  const putAway = (): void => {
    for (const each of barCards) live.current.barAway.add(each.key);
    remember();
  };

  return (
    <>
      {barCards.length === 0 ? null : (
        <div
          className="fy-shell-line flex flex-wrap items-center gap-x-3 gap-y-1"
          data-requests-bar={barCards.length}
          role="status"
        >
          <p className="m-0 min-w-0 flex-1 text-ui leading-base text-fg">
            {barCards.length === 1 ? barWords(barCards[0]?.title) : `${barCards.length} requests wait for you`}
          </p>
          <button
            className="kt-btn shrink-0"
            data-requests-bar-open=""
            data-variant="primary"
            onClick={openFromBar}
            type="button"
          >
            Open
          </button>
          <button className="kt-btn shrink-0" data-requests-bar-away="" onClick={putAway} type="button">
            Put away
          </button>
        </div>
      )}
      <Dialog
        ariaLabel="A ferret needs you"
        closeLabel="Later"
        footer={
          card === undefined ? undefined : (
            <div className="flex w-full min-w-0 flex-col gap-3">
              {/* The card's own row of answers (`RequestButtons`), under the part that scrolls: No is in reach however long the request is. */}
              <div
                className="max-h-[40dvh] min-w-0 overflow-y-auto empty:hidden"
                data-requests-answers=""
                inert={answeredElsewhere}
                ref={setAnswersAt}
              />
              <div className="flex w-full items-center justify-between gap-3">
                {runsOut === undefined || laterTooSoon ? (
                  count
                ) : (
                  <RunsOut
                    card={runsOut}
                    isSending={isSending}
                    isTyped={() => !settled && hasTyped(content.current)}
                    key={runsOut.key}
                    onOpen={() => {
                      noteRequestPress();
                      pick(runsOut);
                    }}
                  >
                    {count}
                  </RunsOut>
                )}
                {settled ? (
                  <button
                    className="kt-btn"
                    data-requests-next=""
                    data-variant="primary"
                    key="next"
                    onClick={next}
                    type="button"
                  >
                    {waiting.length === 0 ? 'Close' : 'Next'}
                  </button>
                ) : (
                  <button className="kt-btn" data-requests-later="" key="later" onClick={pressLater} type="button">
                    Later
                  </button>
                )}
              </div>
            </div>
          )
        }
        modal={card?.own === true}
        onClose={later}
        open={open}
        title={card === undefined ? 'This machine is locked' : card.title}
        width="34rem"
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: it only says that a press on a button that takes none yet sent nothing; no key gets to such a button */}
        <div onClick={pressedEarly}>
          <div
            data-requests-live={live.current.alive && cardLive ? '' : undefined}
            data-requests-modal=""
            data-requests-modal-card={card?.key}
            ref={guard}
          >
            {locked ? (
              <p className="m-0 mb-3 text-ui leading-base text-warn" data-requests-locked="" role="status">
                This machine is locked, so what you see here may be out of date
                {card === undefined ? ' and cannot be read yet' : ''}. Choose “Later”, then press Unlock at the top of
                this machine’s page.
              </p>
            ) : null}
            {answeredElsewhere ? (
              <p
                className="m-0 mb-3 text-ui font-semibold leading-base text-muted"
                data-requests-elsewhere=""
                role="status"
              >
                Answered or closed elsewhere.
              </p>
            ) : null}
            {card === undefined ? null : (
              <div data-requests-card-box="" inert={answeredElsewhere}>
                <RequestBody
                  buttonsAt={answersAt}
                  card={card}
                  early={early}
                  key={card.key}
                  live={cardLive}
                  stillMs={POPUP.liveAfterMs}
                  onPress={button => {
                    // Only a real button can be an answer on its way: a Details summary, a link, a tick box or a menu is not.
                    if (button.tagName !== 'BUTTON') return;
                    if (button.hasAttribute('aria-expanded') || button.hasAttribute('aria-haspopup')) return;
                    if (card.staysForAnswer === true && button.getAttribute('role') === 'radio') return;
                    live.current.pressedKey = card.key;
                    live.current.pressedAt = performance.now();
                    live.current.pressedButton = button;
                  }}
                  onDone={() => settle(card.key)}
                  onLater={later}
                  onRefresh={() => {
                    // The card came back from a press that did not go through (refused, or the passkey was dismissed): nothing is on its way.
                    if (live.current.pressedKey === card.key) live.current.pressedKey = undefined;
                    relist();
                  }}
                  surface="window"
                />
              </div>
            )}
          </div>
        </div>
      </Dialog>
    </>
  );
}
