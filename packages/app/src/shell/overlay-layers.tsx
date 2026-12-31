/**
 * AN OVERLAY SCREEN (`ScreenDecl.layer: 'overlay'`): the address stays the only truth, and the frame draws two layers from it.
 *
 * - UNDER: the last ordinary page the person was on, kept mounted whatever the address says now, so a chat keeps its scroll place,
 *   its draft, its voice and its terminals while the agenda is open over it. With no such page (a link opened cold, a reload) the
 *   chat of the item's own ferret stands under it, else the machine's home page. So it is too when that chat finds no such ferret (an item of
 *   the machine itself, a ferret that was removed: `useNothingHere`).
 * - OVER: the overlay screen itself, in a panel at the wide width and a sheet over the whole height on a phone. X, Escape and a press
 *   beside the panel close it by taking the history steps back out, so the next Back is the page's own and nothing springs open later.
 *
 * The shell names no plugin: a plugin marks its own screens, and with that plugin off the address is the plain sentence it always was.
 */
import { Menu, X } from 'lucide-react';
import {
  createContext,
  type CSSProperties,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { daemonHomeHref } from '../router/routes.ts';
import type { Route, RouteTable } from '../router/routes.ts';
import { HeldRoute, useRouter } from '../router/router.tsx';
import { useDialogFocus } from '../ui/hooks/use-dialog-focus.ts';
import { useLayoutMode } from '../ui/hooks/use-layout-mode.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import { DeadComputerBar } from './dead-computer.tsx';
import { drawerState } from './drawer-state.ts';
import { stopOf } from './machine-stop.ts';
import { MachineStopPage } from './machine-stop-page.tsx';
import { routeDaemon } from './nav-targets.ts';
import { sideExpand } from './side-expand.ts';
import { PageStripPlace } from './page-strip.tsx';
import { ScreenView } from './views.tsx';

/** The least height (px) the sheet needs under the chat's head to stand over its messages only. */
// A phone of 844 px with its keyboard up leaves about 370 under the chat's head: too little for an item, its answers and its box.
const MIN_OWN_CHAT_ROOM = 420;

/**
 * An item opened over the chat of ITS OWN ferret (same computer): the sheet then covers only the chat's messages and box, below the chat's
 * own head and tabs (version 4's look), instead of the whole page. The chat marks its message area `data-chat-of="<computer>/<ferret>"`.
 *
 * ONE MESSAGE BOX: a chat that keeps the item's box at its own foot marks the box that stands there now (`data-chat-foot="here"`, the other one
 * `"away"`). The sheet then ends above it, and grows and shrinks with it.
 */
const overOwnChat = (under: HeldPage, over: OverlayRoute): boolean => {
  const route = under.route;
  const ferret = over.params.ferret;
  return (
    ferret !== undefined &&
    route.kind === 'screen' &&
    route.daemon === over.daemon &&
    route.screen.id === 'chat' &&
    route.params.ferret === ferret
  );
};

/**
 * THE CHAT THE PAGE UNDER IS (`computer/ferret`), whoever the overlay belongs to: an item of another ferret and the agenda list stand over this
 * chat's COLUMN as well (the owner, 2026-12-26: "the overlay should only overlay the chat segment, not the side panel too"). This is a fact about the
 * PLACE only; `ownChat` (whose chat the item is) stays what it was, for the rights and the box.
 */
const chatUnder = (under: HeldPage): string | null => {
  const route = under.route;
  const ferret = route.kind === 'screen' ? route.params.ferret : undefined;
  return route.kind === 'screen' && route.daemon !== undefined && route.screen.id === 'chat' && ferret !== undefined
    ? `${route.daemon}/${ferret}`
    : null;
};

/** What the entry of such a chat begins with: nobody opened it, it was only put there. */
const COLD_CHAT = 'under-chat:';

/** The chat of the ferret an item is about: what a link opened cold, or a reload, stands over. None for a screen of no ferret, or without a chat. */
const chatOf = (over: OverlayRoute, routes: RouteTable): HeldPage | undefined => {
  const ferret = over.params.ferret;
  if (ferret === undefined) return undefined;
  const href = `${daemonHomeHref(over.daemon)}/ferrets/${encodeURIComponent(ferret)}/chat`;
  const route = routes.parse(href);
  return route.kind === 'screen' && route.screen.id === 'chat'
    ? { route, entryKey: `${COLD_CHAT}${over.daemon}/${ferret}`, href, index: -1 }
    : undefined;
};

/** The screen routes that are drawn over a page. */
export type OverlayRoute = Extract<Route, { readonly kind: 'screen' }> & { readonly daemon: string };

export const overlayOf = (route: Route): OverlayRoute | undefined =>
  route.kind === 'screen' && route.daemon !== undefined && route.screen.layer === 'overlay'
    ? (route as OverlayRoute)
    : undefined;

/** The ordinary page last on screen: where it was, which entry, and the address and trail place to return to. */
export interface HeldPage {
  readonly route: Route;
  readonly entryKey: string;
  readonly href: string;
  readonly index: number;
}

/**
 * The page under an overlay: whatever page was last on screen, on ANY machine (an item of another computer stands over this one's chat); with none, the
 * chat of the item's own ferret, else that machine's home page.
 */
const coldUnder = (over: OverlayRoute, routes: RouteTable): HeldPage => chatOf(over, routes) ?? homeUnder(over);

const homeUnder = (over: OverlayRoute): HeldPage => ({
  route: { kind: 'daemon-home', daemon: over.daemon },
  entryKey: `under:${over.daemon}`,
  href: daemonHomeHref(over.daemon),
  index: -1,
});

/** Told by a page under an overlay that the machine has nothing at its address. */
const NothingHere = createContext<(() => void) | undefined>(undefined);
/**
 * For a page whose machine answers that there is no such thing (a chat of no ferret). Under a link opened cold, where nobody asked for this page, the
 * machine's home page takes its place; a page the person opened stays and says it itself.
 */
export function useNothingHere(nothing: boolean): void {
  const tell = useContext(NothingHere);
  useEffect(() => {
    if (nothing) tell?.();
  }, [nothing, tell]);
}

/** Whether the screen drawn in the overlay brings its own head and close button (the frame then draws none, so there is one X). */
const OwnHead = createContext<((own: boolean) => void) | undefined>(undefined);

/** Called by a screen drawn in an overlay that has its own head row and X: the frame's head gives way, so there is ONE head and ONE X. */
export function useOwnOverlayHead(): void {
  const set = useContext(OwnHead);
  useLayoutEffect(() => {
    set?.(true);
    return () => set?.(false);
  }, [set]);
}

/**
 * THE MENU OF A PHONE'S SHEET: a function that opens the drawer, or `undefined` outside a sheet and on a wide screen (which has its drawer in
 * sight). A sheet covers the page and its title bar, and the bar's Menu button with them; the screen that brings its own head (an item's
 * "...", the Inbox's title line) offers it from there, and the frame's own head draws a button for a sheet with none.
 */
const SheetMenu = createContext<(() => void) | undefined>(undefined);
export const useSheetMenu = (): (() => void) | undefined => useContext(SheetMenu);

/** Closes the overlay it is drawn in (nothing outside one). */
const CloseOverlay = createContext<(() => void) | undefined>(undefined);
/** For a harness that draws an overlay's content without the frame: what close does. */
export const CloseOverlayProvider = CloseOverlay.Provider;
export const useCloseOverlay = (): (() => void) | undefined => useContext(CloseOverlay);

/** The chat (`computer/ferret`) the sheet was opened over when it is an item of that chat's own ferret, null when not, undefined outside a sheet. */
const OwnChat = createContext<string | null | undefined>(undefined);
export const useOverlayOwnChat = (): string | null | undefined => useContext(OwnChat);

/** Whether an overlay stands over the page this is drawn in (false in the overlay itself, and with none open). */
const PageCovered = createContext(false);
/** For a part of the page under an overlay that stays in sight and in use (the message box of a chat under its own ferret's item), and for a harness. */
export const PageCoveredProvider = PageCovered.Provider;
export const OverlayOwnChatProvider = OwnChat.Provider;
/**
 * For what a page shows elsewhere once it is out of sight: under an overlay it stays mounted, but nobody can see or press it. A voice
 * call's controls move to the call bar then, as they do on every other page.
 */
export const usePageCovered = (): boolean => useContext(PageCovered);
/**
 * A PHONE'S HEAD OF THE CHAT UNDER AN ITEM (the Menu button, the ferret's own row, its tabs) is in sight above the sheet, but a press there only closes
 * the item. The sheet claims nothing about the rest of the page there (the message box under it is in use), so the head itself is `inert`: Tab and a
 * screen reader have the item and the box, nothing else. It reads the address alone, so it ends in the very step that takes the item away.
 */
export const useHeadCovered = (): boolean => {
  const covered = usePageCovered();
  const phone = useLayoutMode() === 'drawer';
  return covered && phone;
};

/**
 * What the frame draws as its page: with an overlay on the address, the held page under it (read by everything in it as the route),
 * else the page itself. `held` is the one place the last ordinary page is kept.
 */
export function useLayers(): {
  readonly under: HeldPage;
  readonly over: OverlayRoute | undefined;
  /** The overlay's own history entry (the page under it reads another). */
  readonly overKey: string;
  /**
   * The chat (`computer/ferret`) the sheet was OPENED over when it was an item of that chat's own ferret, else null. Fixed when the
   * sheet opens and kept until it closes: the next item may belong to another ferret, and the sheet must not jump from the messages to
   * the whole page then (it was opened over this chat, and its X leads back there).
   */
  readonly ownChat: string | null;
  /** The chat (`computer/ferret`) the page under is, whoever the overlay belongs to, else null: where the sheet takes only the chat's column. */
  readonly overChat: string | null;
  /** The page under found nothing at its address (`useNothingHere`). */
  readonly nothingUnder: () => void;
} {
  const { route, entryKey, index } = useRouter();
  const { routes } = useShell();
  const held = useRef<HeldPage | undefined>(undefined);
  const over = overlayOf(route);
  if (over === undefined) {
    const href = typeof window === 'undefined' ? '/' : `${window.location.pathname}${window.location.search}`;
    held.current = { route, entryKey, href, index };
  }
  // WHAT AN OVERLAY STANDS OVER is fixed when its history entry first draws: item > card > Back is the same item again, and a card seen between
  // (an ordinary page, held for a moment) is not what closing it gives back. Closing shows what stood there before the Inbox.
  const overs = useRef(new Map<string, HeldPage>());
  // Opened cold there is no such page: the one put there at first stays, whatever item comes next, until the sheet closes.
  const cold = useRef<HeldPage | undefined>(undefined);
  let under: HeldPage;
  if (over === undefined) under = held.current as HeldPage;
  else {
    const known = overs.current.get(entryKey) ?? held.current ?? cold.current ?? coldUnder(over, routes);
    if (held.current === undefined) cold.current = known;
    overs.current.set(entryKey, known);
    under = known;
  }
  const opened = useRef<string | null | undefined>(undefined);
  const [, draw] = useState(0);
  const now = useRef({ over, entryKey, under });
  now.current = { over, entryKey, under };
  const nothingUnder = useCallback((): void => {
    const { over: item, entryKey: entry, under: page } = now.current;
    if (item === undefined || !page.entryKey.startsWith(COLD_CHAT)) return;
    cold.current = homeUnder(item);
    for (const [key, each] of overs.current) if (each === page || key === entry) overs.current.set(key, cold.current);
    opened.current = null;
    draw(turn => turn + 1);
  }, []);
  if (over === undefined) opened.current = undefined;
  else if (opened.current === undefined) {
    opened.current = overOwnChat(under, over) ? `${over.daemon}/${over.params.ferret ?? ''}` : null;
  }
  return {
    under,
    over,
    overKey: entryKey,
    ownChat: opened.current ?? null,
    overChat: over === undefined ? null : chatUnder(under),
    nothingUnder,
  };
}

/**
 * The button of the chat's head at this point that says it works over an open item (`data-over-item`). By its place, not by what the browser finds there:
 * on a phone the covered head is inert, and the browser finds nothing of it.
 */
const buttonOverItemAt = (x: number, y: number): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[data-over-item]')].find(button => {
    const { left, right, top, bottom, width } = button.getBoundingClientRect();
    return width > 0 && x >= left && x <= right && y >= top && y <= bottom;
  });

/** The overlay: closes by going back to the held page, taking the overlay's own history steps out. */
export function OverlayFrame({
  over,
  overKey,
  ownChat,
  overChat,
  under,
  children,
}: {
  readonly over: OverlayRoute;
  readonly overKey: string;
  readonly ownChat: string | null;
  readonly overChat?: string | null;
  readonly under: HeldPage;
  readonly children?: ReactNode;
}) {
  const { index, go, navigate } = useRouter();
  // The chat whose column the sheet takes: the chat of its own ferret as before, else (a wide screen only) the chat the page under is.
  const chatKey = ownChat ?? overChat ?? null;
  const panel = useRef<HTMLDivElement | null>(null);
  const [ownHead, setOwnHead] = useState(false);
  const close = useCallback((): void => {
    const steps = under.index < 0 ? 0 : under.index - index;
    if (steps < 0 && steps >= -8) go(steps);
    else navigate(under.href, { replace: true });
  }, [go, index, navigate, under.href, under.index]);
  // THE LIST KEEPS ITS PLACE across an item and Back: the body's scroll is remembered per history entry (the entry the list had comes back
  // with Back), and put back when that entry is shown again.
  const body = useRef<HTMLDivElement | null>(null);
  const places = useRef(new Map<string, number>());
  const shown = useRef(overKey);
  const remember = useCallback((): void => {
    const element = body.current;
    if (element !== null) places.current.set(shown.current, element.scrollTop);
  }, []);
  useLayoutEffect(() => {
    shown.current = overKey;
    const element = body.current;
    if (element === null) return undefined;
    const place = places.current.get(overKey) ?? 0;
    element.scrollTop = place;
    // The list may still be filling in: once more when the next frame has drawn it.
    const frame = place === 0 ? undefined : requestAnimationFrame(() => (element.scrollTop = place));
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [overKey]);
  // FOCUS GOES INTO THE NEW SCREEN: an item opened from the list takes the list's controls away, and focus would fall to the page.
  // The container (the head's place), never the message box, so a phone's keyboard does not jump up.
  const firstKey = useRef(overKey);
  useLayoutEffect(() => {
    if (overKey === firstKey.current) return;
    const element = panel.current;
    const active = document.activeElement;
    if (element !== null && (active === null || active === document.body || !element.contains(active))) element.focus();
  }, [overKey]);
  // OVER ITS OWN CHAT: the sheet takes the rectangle of the chat's column (from the top of the ferret's page, its head and tabs included, as wide
  // as the messages, down to the foot where the chat's own box stands, which the item's box row then lies over). Measured from the chat, kept up to date.
  const frame = useRef<HTMLDivElement | null>(null);
  // THE SIDE COLUMN EXPANDED over the whole row hides the chat (no width); the item is part of the chat's column, so it goes out of sight WITH it:
  // still mounted (its unsent words and scroll place stay), hidden and inert, no scrim, nothing modal. "Back to size" shows both as they were.
  const [columnHidden, setColumnHidden] = useState(false);
  /** The message box under the sheet is in use while the item is open (one box for both): nothing then claims that the rest is out of reach. */
  const [oneBox, setOneBox] = useState(false);
  // AN ITEM OPENED (or another one, or Back to one) while the panel is expanded takes "expanded" back: the person asked to see it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `overKey` is the trigger (each item the person opens is a new entry), nothing in the body reads it
  useLayoutEffect(() => {
    sideExpand.set(false);
  }, [overKey]);
  const [chatRect, setChatRect] = useState<{
    readonly top: number;
    readonly left: number;
    readonly width: number;
    readonly bottom: number;
  } | null>(null);
  useLayoutEffect(() => {
    const sheet = frame.current;
    if (chatKey === null || sheet === null) {
      setChatRect(null);
      setColumnHidden(false);
      return undefined;
    }
    let watch: ResizeObserver | undefined;
    let feet: MutationObserver | undefined;
    let coming: MutationObserver | undefined;
    let watched: Element | null = null;
    const measure = (): void => {
      const chat = document.querySelector(`[data-chat-of="${chatKey}"]`);
      const columns = sheet.getBoundingClientRect();
      // A chat under a link opened cold is still being read: looked for until it is there.
      if (chat === null && ownChat !== null && coming === undefined && typeof MutationObserver !== 'undefined') {
        coming = new MutationObserver(() => {
          if (document.querySelector(`[data-chat-of="${chatKey}"]`) !== null) measure();
        });
        coming.observe(document.body, { childList: true, subtree: true });
      } else if (chat !== null) {
        coming?.disconnect();
        coming = undefined;
      }
      // An item of ANOTHER ferret and the list take the chat's column on a wide screen only: a phone keeps the whole sheet, as before.
      const phone = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767.98px)').matches;
      if (chat === null || (ownChat === null && phone)) {
        setChatRect(null);
        setColumnHidden(false);
        return;
      }
      if (chat !== watched && typeof ResizeObserver !== 'undefined') {
        watch?.disconnect();
        // THE COLUMN FOLLOWS ITS SIDE PANEL: the chat's own box changes width when the side panel opens, closes or is dragged, and the row it
        // stands in and the columns the sheet lies on change with the window; all three are watched, so the sheet keeps the same frame.
        watch = new ResizeObserver(measure);
        watch.observe(chat);
        watch.observe(sheet);
        const row = chat.closest('.fy-ferret-row');
        if (row !== null) watch.observe(row);
        // Each of its two message boxes, for the one on the screen grows with every line; and which of them that is.
        feet?.disconnect();
        const boxes = ownChat === null ? [] : [...chat.children].filter(child => child.hasAttribute('data-chat-foot'));
        if (boxes.length > 0) feet = new MutationObserver(measure);
        for (const each of boxes) {
          watch.observe(each);
          feet?.observe(each, { attributes: true, attributeFilter: ['data-chat-foot'] });
        }
        watched = chat;
      }
      // The sheet is as wide as the chat's own column (never the side panel beside it), from the top of the chat's own area to its foot.
      const box = chat.getBoundingClientRect();
      // Too little height left under the chat's head (a phone's keyboard is open): the whole sheet again, so the item's X and its box stay in
      // sight. (No layout at all, height 0, is not "too little".)
      // (The room is the chat's own height: the sheet ends at the chat's foot, which on a narrow window is above the side panel below it.)
      const room = box.height;
      // The item's own box at the foot of this chat (two of them, and the item's one is filled): the sheet ends above whichever stands there.
      const boxes = ownChat === null ? [] : [...chat.children].filter(child => child.hasAttribute('data-chat-foot'));
      const foot =
        boxes.length > 1 && boxes.some(each => each.hasAttribute('data-ask-reply'))
          ? boxes.find(each => each.getAttribute('data-chat-foot') === 'here')?.getBoundingClientRect()
          : undefined;
      setOneBox(foot !== undefined);
      const low = room > 0 && room < MIN_OWN_CHAT_ROOM;
      if (low && foot === undefined) {
        setChatRect(null);
        setColumnHidden(false);
        return;
      }
      // No width at all: the chat is not drawn (the side column was given the whole row): the item goes with it, hidden, not over the panel.
      // (With no layout at all, as in a unit test's fake document, the row has no width either: that is not "hidden", the frame is just zero.)
      if (box.width <= 0 && (chat.closest('.fy-ferret-row')?.getBoundingClientRect().width ?? 0) > 0) {
        setChatRect(null);
        setColumnHidden(true);
        return;
      }
      setColumnHidden(false);
      const next = {
        // The sheet covers the ferret's whole column from its top: the chat's head and tabs too (an open item is the item and the message box,
        // nothing else), and ends above the box.
        top: 0,
        left: Math.max(0, Math.round(box.left - columns.left)),
        width: Math.round(box.width),
        bottom: Math.max(0, Math.round(columns.bottom - (foot?.top ?? box.bottom))),
      };
      setChatRect(previous =>
        previous !== null &&
        previous.top === next.top &&
        previous.left === next.left &&
        previous.width === next.width &&
        previous.bottom === next.bottom
          ? previous
          : next,
      );
    };
    measure();
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      watch?.disconnect();
      feet?.disconnect();
      coming?.disconnect();
    };
  }, [chatKey, ownChat]);
  // NOT MODAL over a chat's column on a wide screen: the side panel beside it is in sight and is used while the item stays open, so Tab may leave
  // and come back, nothing claims the rest of the page unreachable, and Escape typed in the side panel (a terminal, vim) is that panel's own.
  // A phone keeps the sheet and its trap as they were.
  const [phoneWidth, setPhoneWidth] = useState(false);
  useLayoutEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(max-width: 767.98px)');
    const read = (): void => setPhoneWidth(query.matches);
    read();
    query.addEventListener('change', read);
    return () => query.removeEventListener('change', read);
  }, []);
  const modal = (chatRect === null && !columnHidden) || (phoneWidth && !oneBox);
  const { onKeyDown } = useDialogFocus(!columnHidden, panel, close, { trap: modal, escapeNotFrom: '.fy-ferret-side' });
  // The overlay is about ITS computer, which may be another one than the page under it (an item of one computer over another's chat).
  // When that one does not answer, the overlay says so itself: a full stop page when nothing of it was ever drawn or it turned this
  // device away, else a thin bar over what it drew. The head and its X stay above both, so the overlay can always be closed.
  const { runtime, viewport } = useShell();
  useRuntimeVersion(runtime);
  const stop = stopOf(runtime, over.daemon);
  const title = over.screen.label;
  const closeAll = useMemo(() => close, [close]);
  // A PHONE'S SHEET COVERS THE PAGE AND ITS TITLE BAR, and the bar's Menu button with them: the sheet draws its own, so the drawer (the places
  // and the ferret list) is one press away from every page, an Inbox that brings its own head included.
  const openMenu = useMemo(() => (viewport === 'phone' ? () => drawerState.setOpen(true) : undefined), [viewport]);
  const menu =
    viewport === 'phone' ? (
      <button
        aria-haspopup="dialog"
        aria-label="Menu"
        className="fy-overlay__menu"
        data-overlay-menu=""
        onClick={() => drawerState.setOpen(true)}
        type="button"
      >
        <Menu aria-hidden="true" size={18} />
      </button>
    ) : null;
  return (
    <OwnHead.Provider value={setOwnHead}>
      <SheetMenu.Provider value={openMenu}>
        <CloseOverlay.Provider value={closeAll}>
          <OwnChat.Provider value={ownChat}>
            <div
              className={chatRect === null ? 'fy-overlay' : 'fy-overlay fy-overlay--over-chat'}
              data-overlay-screen={`${over.screen.plugin}.${over.screen.id}`}
              ref={frame}
              inert={columnHidden}
              style={
                columnHidden
                  ? { visibility: 'hidden' }
                  : chatRect === null
                    ? undefined
                    : ({
                        '--fy-chat-top': `${chatRect.top}px`,
                        '--fy-chat-left': `${chatRect.left}px`,
                        '--fy-chat-width': `${chatRect.width}px`,
                        '--fy-chat-bottom': `${chatRect.bottom}px`,
                      } as CSSProperties)
              }
            >
              <button
                aria-label="Close"
                className="fy-overlay__scrim"
                onClick={event => {
                  // Over a chat's column only: a button of the chat's head that says it works over an item (`data-over-item`: Stop, Resume, the side
                  // panel's own) takes the press, and the item stays; everywhere else the press closes, as before.
                  if (chatRect !== null) {
                    const wanted = buttonOverItemAt(event.clientX, event.clientY);
                    if (wanted !== undefined) {
                      wanted.click();
                      return;
                    }
                  }
                  close();
                }}
                tabIndex={-1}
                type="button"
              />
              <div
                aria-label={title}
                aria-modal={modal ? 'true' : undefined}
                className="fy-overlay__panel"
                onKeyDown={onKeyDown}
                ref={panel}
                role="dialog"
                tabIndex={-1}
              >
                {ownHead ? null : (
                  <div className="fy-overlay__head">
                    {menu}
                    <h2 className="fy-overlay__title">{title}</h2>
                    <button
                      aria-label="Close"
                      className="fy-overlay__close"
                      data-overlay-close=""
                      onClick={close}
                      type="button"
                    >
                      <X aria-hidden="true" size={18} />
                    </button>
                  </div>
                )}
                {/* Drawn BEFORE the body, so a place the item offers itself is the later one; the style puts it at the foot. */}
                <PageStripPlace />
                {/* A row of the panel BEFORE the body (never in it: the item is the body's whole height, so a bar inside would push its message
      box below the edge). Only for ANOTHER computer than the page under: for the same one the status strip says it already. */}
                {stop === undefined && routeDaemon(under.route) !== over.daemon ? (
                  <DeadComputerBar daemon={over.daemon} />
                ) : null}
                <div className="fy-overlay__body" onScroll={remember} ref={body}>
                  {/* The overlay is read as the route it is: its own address and entry, not the page under it. */}
                  {stop === undefined ? (
                    <HeldRoute entryKey={overKey} route={over}>
                      <PageCovered.Provider value={false}>
                        <ScreenView daemon={over.daemon} params={over.params} screen={over.screen} />
                      </PageCovered.Provider>
                    </HeldRoute>
                  ) : (
                    <MachineStopPage daemon={over.daemon} facts={stop} />
                  )}
                </div>
                {children}
              </div>
            </div>
          </OwnChat.Provider>
        </CloseOverlay.Provider>
      </SheetMenu.Provider>
    </OwnHead.Provider>
  );
}

const OpenOver = createContext<{ readonly route: OverlayRoute; readonly entryKey: string } | undefined>(undefined);
/** For a harness that draws the menu beside an open overlay without the frame. */
export const OpenOverProvider = OpenOver.Provider;
/**
 * The overlay screen open over this page, for the menu that marks what is open: `useRouter` answers with the page UNDER the overlay to
 * everything drawn beside it, so a menu that read it alone marked nothing while an item was open.
 */
export const useOverlayRoute = (): Route | undefined => useContext(OpenOver)?.route;
/**
 * The computer the overlay over this page is about (an item of ANOTHER computer stands over this one's page). What asks the person for
 * something on behalf of "the computer on screen" (the passkey prompt, the unlock line) asks for THAT computer while an overlay is open.
 */
export const useOverlayDaemon = (): string | undefined => useContext(OpenOver)?.route.daemon;
/** The overlay's own history entry while one is open over this page (the page's own entry does not change when an item opens over it). */
export const useOverlayEntry = (): string | undefined => useContext(OpenOver)?.entryKey;

/** The held page's route and entry, and the overlay open over it, handed to everything drawn as the page. */
export const UnderPage = ({
  under,
  over,
  overKey,
  nothing,
  children,
}: {
  /** The page found nothing at its address (`useNothingHere`). */
  readonly nothing?: () => void;
  readonly under: HeldPage;
  readonly over: OverlayRoute | undefined;
  readonly overKey: string;
  readonly children: ReactNode;
}) => (
  <HeldRoute entryKey={under.entryKey} route={under.route}>
    <PageCovered.Provider value={over !== undefined}>
      <OpenOver.Provider value={over === undefined ? undefined : { route: over, entryKey: overKey }}>
        <NothingHere.Provider value={nothing}>{children}</NothingHere.Provider>
      </OpenOver.Provider>
    </PageCovered.Provider>
  </HeldRoute>
);
