/**
 * THE ONE CARD OF A REQUEST, wherever it stands (owner, 28 Dec 2026: "all requests can be cards and be embeded in agenda and chat. the bottom
 * bottoms can be linked to the request directly"). A kind draws its card ONCE (`RequestCard.render`), with its own words, its own rules and its own
 * answer door; the window, the chat, an item and a list all draw that same card through this file. Nobody writes a second press.
 *
 * - BY ITS NUMBER, FROM THE MACHINE. {@link RequestHere} is given a machine and an ask id and finds the card in what the Requests window read
 *   (`useRequestFeed`). No word a ferret wrote makes a card, and a number that is no waiting Request draws none.
 * - WHOLE ONLY WHERE THE KIND SAID SO (`RequestCard.anywhere`). Else, and for a kind without a card, it says "Open the request": never silence,
 *   never a field or a code outside the window.
 * - NO PRESS BY CHANCE. A card that just came, or shows another version, takes no press for half a second, and every button must have stood still that
 *   long, on top of everything (`use-stood-still.ts`): a chat grows, and a card grows in the window too when something it reads comes in.
 * - A PRESS THAT DOES NOTHING SAYS SO, IN SIGHT. The words have a place of their own right above the buttons ({@link RequestNote}), empty most of the time:
 *   words that made room for themselves would push the buttons, and the next press would come too soon again.
 * - THE BUTTONS MAY STAND ELSEWHERE. A kind wraps its row of answers in {@link RequestButtons}; a page that gives a place (`buttonsAt`: the bottom of an
 *   item) gets that very row there, with the card's own state and its own call. It is one row in one card, drawn in another place.
 * - IN FRONT OF THE PERSON = NO WINDOW OVER IT (`useRequestOnScreen`), only while the card is really in sight: another tab, another page or an app
 *   in the background, and the window comes as ever.
 */
import {
  createContext,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../ui/primitives.tsx';
import { usePageCovered } from './overlay-layers.tsx';
import { useLockedDaemons } from './passkey-mount.tsx';
import {
  holdAnsweredRequest,
  openRequest,
  type RequestCard,
  type RequestSurface,
  requestVersion,
  useRequestFeed,
  useRequestOnScreen,
} from './request-kinds.ts';
import { STOOD_STILL, useSlippedPress, useStoodStill } from './use-stood-still.ts';

/** False for `afterMs` after `key` appears (a card and its version), true after: the card takes no press until then. */
export function useLiveAfter(key: string | undefined, afterMs: number): boolean {
  const [liveKey, setLiveKey] = useState<string | undefined>();
  useEffect(() => {
    if (key === undefined) return undefined;
    const timer = setTimeout(() => setLiveKey(key), afterMs);
    return () => clearTimeout(timer);
  }, [key, afterMs]);
  return key !== undefined && liveKey === key;
}

// ─── the row of answers ───────────────────────────────────────────────────────────────────────────────────────────

interface Row {
  /** `undefined`: in the card. `null`: a place outside it that is not on the page yet. */
  readonly at: HTMLElement | null | undefined;
  /** The machine lists the card no more: nothing can be pressed. */
  readonly isOver: boolean;
  readonly box: RefObject<HTMLDivElement | null>;
  /** The last press came too soon, so nothing was sent. */
  readonly soon: boolean;
  /** Brings the end of the card into sight; there only while that end was not seen. */
  readonly look?: (() => void) | undefined;
  /** A kind with a row of answers says so, and what to call when it goes. */
  readonly enter: () => () => void;
  /** This device may not answer the request. */
  readonly notHere: boolean;
}
const RowPlace = createContext<Row | undefined>(undefined);

/** Said in the place of a request's answers on a device that may not give them. */
export const NOT_HERE_WORDS = 'This device may not answer requests. Use another one.';

/**
 * What answers a request: a button, a field, a whole form. On a device that may not answer it the sentence stands in its place, never a button that the
 * machine would refuse. {@link RequestButtons} is one already; a card whose answers stand in no such row wraps them in this.
 */
export function RequestAnswer({ children }: { readonly children: ReactNode }) {
  if (useContext(RowPlace)?.notHere !== true) return children;
  return (
    <p className="m-0 min-w-0 break-words text-ui text-muted" data-request-not-here="">
      {NOT_HERE_WORDS}
    </p>
  );
}

/** Whether this stands in a card whose every press is guarded already ({@link RequestBody}): a part of it with a guard of its own leaves it to the card. */
export const useGuardedHere = (): boolean => useContext(RowPlace) !== undefined;

/** Tells the place that draws the card that a part of it began (1) or ended (-1) to read. */
const Reading = createContext<((by: 1 | -1) => void) | undefined>(undefined);

/** A kind says that it still reads what it allows: its end is not the end yet, so a card that stood in sight meanwhile does not count as seen. */
export function useStillReading(reads: boolean): void {
  const tell = useContext(Reading);
  useEffect(() => {
    if (!reads || tell === undefined) return undefined;
    tell(1);
    return () => tell(-1);
  }, [reads, tell]);
}

const EndPlace = createContext<((at: HTMLSpanElement | null) => void) | undefined>(undefined);

/**
 * Where what must be read ends, for a kind that has more below it which allows nothing (a tick box that is off, a folded picture): placed right after the last
 * thing a person has to see before they answer, in a box that is `relative`: it lies on that box's lower edge and takes no room. A card without one is read to
 * its own end.
 */
export function RequestEnd() {
  const place = useContext(EndPlace);
  return place === undefined ? null : (
    <span
      aria-hidden="true"
      className="absolute inset-x-0 bottom-0 block h-px scroll-mb-4"
      data-request-end="kind"
      ref={place}
    />
  );
}

/**
 * The one line right above the buttons, for what a person needs to know to press them. IT KEEPS ITS ROOM while it is empty, so words that come and go move no
 * button and take nothing from the text. Above, for that is in sight when a button was pressed; what stands under it may lie below the edge.
 */
function RequestNote({ soon, children, className }: { soon: boolean; children?: ReactNode; className: string }) {
  return (
    <p className={`m-0 min-h-[1.5em] min-w-0 text-cell leading-[1.5] ${className}`} data-request-note="" role="status">
      {soon ? (
        <span className="text-warn" data-request-too-soon="">
          {TOO_SOON_WORDS}
        </span>
      ) : (
        <span className="text-muted">{children}</span>
      )}
    </p>
  );
}

const LookAtIt = ({ look }: { readonly look: () => void }) => (
  <Button className="min-h-[44px]" data-request-look="" onClick={look} type="button" variant="primary">
    See the request
  </Button>
);

/**
 * A kind's row of answers: in the card, or where the page that draws the card asked for it. Every press that answers belongs in here. `says` is what
 * came of a press that did not go through. It stands where the finger was: under the buttons in the card (nothing moves), over them at the foot of a
 * page (that row stands on its lower edge), for the end of the card may be out of sight there. `note` is one short line on what a button waits for: it stands in
 * {@link RequestNote}'s place, never in the row, where it would move the buttons.
 *
 * NOTHING IS ALLOWED UNSEEN. Where the row stands away from the card, "See the request" stands in its place until the end of the card was in sight. A
 * kind need not know of it: its whole row waits. One that has an answer that gives nothing hands in a function: it is given that button as `look`, puts it
 * where its yes stands, and marks the harmless answer `data-request-at-once`; any other press is stopped until the end was seen, whatever the kind draws.
 */
export function RequestButtons({
  children,
  says,
  note,
}: {
  readonly children: ReactNode | ((look?: ReactNode) => ReactNode);
  readonly says?: ReactNode;
  readonly note?: ReactNode;
}) {
  const row = useContext(RowPlace);
  const enter = row?.enter;
  useLayoutEffect(() => enter?.(), [enter]);
  const drawn = (look?: ReactNode): ReactNode => (
    <RequestAnswer>{typeof children === 'function' ? children(look) : (look ?? children)}</RequestAnswer>
  );
  if (row?.at === undefined || row.at === null)
    return (
      <>
        {row?.at === null ? null : (
          <>
            <RequestNote className="-mb-2" soon={row?.soon === true}>
              {row?.notHere === true ? null : note}
            </RequestNote>
            {drawn()}
          </>
        )}
        {says}
      </>
    );
  return createPortal(
    <>
      {/* Not in the row itself: words in a row that takes no press just now are not read out. */}
      {says ? <div data-request-says="">{says}</div> : null}
      <RequestNote className="mb-1" soon={row.soon}>
        {row.look === undefined && !row.notHere ? note : null}
      </RequestNote>
      <div data-request-buttons="" inert={row.isOver} ref={row.box}>
        {drawn(row.look === undefined ? undefined : <LookAtIt key="look" look={row.look} />)}
      </div>
    </>,
    row.at,
  );
}

// ─── the card ─────────────────────────────────────────────────────────────────────────────────────────────────────

const PRESSED = 'button, a, summary, [role="button"], input, select, textarea';
/** One line on a phone. */
const TOO_SOON_WORDS = 'Too soon, not sent. Press again.';

/** The card's own drawing with the guards around it. The window hands in `live` and `stillMs` (its own count); elsewhere they are counted here. */
export function RequestBody({
  card,
  surface,
  live: given,
  stillMs,
  early = 0,
  buttonsAt,
  onPress,
  onDone,
  onRefresh,
  onLater,
}: {
  readonly card: RequestCard;
  readonly surface: RequestSurface;
  readonly live?: boolean;
  readonly stillMs?: number;
  /** Counts the presses on it that its host held back itself, because it had just come: the card says so. */
  readonly early?: number;
  readonly buttonsAt?: HTMLElement | null | undefined;
  /** A press on one of its buttons counted, before anything came of it (the button, so a host can tell an answer from a Details toggle). */
  readonly onPress?: ((button: Element) => void) | undefined;
  readonly onDone: (only?: 'yes') => void;
  readonly onRefresh: () => void;
  readonly onLater?: (() => void) | undefined;
}) {
  const what = requestVersion(card);
  const counted = useLiveAfter(given === undefined ? what : undefined, STOOD_STILL.ms);
  const live = given ?? counted;
  const body = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const buttons = useRef(function* (): Iterable<Element> {
    for (const box of [body.current, row.current]) if (box !== null) yield* box.querySelectorAll(PRESSED);
  });
  const stood = useStoodStill(buttons, what, stillMs);
  const isAway = buttonsAt !== undefined;
  const isWindow = surface === 'window';
  /** The page's word that the machine lists it no more; the window's `live` is only its count. */
  const isOver = given === false && !isWindow;
  const { end, read, setKindEnd, seen, counting, tell } = useEndSeen(body, isAway && !isOver, what, isWindow);
  const look = useCallback((): void => read.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' }), [read]);
  const waits = useRef(false);
  waits.current = isAway && !seen;
  /** The way to the request stands in the place of what allows. */
  const leads = isAway && !seen && !counting;
  const isCounting = useRef(counting);
  isCounting.current = counting;
  /** How many rows of answers the kind draws away from the card; one that has none keeps its buttons in the card, and the way to them stands there instead. */
  const [rows, setRows] = useState(0);
  const enter = useCallback(() => {
    setRows(now => now + 1);
    return () => setRows(now => now - 1);
  }, []);
  /** Presses that sent nothing since the last one that counted. The words stay until the next press that counts, the next letter typed, or another version. */
  const [soon, setSoon] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another version is another request.
  useEffect(() => setSoon(0), [what]);
  const typed = useCallback((): void => setSoon(0), []);
  const told = useRef(early);
  useEffect(() => {
    if (early !== told.current) setSoon(last => last + 1);
    told.current = early;
  }, [early]);
  const slipped = useSlippedPress(() => setSoon(last => last + 1));
  /** Nothing can be pressed on it (it has just come, or the machine lists it no more): also no press by a program or a key that passes `inert`. The window keeps its own count. */
  const alive = useRef(live);
  alive.current = live;
  const over = useRef(isOver);
  over.current = isOver;
  const counts = useRef(onPress);
  counts.current = onPress;
  const touch = useCallback(
    (event: PointerEvent): void => {
      const button = event.target instanceof Element ? event.target.closest('button, [role="button"]') : null;
      if (button === null || button.matches(':disabled, [data-request-look]') || over.current) return;
      if (body.current?.contains(button) || row.current?.contains(button)) slipped.down(button);
    },
    [slipped],
  );
  // A press in the row of answers comes by here too, wherever that row is drawn: it is the card's own child.
  const guard = useCallback(
    (event: MouseEvent): void => {
      const pressed = event.target instanceof Element ? event.target.closest(PRESSED) : null;
      // A dialog or a menu the card opened has its own place, and is not watched here.
      const isMine = (each: Element | null): each is Element =>
        each !== null && (body.current?.contains(each) === true || row.current?.contains(each) === true);
      if (!isMine(pressed) || pressed.hasAttribute('data-request-look')) return;
      slipped.clicked();
      const button = pressed.closest('button, [role="button"]');
      const isDead = !alive.current && surface !== 'window';
      if (!isMine(button) && !isDead) return;
      const unseen =
        waits.current && row.current?.contains(pressed) === true && !pressed.hasAttribute('data-request-at-once');
      if ((unseen && !isCounting.current) || (isDead && over.current)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // A card that has just come says so too: it looks alive, so a press that did nothing would seem lost.
      if (isMine(button) && stood.may(button) && !isDead && !unseen) {
        setSoon(0);
        stood.pressed();
        counts.current?.(button);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setSoon(last => last + 1);
    },
    [stood, surface, slipped],
  );
  const at = isOver && isAway && !seen ? null : buttonsAt;
  const notHere = card.notHere === true;
  const place = useMemo<Row>(
    () => ({ at, isOver, box: row, soon: soon !== 0, look: leads ? look : undefined, enter, notHere }),
    [at, isOver, soon, leads, look, enter, notHere],
  );
  return (
    <div
      data-request-body={card.key}
      data-request-surface={surface}
      onClickCapture={guard}
      onInputCapture={typed}
      onPointerDownCapture={touch}
    >
      <div inert={isOver || (isWindow && !live)} ref={body}>
        <Reading.Provider value={tell}>
          <EndPlace.Provider value={isAway ? setKindEnd : undefined}>
            <RowPlace.Provider value={place}>
              {card.render({ onDone, onRefresh, surface, ...(onLater === undefined ? {} : { later: onLater }) })}
            </RowPlace.Provider>
          </EndPlace.Provider>
        </Reading.Provider>
        {isAway ? <span aria-hidden="true" className="block h-px scroll-mb-4" data-request-end="" ref={end} /> : null}
      </div>
      {at && leads && rows === 0 && !isWindow ? createPortal(<LookAtIt look={look} />, at) : null}
      {/* A kind whose buttons stand in its own card (a form with a field): in the window its line stands at the foot, for that is always in sight. */}
      {rows > 0 || at === null ? null : isWindow && at ? (
        createPortal(<RequestNote className="" soon={soon !== 0} />, at)
      ) : (
        <RequestNote className="mt-1" soon={soon !== 0} />
      )}
    </div>
  );
}

/** How much of the card, or of the screen, must be the card for it to stand in front of the person. */
const IN_FRONT = 0.4;

/**
 * Whether the element is in front of the person now: the page in front, no sheet over it, the element in sight. In doubt: no. `inWindow`: it stands in
 * the window itself, which is what covers the page.
 */
function useInFront(box: RefObject<HTMLElement | null>, wanted: boolean, inWindow = false): boolean {
  const covered = usePageCovered();
  const [sight, setSight] = useState(false);
  const [awake, setAwake] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const look = (): void => setAwake(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  useEffect(() => {
    const element = box.current;
    if (!wanted || element === null || typeof IntersectionObserver === 'undefined') {
      setSight(false);
      return undefined;
    }
    const watch = new IntersectionObserver(
      seen => {
        const last = seen.at(-1);
        if (last === undefined) return;
        const screen = last.rootBounds?.height ?? window.innerHeight;
        setSight(
          last.isIntersecting &&
            (last.intersectionRatio >= IN_FRONT || last.intersectionRect.height >= screen * IN_FRONT),
        );
      },
      { threshold: [0, 0.1, 0.2, 0.3, IN_FRONT, 0.6, 0.8, 1] },
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, [box, wanted]);
  return sight && awake && (inWindow || !covered);
}

/**
 * THE END OF A CARD WHOSE BUTTONS STAND AWAY FROM IT: they come only once it stood in front of the person for a moment, this very version of it. A blink is
 * not enough: while a page still builds, the card can stand in sight until the words above it come and push it down. Never how MUCH of the card: a long one
 * on a low screen would never be enough.
 *
 * `counting`, in the window only: the end stands in front since the card came, and its moment is not over. The answers may be DRAWN then, and still count for
 * nothing: so their own half second (`use-stood-still.ts`) runs beside this one and not after it. The window comes whole; a page still builds under its card,
 * and there the yes would stand for a blink and go again; so would it where another version takes the place of the first. Once: answers may need more room than the way to the
 * request, and that can push the end out of sight. Then the way stands there until the end was seen, and nothing swings to and fro.
 */
function useEndSeen(card: RefObject<HTMLElement | null>, wanted: boolean, version: string, inWindow: boolean) {
  const end = useRef<HTMLSpanElement>(null);
  const [kindEnd, setKindEnd] = useState<HTMLSpanElement | null>(null);
  const read = useMemo(() => (kindEnd === null ? end : { current: kindEnd }), [kindEnd]);
  const inFront = useInFront(read, wanted, inWindow);
  const [seenFor, setSeenFor] = useState<string | undefined>();
  const [readers, setReaders] = useState(0);
  const tell = useCallback((by: 1 | -1): void => setReaders(now => now + by), []);
  const reads = readers > 0;
  const [countingFor, setCountingFor] = useState<string | undefined>();
  const lostFor = useRef<string | undefined>(undefined);
  const cameWith = useRef(version);
  useEffect(() => {
    // What was read in may have pushed the end down, and that is told a moment later: nothing is drawn early for it.
    if (reads) lostFor.current = version;
    if (!inFront || reads) return undefined;
    // A picture has its height only once it is loaded, and then the end moves down: until then this is not the end.
    const isLoading = (): boolean => [...(card.current?.querySelectorAll('img') ?? [])].some(each => !each.complete);
    const count = (): void => {
      if (isLoading()) timer = setTimeout(count, STOOD_STILL.ms);
      else setSeenFor(version);
    };
    let timer = setTimeout(count, STOOD_STILL.ms);
    const isFresh = inWindow && cameWith.current === version && lostFor.current !== version;
    if (isFresh && !isLoading()) setCountingFor(version);
    return () => {
      clearTimeout(timer);
      setCountingFor(undefined);
    };
  }, [card, inFront, reads, version, inWindow]);
  useEffect(() => {
    if (!inFront) return undefined;
    return () => {
      lostFor.current = version;
    };
  }, [inFront, version]);
  const seen = seenFor === version;
  return { end, read, setKindEnd, seen, counting: !seen && countingFor === version, tell };
}

/**
 * In ms; an object so a test can shorten it. `gone`: how long a card the machine lists no more stands without a press before the way to the request takes
 * its place (its own answer is on its way). `done`: how long an answered card may still be listed before it comes back, for then the answer did not count. `read`: how
 * long "Reading" stands before the way to the request does: a machine that is away or one kind that never answers must not hold a person. `away`: how long a
 * card stays out of sight before the window may show it: a chat that grows pushes it out and brings it back at once, and the window came for a blink.
 */
export const REQUEST_WAITS = { gone: 5_000, done: 5_000, read: 5_000, away: 500 };

/** How long the window leaves an answered request alone: until its card is back, and the moment that card needs to be seen standing in sight again. */
const answeredFor = (): number => REQUEST_WAITS.done + 500;

/** True while `flag` is, and for `ms` after it ended. */
function useLingers(flag: boolean, ms: number): boolean {
  const [held, setHeld] = useState(flag);
  useEffect(() => {
    if (flag) {
      setHeld(true);
      return undefined;
    }
    const timer = setTimeout(() => setHeld(false), ms);
    return () => clearTimeout(timer);
  }, [flag, ms]);
  return flag || held;
}

/**
 * For a page that draws the question and the answers of a Request ITSELF, without its card: the Requests window leaves `ask` out while `box` stands in front
 * of the person, by the card's own rule, and comes as ever once it does not. `undefined`: the page draws none.
 */
export function useRequestInFront(daemon: string, ask: string | undefined, box: RefObject<HTMLElement | null>): void {
  const front = useLingers(useInFront(box, ask !== undefined), REQUEST_WAITS.away);
  useRequestOnScreen(daemon, front ? ask : undefined, () => box.current?.scrollIntoView?.({ block: 'start' }));
}

/** True once `waits` has been true for `ms` without a break. */
function useTooLong(waits: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waits) {
      setLate(false);
      return undefined;
    }
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [waits, ms]);
  return waits && late;
}

/** The answered card has left the machine's list: the same card listed again is asked again. */
const LEFT = 'left';

const LINE = 'm-0 min-w-0 break-words text-ui leading-base text-muted';

export interface RequestHereProps {
  readonly daemon: string;
  /** The Request, by its number (`A12`), never by its words. */
  readonly ask: string;
  /** In a `list` the row right above already says its title, so the card keeps it as its name only. */
  readonly surface: Exclude<RequestSurface, 'window'>;
  /** Where the card's own row of answers stands: `undefined` in the card, `null` while that place is not on the page yet. */
  readonly buttonsAt?: HTMLElement | null | undefined;
  /** The machine's record says it is over (`RequestLine`): drawn in place of the card, whatever the card last was. */
  readonly over?: ReactNode;
  /** Its own page, for a Request that no kind has a card for. */
  readonly onPage?: (() => void) | undefined;
  /** A press on this very card counted. Its answer can take seconds (a merge), so what stood around it is noted now and not at `onAnswered`. */
  readonly onPressed?: (() => void) | undefined;
  /** It was answered HERE, by a press on this very card. `yes`: only if the machine's record says yes. */
  readonly onAnswered?: ((only?: 'yes') => void) | undefined;
  /** Told whether a card with answers stands here now, so a page knows whether its own buttons may. */
  readonly onStands?: ((stands: boolean) => void) | undefined;
}

/** One Request, drawn here by its number: its card, or the way to it, or the line that says how it ended. */
export function RequestHere({
  daemon,
  ask,
  surface,
  buttonsAt,
  over: overWanted,
  onPage,
  onPressed,
  onAnswered,
  onStands,
}: RequestHereProps) {
  const feed = useRequestFeed(daemon);
  const locked = useLockedDaemons().includes(daemon);
  const listed = feed?.cards.find(card => card.ask === ask && (card.pending || card.afterwards === true));
  // A card with a press of its own after its Request was answered (an Undo) stands in place of the line that says how the Request ended.
  const over = listed?.afterwards === true ? undefined : overWanted;
  // The machine tells its list before it answers a press, so the card stands as it was last read until the record says how it ended.
  const [kept, setKept] = useState<RequestCard | undefined>(listed);
  if (listed !== undefined && listed !== kept) setKept(listed);
  const [doneFor, setDoneFor] = useState<string | undefined>();
  // The version that stood here first: when another one takes its place, the person is told.
  const first = useRef<{ readonly ask: string; readonly version: string } | undefined>(undefined);
  const card = kept?.ask === ask ? (listed ?? kept) : listed;
  const done = card !== undefined && doneFor === requestVersion(card);
  const whole = card?.anywhere === true;
  const stands = over === undefined && listed !== undefined && whole && !done;
  const version = card === undefined ? undefined : requestVersion(card);
  if (version !== undefined && first.current?.ask !== ask) first.current = { ask, version };
  // The card that comes after the answer (an Undo) is the same Request going on, not another one in its place: no warning for it.
  const changed = version !== undefined && first.current?.version !== version && card?.afterwards !== true;
  /** The machine lists it no more and has not said yet how it ended: nothing can be pressed, and soon the way to it stands in its place. */
  const left = card !== undefined && listed === undefined;
  const gone = useTooLong(left, REQUEST_WAITS.gone);
  // Answered here, and the machine still asks: the answer did not count, so the card is back. Once it has left the list, a new coming is a new asking.
  const asksOn = useTooLong(done && listed !== undefined, REQUEST_WAITS.done);
  useEffect(() => {
    if (asksOn || (done && left)) setDoneFor(asksOn ? undefined : LEFT);
  }, [asksOn, done, left]);
  const settled = done || (doneFor === LEFT && left);
  useEffect(() => {
    if (doneFor === LEFT && listed !== undefined) setDoneFor(undefined);
  }, [doneFor, listed]);
  const reading = card === undefined && (feed === undefined || feed.reading > 0);
  const readTooLong = useTooLong(reading && over === undefined, REQUEST_WAITS.read);
  const box = useRef<HTMLElement>(null);
  // Its answers at the foot of a page are the card too: a page whose top line comes and goes must not call the window over a request that is open here.
  const foot = useMemo(() => ({ current: buttonsAt ?? null }), [buttonsAt]);
  const cardInFront = useInFront(box, stands);
  const footInFront = useInFront(foot, stands);
  const front = useLingers(cardInFront || footInFront, REQUEST_WAITS.away);
  useRequestOnScreen(
    daemon,
    stands && front ? ask : undefined,
    () => box.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }),
    card?.title,
  );
  // Over by the machine's record while the list, read before that, still holds it: no window for it either.
  const overListed = over === undefined ? undefined : listed;
  const overVersion = overListed === undefined ? undefined : requestVersion(overListed);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each version, not for each read of the list.
  useLayoutEffect(() => {
    if (overListed !== undefined) holdAnsweredRequest(daemon, overListed, answeredFor());
  }, [daemon, overVersion]);
  const told = useRef(onStands);
  told.current = onStands;
  useEffect(() => {
    told.current?.(stands);
    return () => told.current?.(false);
  }, [stands]);
  const refresh = useCallback((): void => feed?.read(), [feed]);

  if (over !== undefined) return over;
  if (settled) return <RequestLine words="Answered." />;
  // Not listed and no word of the machine's record: a read may have failed, so nothing is said of its end. The way to it stands here.
  if (card === undefined || !whole || gone) {
    if (reading && !readTooLong)
      return (
        <p className={LINE} data-request-here="reading" role="status">
          Reading the request…
        </p>
      );
    // No card in hand: its own page where there is one, for the window would open on nothing.
    const go = listed === undefined && onPage !== undefined ? onPage : () => openRequest({ daemon, ask });
    return (
      <section className="flex min-w-0 flex-col items-start gap-2" data-request-here="way" data-request-ask={ask}>
        {card === undefined || surface === 'list' ? null : (
          <h3 className="m-0 min-w-0 break-words text-ui font-semibold text-fg">{card.title}</h3>
        )}
        <Button data-request-open="" onClick={go} type="button" variant="primary">
          Open the request
        </Button>
      </section>
    );
  }
  return (
    <section
      aria-label={card.title}
      className="kt-panel flex min-w-0 flex-col gap-3 p-3"
      data-request-ask={ask}
      data-request-here="card"
      data-request-left={left ? '' : undefined}
      ref={box}
    >
      {surface === 'list' ? null : (
        <h3 className="m-0 min-w-0 break-words text-ui font-semibold text-fg">{card.title}</h3>
      )}
      {locked ? (
        <p className="m-0 text-ui leading-base text-warn" data-request-locked="" role="status">
          This machine is locked, so what you see here may be out of date. Press Unlock at the top of this machine’s
          page.
        </p>
      ) : null}
      {changed ? (
        <p className="m-0 text-ui leading-base text-warn" data-request-changed="" role="status">
          The request changed. This is the new one.
        </p>
      ) : null}
      <RequestBody
        buttonsAt={buttonsAt}
        card={card}
        // Another version is another card: what was read of the old one does not count for the new.
        key={version}
        {...(left ? { live: false } : {})}
        onPress={onPressed}
        onDone={only => {
          // Before the card lets go of its place, and before a page that goes on at an answer takes it away.
          holdAnsweredRequest(daemon, card, answeredFor());
          setDoneFor(requestVersion(card));
          onAnswered?.(only);
          refresh();
        }}
        onRefresh={refresh}
        surface={surface}
      />
    </section>
  );
}

/** How a Request ended, in one quiet line from the machine's record. Never a button, and nothing the card had masked. */
export function RequestLine({
  title,
  words,
  who,
  when,
}: {
  /** What was asked; left out where the line stands right under it. */
  readonly title?: string | undefined;
  /** `Allowed`, `No`, `Nobody answered in time`. */
  readonly words: string;
  readonly who?: string | undefined;
  /** The moment, already in the person's own clock. */
  readonly when?: string | undefined;
}) {
  return (
    <p className={LINE} data-request-here="over">
      {title === undefined ? null : <span className="text-fg-soft">{title} · </span>}
      {[words, who, when].filter(each => each !== undefined).join(' · ')}
    </p>
  );
}
