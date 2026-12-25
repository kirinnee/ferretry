/**
 * THE FACE IN THE APP (piece 7, 1b): a face a person chose fills the window over the app, on this device.
 *
 *  - the app's own page below stays mounted (one line in `shell/frame.tsx`); only the Normal look, a way back, or something real
 *    asking takes the face off the screen;
 *  - the CORNER BUTTON is ours, 44 px, drawn at the end of the body, and never under the face;
 *  - OUR REAL CHAT is laid over the face's hole by Conversation's `face.chat` panel; only left, top, width and height of its
 *    box change, it is never moved in the page, and it does not move while a person types;
 *  - SOMETHING REAL ASKS: the face is hidden (not dimmed) until it is answered;
 *  - the FEED (`face.feed`: Ferrets and Asks) is turned into a level-1 world, at most four a second;
 *  - the way back after a freeze: the mark is set before the frame is mounted, refreshed while a window lives, and taken away at an orderly goodbye.
 *
 * The frame (`frame-link.tsx`) is the only thing that runs a face's code; this file never sees what it says, only the few
 * calls it makes: open a ferret, close, go to one of our places, a hole's place, an end.
 */
import {
  type RefObject,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useRouter } from '../../router/router.tsx';
import { harnessPromptCardsOf, useHarnessPromptCards } from '../../shell/harness-prompt-cards.ts';
import { routeDaemon, useNavTargets } from '../../shell/nav-targets.ts';
import { useShell } from '../../shell/context.tsx';
import { PanelSlot, useSlotHasUsablePanels } from '../../shell/views.tsx';
import { useAskBeforeLeaving } from '../../compose/unsaved-guard.tsx';
import { daemonHomeHref, HOME_HREF } from '../../router/routes.ts';
import {
  type FaceEnd,
  type FaceFile,
  type FacePart,
  type FacePlace,
  type FaceProblem,
  type FaceWorld,
  readFaceFile,
} from '../../fy-render/bounds.ts';
import { CornerMenu } from './corner-menu.tsx';
import { type FaceFeedFerret, FaceFeedHub } from './feed.ts';
import { FaceFrame, type FacePaint, facePaint } from './frame-link.tsx';
import { MARK_REFRESH_MS } from './look-store.ts';
import { ARM_MS, CORNER_ROOM_PX, type ChatShown, chooseChat, clampRect, movesChat, settle, tooSmall } from './hole.ts';
import {
  dropIfComputerGone,
  forgetLook,
  lookStore,
  setComputerReader,
  noteShownInTab,
  reloadShowsLook,
  setNotice,
  startOfPage,
  useActiveFace,
  useLookNotice,
} from './look.ts';
import { LookNoticeBar, ProblemBar, oneLine, quotedTitle } from './look-notice.tsx';
import { watchPageLines } from './page-lines-watch.ts';
import { watchRealAsk } from './real-ask.ts';
import { isTyping } from './typing.ts';
import { type FaceView, WorldMaker } from './world.ts';
import './face-layer.css';

/** The pages the app may open on with the face over them. */
const OPENS_IN_FACE: ReadonlySet<string> = new Set(['home', 'daemon-home', 'device-settings', 'daemon-settings']);

/** What stands in OUR chat box when a real decision waits there (permission, a dialog of the harness, sign-in, a held change, a question). */
const CARDS = [
  '[data-permission-request]',
  '[data-harness-dialog]',
  '[data-ferret-asks]',
  '[data-held-choice]',
  '.fy-question-form',
].join(', ');
const touchesCard = (record: MutationRecord): boolean =>
  record.type === 'childList' &&
  [...record.addedNodes, ...record.removedNodes].some(
    node => node instanceof Element && (node.matches(CARDS) || node.querySelector(CARDS) !== null),
  );

/** The app follows a moving hole at most this often. */
const CHAT_FOLLOW_MS = 2_000;

/** The most worlds a second the app hands the frame (the frame caps again). */
const WORLD_GAP_MS = 250;
/** Under this width the face is told it is on a phone. */
const PHONE_WIDTH = 640;

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

function useWindowView(layer: RefObject<HTMLElement | null>): FaceView {
  const [view, setView] = useState<FaceView>(() => viewOf(undefined));
  useEffect(() => {
    const read = (): void => {
      const next = viewOf(layer.current);
      setView(current => (same(current, next) ? current : next));
    };
    read();
    const observer =
      typeof ResizeObserver === 'function' && layer.current !== null ? new ResizeObserver(read) : undefined;
    if (layer.current !== null) observer?.observe(layer.current);
    const motion =
      typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : undefined;
    motion?.addEventListener?.('change', read);
    window.addEventListener('resize', read);
    return () => {
      observer?.disconnect();
      motion?.removeEventListener?.('change', read);
      window.removeEventListener('resize', read);
    };
  }, [layer]);
  return view;
}

/** The page's colour scheme, as the theme sets it on the document (`data-mode`, else the theme's own name). */
function schemeOfDocument(): 'dark' | 'light' {
  const root = document.documentElement;
  const mode = root.getAttribute('data-mode');
  if (mode === 'light' || mode === 'dark') return mode;
  return (root.getAttribute('data-theme') ?? '').includes('light') ? 'light' : 'dark';
}

function viewOf(layer: HTMLElement | null | undefined): FaceView {
  const width = Math.max(1, Math.round(layer?.clientWidth || window.innerWidth));
  const height = Math.max(1, Math.round(layer?.clientHeight || window.innerHeight));
  const still =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return { width, height, phone: width < PHONE_WIDTH, dark: schemeOfDocument() === 'dark', still };
}

/** The colours of the app as the frame wants them, read again when the document's theme attributes change. */
function usePaint(layer: RefObject<HTMLElement | null>): FacePaint {
  const [paint, setPaint] = useState<FacePaint>(() => ({ scheme: schemeOfDocument(), tokens: {} }));
  useEffect(() => {
    const read = (): void => {
      const next =
        layer.current === null
          ? { scheme: schemeOfDocument(), tokens: {} }
          : facePaint(layer.current, schemeOfDocument());
      setPaint(current => (same(current, next) ? current : next));
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-mode'],
    });
    return () => observer.disconnect();
  }, [layer]);
  return paint;
}

/** `value`, at most once every `gap` ms, the last one always arriving. */
function useCoalesced<T>(value: T, gap: number): T {
  const [out, setOut] = useState(value);
  const lastAt = useRef(0);
  useEffect(() => {
    if (same(out, value)) return;
    const wait = Math.max(0, lastAt.current + gap - Date.now());
    if (wait === 0) {
      lastAt.current = Date.now();
      setOut(value);
      return;
    }
    const timer = setTimeout(() => {
      lastAt.current = Date.now();
      setOut(value);
    }, wait);
    return () => clearTimeout(timer);
  }, [value, gap, out]);
  return out;
}

/** The ids of the computers this device is paired with. */
const pairedIds = (runtime: ReturnType<typeof useShell>['runtime']): readonly string[] =>
  runtime.daemons.snapshot().daemons.map(paired => paired.daemon);

export function FaceLayer({ onFind }: { readonly onFind?: () => void }) {
  const router = useRouter();
  const { navigate } = router;
  const { runtime } = useShell();
  // The look goes with the computer it came from: asked at every start, before anything reads the look, and when the list of computers changes.
  useMemo(() => dropIfComputerGone(pairedIds(runtime)), [runtime]);
  const here = useRef(router);
  here.current = router;
  useEffect(() => {
    const stop = setComputerReader(
      () => routeDaemon(here.current.route) ?? runtime.daemons.snapshot().selected ?? undefined,
    );
    const watch = runtime.daemons.subscribe(() => dropIfComputerGone(pairedIds(runtime)));
    return () => {
      stop();
      watch();
    };
  }, [runtime]);
  const leave = useAskBeforeLeaving();
  // THE WAIT AFTER ANY CHANGE OF WHAT STANDS ON THE SCREEN lives HERE, in the layer that stays: when the look leaves (it ended by itself, a
  // flood, a throw, Normal look, Remove, another look, another tab took it away) the stage is gone in one turn and the real page below
  // comes back; a press 100 ms later must not land on an Allow. So the cover is put up in the same turn and holds 750 ms without a press.
  const [windowDead, setWindowDead] = useState(false);
  const windowTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const quietWindow = useCallback(() => {
    clearTimeout(windowTimer.current);
    setWindowDead(true);
    windowTimer.current = setTimeout(() => setWindowDead(false), ARM_MS);
  }, []);
  useEffect(() => () => clearTimeout(windowTimer.current), []);
  // Decided once per page, BEFORE anything reads the look: a freeze, three quick opens or `/look` open the Normal look. (Read the
  // look first and a face that froze the app would be mounted once more for a frame before it was turned off.)
  const start = useMemo(() => startOfPage(window.location.pathname), []);
  const active = useActiveFace();
  const notice = useLookNotice();
  useEffect(() => {
    if (start.mode === 'normal' && start.note === 'address') leave(() => navigate(HOME_HREF));
  }, [start, leave, navigate]);
  const parsed = useMemo(() => (active === undefined ? undefined : readFaceFile(active)), [active]);
  // The face that was on when the page OPENED may sit under the page the app opened at (a notification, a link); a look a person sets by a
  // press now is chosen on the page they stand on and shows at once.
  const firstStage = useRef(start.mode === 'face');
  // A reload of a tab in which the look was on the screen shows it again, also on a page that is not a home page.
  const reloaded = useRef(reloadShowsLook());
  const awayAtStart = firstStage.current && !reloaded.current;
  useEffect(() => {
    if (parsed?.ok === true) firstStage.current = false;
  }, [parsed]);
  const cover = windowDead ? <DeadCover scope="window" onPress={quietWindow} /> : null;
  if (parsed?.ok === true)
    return (
      <>
        <FaceStage
          key={active}
          file={parsed}
          onFind={onFind}
          awayAtStart={awayAtStart}
          quietWindow={quietWindow}
          windowDead={windowDead}
        />
        {cover}
      </>
    );
  return (
    <>
      {notice === undefined ? null : <LookNoticeBar onAct={quietWindow} />}
      {cover}
    </>
  );
}

function FaceStage({
  file,
  onFind,
  awayAtStart,
  quietWindow,
  windowDead,
}: {
  readonly file: FaceFile & { readonly ok: true };
  readonly onFind: (() => void) | undefined;
  readonly awayAtStart: boolean;
  /** Puts up the layer's cover over the whole window for one dead time. */
  readonly quietWindow: () => void;
  readonly windowDead: boolean;
}) {
  const { runtime } = useShell();
  const router = useRouter();
  const leave = useAskBeforeLeaving();
  const daemon = routeDaemon(router.route) ?? runtime.daemons.snapshot().selected ?? undefined;
  const targets = useNavTargets(daemon);
  const layer = useRef<HTMLDivElement | null>(null);
  const chat = useRef<HTMLDivElement | null>(null);
  const view = useWindowView(layer);
  const paint = usePaint(layer);

  // The mark "this face is on", set BEFORE the frame mounts (a child mounts after this render). It STAYS while the face is on the screen,
  // so a face that gets heavy at second 11 still opens the Normal look at the next start. It is taken away only at an orderly goodbye: the
  // Normal look or another look (this stage unmounts), `pagehide`, and the app going to the background; it is set again when the app is
  // visible again. A phone that ends the app in the background therefore asks nothing, and a freeze at any second is found.
  useState(() => lookStore.markStarting());
  useEffect(() => {
    // A window that is late by more than a second in the last five has no orderly goodbye: a reload out of a frozen face keeps the mark.
    let lateAt = Number.NEGATIVE_INFINITY;
    let tickAt = Date.now();
    const late = (): boolean => Date.now() - lateAt < 5_000 || Date.now() - tickAt > MARK_REFRESH_MS + 1_000;
    const beat = setInterval(() => {
      const now = Date.now();
      if (document.visibilityState !== 'hidden' && now - tickAt > MARK_REFRESH_MS + 1_000) lateAt = now;
      tickAt = now;
      if (document.visibilityState !== 'hidden') lookStore.markStarting();
    }, MARK_REFRESH_MS);
    const goodbye = (): void => {
      if (late()) return;
      lookStore.markEnded();
    };
    const changed = (): void => {
      if (document.visibilityState === 'hidden') {
        if (!late()) lookStore.markEnded();
      } else {
        // A phone that woke up is not "late": the beat starts again from now, and a late beat of before does not count against the next goodbye.
        tickAt = Date.now();
        lateAt = Number.NEGATIVE_INFINITY;
        lookStore.markStarting();
      }
    };
    window.addEventListener('pagehide', goodbye);
    window.addEventListener('pageshow', changed);
    document.addEventListener('visibilitychange', changed);
    return () => {
      clearInterval(beat);
      window.removeEventListener('pagehide', goodbye);
      window.removeEventListener('pageshow', changed);
      document.removeEventListener('visibilitychange', changed);
      lookStore.markEnded();
    };
  }, []);

  // The feed, and the world made from it.
  // One hub per computer in front: the ferrets of the one before are not shown while the new one has not answered.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `daemon` is the key of the hub.
  const hub = useMemo(() => new FaceFeedHub(), [daemon]);
  // One props object for the slot: a new one at every draw would draw the panels at every draw (the circle of feed.ts).
  const feedProps = useMemo(() => ({ feed: hub }), [hub]);
  const maker = useMemo(() => new WorldMaker(() => false), []);
  const [, tick] = useState(0);
  useEffect(() => hub.subscribe(() => tick(count => count + 1)), [hub]);
  const snapshot = hub.snapshot();
  const [openKey, setOpenKey] = useState<string | undefined>(undefined);
  // An app opened at an address that is not a home page (a notification, a share link) shows that page: the face does not lie over it.
  const [away, setAway] = useState(() => awayAtStart && !OPENS_IN_FACE.has(router.route.kind));
  // This tab says whether the look is on its screen, so that a RELOAD (and nothing else) shows it again where it stood.
  useEffect(() => {
    noteShownInTab(!away);
  }, [away]);
  useEffect(() => () => noteShownInTab(false), []);
  const [modal, setModal] = useState(false);
  // The look is the screen only once its FIRST picture stands (`onReady`): until then the normal look stays, pressable as ever, and not an
  // empty page for a second on a slow line. The frame is told it may be shown meanwhile (it draws only then). The wait goes up when it comes.
  const [ready, setReady] = useState(false);
  // A ref too, so that a press right after the first picture is not lost to a draw that has not happened yet. Until then a look that is not yet
  // drawn may not move the app under the finger (open, close, go): nobody sees it, and no wait would go up.
  const readyNow = useRef(false);
  // The look is drawn as the screen FIRST (flushSync: the layout effect puts the wait up in that turn), and only THEN may a go() or open() that
  // comes right behind 'drawn' be taken: it is then face -> app, with its own wait, never app -> app.
  const onReady = useCallback(() => {
    flushSync(() => setReady(true));
    readyNow.current = true;
  }, []);
  const [shown, setShown] = useState<ChatShown>(undefined);
  // The look goes ONLY (1) while a window of the app asks on this device (approval, sign-in, passkey, a held change), or (2) while the chat
  // open in the look has an open ask: then only the FACE goes and OUR chat stays over the whole window, with our name line and Back, so the
  // question is on the screen. Agenda items and asks of other ferrets never hide it: they count in the corner button.
  // A card with a real decision INSIDE our chat box hides it at once (seen in the page, not waited for from the feed); and a chat whose ferret
  // the feed does not know yet takes no press, and after one dead time hides the look as well.
  const [cardInChat, setCardInChat] = useState(false);
  const chatAsks =
    shown !== undefined && snapshot.ferrets.some(ferret => ferret.key === shown.key && ferret.state === 'needs-you');
  const stateUnknown = shown !== undefined && !snapshot.ferrets.some(ferret => ferret.key === shown.key);
  const [unknownLong, setUnknownLong] = useState(false);
  useEffect(() => {
    if (!stateUnknown) {
      setUnknownLong(false);
      return;
    }
    const timer = setTimeout(() => setUnknownLong(true), ARM_MS);
    return () => clearTimeout(timer);
  }, [stateUnknown]);
  // The shell says at once which harness card is drawn for which ferret (a permission, a dialog): beside the feed, and without waiting for it.
  useHarnessPromptCards(shown?.key);
  const promptCard = shown !== undefined && harnessPromptCardsOf(shown.key).length > 0;
  const chatAsk = cardInChat || chatAsks || unknownLong || promptCard;
  const asking = modal || chatAsk;
  // The face does not come back under words that are being typed (the chat stays whole until they are sent or cleared).
  const [typingNow, setTypingNow] = useState(false);
  const [wholeHold, setWholeHold] = useState(false);
  // A ferret that left the list while its chat is open does not hold the look for ever: with nothing typed in it, that chat is closed.
  const gone = unknownLong && !cardInChat && !chatAsks && !promptCard;
  useEffect(() => {
    if (!gone || typingNow || shown === undefined) return;
    setDismissed(shown.key);
    setShown(undefined);
    setOpenKey(undefined);
  }, [gone, typingNow, shown]);
  useEffect(() => {
    if (chatAsk && shown !== undefined) setWholeHold(true);
    else if (!typingNow) setWholeHold(false);
  }, [chatAsk, shown, typingNow]);
  // Settings are always in the Normal look; and a step the person took in the app below (a link, a notification, Find) is a step away from the face.
  const onSettings = router.route.kind === 'device-settings' || router.route.kind === 'daemon-settings';
  const firstEntry = useRef(router.entryKey);
  useEffect(() => {
    if (router.entryKey !== firstEntry.current) setAway(true);
  }, [router.entryKey]);
  const visible = !asking && !away && !onSettings && !(wholeHold && typingNow);
  // Only the face is hidden; our chat stays, over the whole window, with Back.
  const chatHeld = !visible && !modal && !away && !onSettings && shown !== undefined;

  // "Minutes in this state" moves once a minute even when nothing else does.
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute(count => count + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `minute` re-reads the clock.
  const wanted = useMemo(
    () => maker.make(snapshot, view, openKey, Date.now()),
    [maker, snapshot, view, openKey, minute],
  );
  // A world the seam refuses is not sent and the last good one stays: the face never goes blank for a moment of bad data.
  const good = useRef<FaceWorld | undefined>(undefined);
  if (wanted !== undefined) good.current = wanted;
  const world = useCoalesced<FaceWorld | undefined>(good.current, WORLD_GAP_MS);

  // What is in the hole, and what the box does while a person types.
  const [parts, setParts] = useState<readonly FacePart[]>([]);
  const typing = useRef(false);
  // Back on a chat the face still has a hole for: that FERRET stays away until the face has no hole for it any more or opens it again.
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  // The computer in front changed: the ferret the face opened and the one Back put away belonged to the computer before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `daemon` is the trigger.
  useEffect(() => {
    setOpenKey(undefined);
    setDismissed(undefined);
  }, [daemon]);
  const rawChat = useMemo(
    (): ChatShown =>
      chooseChat(parts, openKey, id => maker.keyOf(id), {
        width: view.width,
        height: view.height,
        minTop: CORNER_ROOM_PX,
      }),
    [parts, openKey, maker, view],
  );
  // A hole that moves is followed at most once in 2 s: in between the chat stays where it is (a face cannot keep it moving).
  const followed = useCoalesced<ChatShown>(rawChat, CHAT_FOLLOW_MS);
  useEffect(() => {
    if (dismissed !== undefined && (followed === undefined || followed.key !== dismissed)) setDismissed(undefined);
  }, [followed, dismissed]);
  const wantedChat: ChatShown = followed !== undefined && followed.key === dismissed ? undefined : followed;
  const settleNow = useCallback(() => {
    typing.current = isTyping(chat.current);
    setTypingNow(typing.current);
    setShown(current => {
      const next = settle(current, wantedChat, typing.current);
      return same(current, next) ? current : next;
    });
  }, [wantedChat]);
  useLayoutEffect(settleNow, [settleNow]);
  useEffect(() => {
    const box = chat.current;
    if (box === null) return;
    box.addEventListener('focusin', settleNow);
    box.addEventListener('focusout', settleNow);
    box.addEventListener('input', settleNow);
    box.addEventListener('change', settleNow);
    box.addEventListener('click', settleNow);
    // Speaking, an attachment and a chosen answer say so with a mark inside the chat: a change of one is read too.
    // Parts that come and go (a voice mode stopped, an answered question) and an emptied box (`data-composer-empty`: the program empties it
    // and sends no `input`) are read too; a chat being written changes often, so a change of the tree is read at most once per picture.
    let pending: ReturnType<typeof setTimeout> | undefined;
    let card = box.querySelector(CARDS) !== null;
    setCardInChat(card);
    const marks = new MutationObserver(records => {
      if (records.some(touchesCard)) {
        const now = box.querySelector(CARDS) !== null;
        if (now !== card) {
          card = now;
          flushSync(() => setCardInChat(now));
        }
      }
      if (records.some(record => record.type === 'attributes')) settleNow();
      else if (pending === undefined)
        pending = setTimeout(() => {
          pending = undefined;
          settleNow();
        }, 16);
    });
    marks.observe(box, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-voice-phase', 'data-fy-busy', 'data-composer-empty'],
    });
    return () => {
      if (pending !== undefined) clearTimeout(pending);
      marks.disconnect();
      box.removeEventListener('change', settleNow);
      box.removeEventListener('click', settleNow);
      box.removeEventListener('focusin', settleNow);
      box.removeEventListener('focusout', settleNow);
      box.removeEventListener('input', settleNow);
    };
  }, [settleNow]);

  // DEAD TIME: after the chat appears, moves or changes ferret, and after the face goes away or comes back (a real ask, Settings, Back),
  // nothing takes a press until 750 ms have passed WITHOUT one: each press that lands meanwhile starts the time again. A cover of ours
  // (`DeadCover`) over the whole window swallows them, so a finger tapping on one spot presses nothing, below or in the face.
  // The cover lies over the STAGE when only the chat moved, and over the whole WINDOW only when the face went away or came back. The corner
  // and **Normal look** are above both and always take presses and keys.
  const [dead, setDead] = useState<'stage' | undefined>(undefined);
  const deadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const quiet = useCallback(
    (scope: 'stage' | 'window') => {
      if (scope === 'window') {
        quietWindow();
        return;
      }
      clearTimeout(deadTimer.current);
      setDead('stage');
      deadTimer.current = setTimeout(() => setDead(undefined), ARM_MS);
    },
    [quietWindow],
  );
  const again = useCallback(() => quiet('stage'), [quiet]);
  useEffect(() => () => clearTimeout(deadTimer.current), []);
  const armed = dead === undefined && !windowDead && !stateUnknown;
  const before = useRef<ChatShown>(undefined);
  useLayoutEffect(() => {
    const moved = movesChat(before.current, shown);
    before.current = shown;
    if (moved) quiet('stage');
  }, [shown, quiet]);
  // Three things can be on the screen: the face, OUR chat over the whole window, or the app below. Each change between them starts the wait.
  const onScreen = visible && ready ? 'face' : !visible && chatHeld ? 'chat' : 'app';
  const wasOnScreen = useRef(onScreen);
  useLayoutEffect(() => {
    if (wasOnScreen.current !== onScreen) quiet('window');
    wasOnScreen.current = onScreen;
  }, [onScreen, quiet]);
  // The look leaving (this stage unmounting) while it or our chat was the screen: the layer puts the wait up in the same turn.
  useLayoutEffect(
    () => () => {
      if (wasOnScreen.current !== 'app') quietWindow();
    },
    [quietWindow],
  );

  // The line "could not draw what is new": OUR sentence only, drawn while the look is on the screen and no chat of ours is open (it
  // waits until then), once; after Dismiss it stays away until this look is chosen again or the page is loaded again, whatever the look says.
  const [problem, setProblem] = useState(false);
  const problemOff = useRef(false);
  const onProblem = useCallback(() => {
    if (!problemOff.current) setProblem(true);
  }, []);
  const barOn = problem && visible && ready && shown === undefined;
  const barBefore = useRef(false);
  useLayoutEffect(() => {
    if (barBefore.current !== barOn) quiet('stage');
    barBefore.current = barOn;
  }, [barOn, quiet]);

  // A line of the page (what came of an act) that comes or goes while the look or our chat is the screen lies above the look and could take
  // the press that was aimed at the look: the same wait goes up, in the same turn.
  useEffect(
    () =>
      watchPageLines(() => {
        if (wasOnScreen.current !== 'app') flushSync(quietWindow);
      }),
    [quietWindow],
  );

  // While the first picture is awaited the stage is see-through and takes neither a press nor a key (inert), yet it is laid out and painted, so no
  // browser slows or stops the frame's drawing as it may a frame with `visibility: hidden`.
  const pending = visible && !ready;
  useLayoutEffect(() => {
    const stage = layer.current?.querySelector('.fy-face__stage');
    if (stage instanceof HTMLElement) stage.inert = pending;
    return () => {
      if (stage instanceof HTMLElement) stage.inert = false;
    };
  }, [pending]);

  // Focus is taken OUT of the frame the moment the face is hidden: a hidden face holds no keys either.
  useLayoutEffect(() => {
    if (visible) return;
    const stage = layer.current?.querySelector('.fy-face__stage');
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && stage?.contains(focused)) focused.blur();
  }, [visible]);

  // Something real asks.
  // The window is drawn in the same turn the observer saw it (flushSync), so no press can come between: the layout effect puts the cover up.
  useEffect(() => {
    let watching = false;
    const stop = watchRealAsk(document.body, layer.current, open => {
      if (watching) flushSync(() => setModal(open));
      else setModal(open);
    });
    watching = true;
    return stop;
  }, []);

  // The face's own calls. While a person types in the chat, a face cannot move it, open another or close it. Asked AT THE MOMENT of the call
  // (the note of the last event is not enough: a sent message empties the box with no `input`), and said once when it holds.
  const [held, setHeld] = useState(false);
  const heldTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(heldTimer.current), []);
  const busyNow = useCallback((): boolean => {
    typing.current = isTyping(chat.current);
    if (typing.current) {
      setHeld(true);
      clearTimeout(heldTimer.current);
      heldTimer.current = setTimeout(() => setHeld(false), 5_000);
    }
    return typing.current;
  }, []);
  const onOpen = useCallback(
    (id: number) => {
      if (!readyNow.current || busyNow()) return;
      const key = maker.keyOf(id);
      if (key !== undefined) {
        setDismissed(undefined);
        setOpenKey(key);
      }
    },
    [maker, busyNow],
  );
  const onClose = useCallback(() => {
    if (!readyNow.current || busyNow()) return;
    setOpenKey(undefined);
  }, [busyNow]);
  const goTo = useCallback(
    (place: FacePlace) => {
      if (daemon === undefined) return;
      const to =
        place === 'home' ? daemonHomeHref(daemon) : targets.find(target => target.key.startsWith(`${place}.`))?.to;
      if (to === undefined) return;
      setAway(true);
      leave(() => router.navigate(to));
    },
    [daemon, targets, leave, router],
  );
  const onGo = useCallback(
    (place: FacePlace) => {
      if (!readyNow.current || busyNow()) return;
      goTo(place);
    },
    [goTo, busyNow],
  );
  const onParts = useCallback(
    (next: readonly FacePart[]) => setParts(current => (same(current, next) ? current : next)),
    [],
  );
  const onEscape = useCallback(() => {
    if (readyNow.current && !busyNow()) setOpenKey(undefined);
  }, [busyNow]);
  const onEnded = useCallback((why: FaceEnd, problem?: FaceProblem) => {
    lookStore.markEnded();
    lookStore.turnOff();
    setNotice({ kind: 'ended', why, ...(problem === undefined ? {} : { words: problem.words }) });
  }, []);

  // Deletes what this device keeps of the face: the file, the one before it and the marks. Nothing else held it.
  const remove = useCallback(() => {
    forgetLook();
    setNotice(undefined);
  }, []);
  const settings = targets.find(target => target.key === 'settings');
  // Normal look: the look is off but kept, and a line says so with the way back and the way to delete what is kept.
  const normal = useCallback(() => {
    lookStore.markEnded();
    lookStore.turnOff();
    setNotice({ kind: 'left' });
  }, []);
  // Not known is said as not known: never "nothing needs you" without an answer from Asks.
  // Asks' own number when it is above 0; else only the hook of home/just-asked.ts (the first page's) may say anything about the first minute of
  // a question: "no" = nothing waits, "yes" = the first page's words, "unknown" (or Asks not known) = "?", never "Nothing needs you".
  const asksNumber = snapshot.needsKnown ? snapshot.needsYou : undefined;
  const asked = !(asksNumber !== undefined && asksNumber > 0) && snapshot.justAsked === 'yes';
  const needsYou =
    asksNumber !== undefined && asksNumber > 0
      ? asksNumber
      : asked || asksNumber === undefined || snapshot.justAsked === 'unknown'
        ? undefined
        : 0;

  return (
    <div
      className="fy-face"
      ref={layer}
      data-away={away ? '' : undefined}
      data-asking={asking ? '' : undefined}
      data-visible={visible ? '' : undefined}
    >
      <FaceInert layer={layer} on={(visible && ready) || chatHeld} />
      {barOn ? (
        <ProblemBar
          onNormal={normal}
          onDismiss={() => {
            problemOff.current = true;
            setProblem(false);
          }}
        />
      ) : null}
      <CornerMenu
        title={file.title}
        away={away}
        compact={away || onSettings || modal}
        needsYou={needsYou}
        asked={asked}
        narrow={view.phone}
        onBack={() => setAway(false)}
        onNormal={normal}
        onRemove={remove}
        onSettings={
          settings?.to === undefined
            ? undefined
            : () => {
                setAway(true);
                leave(() => router.navigate(settings.to as string));
              }
        }
        onFind={
          onFind === undefined
            ? undefined
            : () => {
                onFind();
              }
        }
        onNeeds={daemon === undefined ? undefined : () => goTo('home')}
      />
      {/* The feed's panels draw nothing: they only tell the hub what the ferrets and the asks are. */}
      {daemon === undefined ? null : (
        <div hidden aria-hidden="true" data-face-feed="">
          <PanelSlot key={daemon} daemon={daemon} slot="face.feed" props={feedProps} />
        </div>
      )}
      <div
        className="fy-face__stage"
        data-shown={visible && ready ? '' : undefined}
        data-pending={visible && !ready ? '' : undefined}
        data-chat-held={chatHeld ? '' : undefined}
      >
        {world === undefined ? null : (
          <FaceFrame
            file={file}
            world={world}
            paint={paint}
            title={quotedTitle(file.title)}
            shown={visible}
            onReady={onReady}
            onParts={onParts}
            onOpen={onOpen}
            onClose={onClose}
            onGo={onGo}
            onEscape={onEscape}
            onEnded={onEnded}
            onProblem={onProblem}
          />
        )}
        <ChatHole
          boxRef={chat}
          place={chatHeld && shown !== undefined ? { kind: 'whole', key: shown.key } : shown}
          name={chatLine(
            nameOf(snapshot.ferrets, shown, maker),
            tieOf(shown, maker, snapshot.ferrets),
            chatHeld ? (gone ? 'gone' : chatAsk ? 'asks' : 'answered') : undefined,
            held,
          )}
          bounds={view}
          daemon={daemon}
          armed={armed}
          visible={visible || chatHeld}
          onBack={() => {
            if (shown !== undefined) setDismissed(shown.key);
            setShown(undefined);
            setOpenKey(undefined);
          }}
        />
        {dead === 'stage' ? <DeadCover scope="stage" onPress={again} /> : null}
      </div>
    </div>
  );
}

/**
 * A transparent cover of ours while a press must wait. `window`: in the document body above the app's own sheets, for when the face went
 * away or came back; it also swallows Enter and Space. `stage`: over the stage only, for when just the chat moved. Each press that lands
 * on it starts the wait again. The corner and **Normal look** are above both and are never covered (nothing in them approves anything).
 */
function DeadCover({ scope, onPress }: { readonly scope: 'stage' | 'window'; readonly onPress: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const keys = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target instanceof Element && event.target.closest('.fy-face__corner') !== null) return;
      // A blank typed into a field of ours is not a press: it passes.
      if (
        event.key === ' ' &&
        event.target instanceof Element &&
        event.target.matches(
          'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), [contenteditable=""], [contenteditable="true"]',
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      onPress();
    };
    const swallow = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
      onPress();
    };
    if (scope === 'window') {
      window.addEventListener('keydown', keys, true);
      window.addEventListener('keyup', keys, true);
    }
    const cover = box.current;
    const presses = ['pointerdown', 'mousedown', 'touchstart', 'click', 'contextmenu'];
    for (const name of presses) cover?.addEventListener(name, swallow);
    return () => {
      window.removeEventListener('keydown', keys, true);
      window.removeEventListener('keyup', keys, true);
      for (const name of presses) cover?.removeEventListener(name, swallow);
    };
  }, [scope, onPress]);
  const cover = <div ref={box} className="fy-face__cover" data-scope={scope} data-fy-face-cover="" />;
  return scope === 'window' ? createPortal(cover, document.body) : cover;
}

/** The line of ours at the top of the chat: the real name; when the chat asks (the look is gone), who asks; and why a tap did nothing. */
function chatLine(name: string, tie: string, asking: 'asks' | 'gone' | 'answered' | undefined, held: boolean): string {
  const base =
    asking === 'asks'
      ? `The ferret “${name}” asks you something`
      : asking === 'gone'
        ? `“${name}” is not in the list any more`
        : asking === 'answered'
          ? 'Nothing is asked any more. “Back” brings your look again'
          : `${name}${tie}`;
  return held ? `${base} · Not sent yet: send or clear it first.` : base;
}

/** The two names of one ferret: its real name and the number the face knows it by (our own, never the face's words). */
function tieOf(shown: ChatShown, maker: WorldMaker, ferrets: readonly FaceFeedFerret[]): string {
  if (shown === undefined) return '';
  const real = ferrets.find(ferret => ferret.key === shown.key)?.name;
  const number = maker.numberOf(shown.key);
  return real === undefined || oneLine(real, 40) === '' || number === undefined
    ? ''
    : `, Ferret ${number} in your look`;
}

/** OUR line over the real chat: the ferret's real name from the feed, one clean line. It is ours and outside the frame; it never reaches the world. */
function nameOf(ferrets: readonly FaceFeedFerret[], shown: ChatShown, maker: WorldMaker): string {
  if (shown === undefined) return '';
  const real = ferrets.find(ferret => ferret.key === shown.key)?.name;
  const line = real === undefined ? '' : oneLine(real, 40);
  return line === '' ? `Ferret ${maker.numberOf(shown.key) ?? ''}`.trim() : line;
}

/** Keeps the app below out of reach (no Tab, no screen reader) while the face is the screen. */
function FaceInert({ layer, on }: { readonly layer: RefObject<HTMLElement | null>; readonly on: boolean }) {
  useEffect(() => {
    const root = layer.current?.parentElement;
    if (root === undefined || root === null || !on) return;
    const held: HTMLElement[] = [];
    for (const child of Array.from(root.children)) {
      if (!(child instanceof HTMLElement) || child === layer.current || child.inert) continue;
      child.inert = true;
      held.push(child);
    }
    return () => {
      for (const child of held) child.inert = false;
    };
  }, [layer, on]);
  return null;
}

function ChatHole({
  boxRef,
  place,
  daemon,
  armed,
  name,
  bounds,
  visible,
  onBack,
}: {
  readonly boxRef: RefObject<HTMLDivElement | null>;
  readonly place: ChatShown;
  readonly daemon: string | undefined;
  readonly armed: boolean;
  readonly name: string;
  /** The window: a place held while a person types is still kept inside it (a phone turned, the keyboard up). */
  readonly bounds: FaceView;
  readonly visible: boolean;
  readonly onBack: () => void;
}) {
  const usable = useSlotHasUsablePanels(daemon ?? '', 'face.chat');
  const present = daemon !== undefined && usable;
  // A chat that is not armed takes no press, even one a script sends: the capture stops it before any button of the chat hears it.
  const swallow = (event: SyntheticEvent): void => {
    if (armed) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const style =
    place === undefined || place.kind === 'whole'
      ? undefined
      : (() => {
          const inside = clampRect(place.rect, bounds.width, bounds.height, CORNER_ROOM_PX) ?? place.rect;
          // A held place that the window (a phone turned) cut too small to type in is drawn as the whole stage until the typing ends.
          return tooSmall(inside) ? undefined : { left: inside.x, top: inside.y, width: inside.w, height: inside.h };
        })();
  const wholeNow = place !== undefined && (place.kind === 'whole' || style === undefined);
  return (
    <div
      ref={boxRef}
      className="fy-face__chat"
      data-place={place === undefined ? 'none' : wholeNow ? 'whole' : place.kind}
      data-armed={armed ? '' : undefined}
      // Hidden: dead to every press and every key. (Not yet armed is the body's: Back stands outside it, it approves nothing.)
      inert={!visible || place === undefined}
      style={style}
    >
      {place === undefined ? null : (
        <>
          <p className="fy-face__name">{name}</p>
          {wholeNow ? (
            <button type="button" className="fy-face__back" onClick={onBack}>
              Back
            </button>
          ) : null}
          {daemon === undefined ? (
            <p className="fy-face__line">Choose a computer first.</p>
          ) : !present ? (
            <p className="fy-face__line">Conversation is off on this computer.</p>
          ) : (
            // A chat that is not armed takes no press, even one a script sends: the capture stops it before any button of the chat hears it.
            <div
              className="fy-face__chat-body"
              inert={!armed}
              onClickCapture={swallow}
              onKeyDownCapture={swallow}
              onPointerDownCapture={swallow}
              onMouseDownCapture={swallow}
            >
              <PanelSlot daemon={daemon} slot="face.chat" subject={place.key} props={{ ferret: place.key }} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
