/**
 * THE SHARED CONTEXT MENU — one primitive, used by two surfaces.
 *
 * Ported from kteam `ui/src/components/ContextMenu.tsx`.
 *
 * The sidebar's session-row actions (right-click / long-press a teammate to
 * Stop, Resume, Migrate…) and the transcript's "Quote a selection" both open
 * THIS menu. It is written once: the two surfaces differ only in what TRIGGERS
 * it (a row press vs. a text selection) and what ITEMS it carries, both passed
 * in as props. Nothing here knows about sessions or quoting.
 *
 * WHAT IT OWES THE READER, and where each piece is:
 *   - POSITIONED ON SCREEN. Opens at the trigger point, but flips and clamps so
 *     it is never off the edge at 360px (clampMenuPosition, pure + tested).
 *   - KEYBOARD. Menu-button ARIA pattern: roving focus, Up/Down/Home/End move,
 *     Enter/Space activate, Escape closes, Tab closes. Focus lands on the first
 *     item on open and returns to the trigger on a keyboard dismiss.
 *   - ESCAPE IS A STACK. Shares the app's escape layers (`use-dialog-focus`) so
 *     a menu opened over a sheet takes Escape without closing the sheet under it.
 *   - DISMISSES on outside pointer, on resize, on a route change (popstate), and
 *     on a scroll the READER drove that moved the trigger — a menu anchored to a
 *     point must not linger once that point moves or the page navigates. It does
 *     NOT dismiss on any scroll: an auto-following transcript scrolls itself the
 *     moment a message lands, and that must not close every open "⋯" menu. So a
 *     scroll of something that does not hold the trigger is ignored (the anchor
 *     did not move), and a scroll that holds it without a wheel / touch / scroll
 *     key / outside press just before it carries the menu along with its trigger
 *     (decideScroll, pure + tested). With no known trigger, any scroll dismisses.
 *   - ABOVE EVERYTHING. The menu and its outside-tap surface are drawn in the browser's TOP LAYER (a manual popover) where the
 *     browser has one, so nothing the page draws over its chat or list (the bar under the list, the message box, a header) can
 *     cover a row: the last waiting message's menu used to open with Cancel under the Agenda button and Copy text under the
 *     box. The element stays where it is in the page (theme, swatches, Escape layers and dialogs read it from there). Without a
 *     popover (an older browser) it is drawn as it always was.
 *   - THE NATIVE MENU IS NOT GLOBALLY SUPPRESSED. The trigger sites decide when
 *     to preventDefault the browser's own contextmenu; this component only draws
 *     the replacement once they ask for it.
 */

import { Check, Search } from 'lucide-react';
import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { isTopEscapeLayer, pushEscapeLayer } from './hooks/use-dialog-focus.ts';
import { coarsePointer } from './lib/coarse-pointer.ts';
import { cn } from './lib/class-names.ts';
import { decideScroll, isReaderDriven, type ScrollPoint } from './lib/context-menu-scroll.ts';

export interface ContextMenuItem {
  readonly key: string;
  readonly label: string;
  /**
   * Compact secondary fact (such as a selected-target count). It stays beside
   * the label so a menu choice communicates its scope before activation.
   */
  readonly detail?: ReactNode;
  /** One quiet line under the label saying what choosing it costs or does; it wraps rather than truncates. */
  readonly hint?: ReactNode;
  readonly icon?: ReactNode;
  readonly onSelect: () => void;
  /** Destructive tone (Stop, Migrate). Colour is reinforcement — the word says it. */
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /**
   * Draw a divider above this item: the line between a list of things (machines) and the acts that
   * follow it. A `role="separator"` is not a `menuitem`, so the roving index never lands on it.
   */
  readonly separatorBefore?: boolean;
  /**
   * A small group label the APP draws above this row (after its divider): "From plugins". It is not a menu item, so the
   * roving index never lands on it.
   */
  readonly heading?: string;
  /**
   * A TOGGLE: when set the row is a `menuitemcheckbox` that says whether it is on (`aria-checked`) and draws a check
   * at its end while on. Unset is a plain `menuitem`, so every existing menu is untouched.
   */
  readonly checked?: boolean;
}

export interface MenuAnchor {
  readonly x: number;
  readonly y: number;
  /** The trigger's right edge: a menu with no room to open rightwards ends there, under its button, and not at `x`. */
  readonly end?: number;
}

export interface MenuSize {
  readonly width: number;
  readonly height: number;
}

export interface MenuViewport {
  readonly width: number;
  readonly height: number;
}

export interface MenuPosition {
  readonly left: number;
  readonly top: number;
}

/**
 * Keep an anchored menu fully on screen.
 *
 * Opens with its top-left at the anchor, but flips LEFT when it would overflow
 * the right edge and UP when it would overflow the bottom (so a press near a
 * corner opens back toward the middle rather than off-screen), then clamps to
 * `margin` from every edge as the final guarantee. A menu larger than the
 * viewport is pinned to the top-left margin rather than pushed off the top.
 * Pure so the placement is asserted without a DOM.
 */
export function clampMenuPosition(
  anchor: MenuAnchor,
  size: MenuSize,
  viewport: MenuViewport,
  margin = 8,
): MenuPosition {
  let left = anchor.x;
  let top = anchor.y;
  if (left + size.width + margin > viewport.width) left = (anchor.end ?? anchor.x) - size.width;
  if (top + size.height + margin > viewport.height) top = anchor.y - size.height;
  const maxLeft = Math.max(margin, viewport.width - size.width - margin);
  const maxTop = Math.max(margin, viewport.height - size.height - margin);
  left = Math.min(Math.max(margin, left), maxLeft);
  top = Math.min(Math.max(margin, top), maxTop);
  return { left, top };
}

/**
 * Move the roving focus index to the next enabled item in `direction`, wrapping
 * at the ends. Returns the same index when every item is disabled. Pure so the
 * arrow-key contract is testable without a DOM.
 */
export function nextEnabledIndex(items: readonly ContextMenuItem[], from: number, direction: 1 | -1): number {
  if (items.length === 0) return from;
  for (let step = 1; step <= items.length; step++) {
    const index = (from + direction * step + items.length * step) % items.length;
    if (!items[index]?.disabled) return index;
  }
  return from;
}

/** First enabled item, or 0 when all are disabled. */
export function firstEnabledIndex(items: readonly ContextMenuItem[]): number {
  const index = items.findIndex(item => !item.disabled);
  return index < 0 ? 0 : index;
}

const SCROLL_KEYS: ReadonlySet<string> = new Set([
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  ' ',
  'Spacebar',
]);

const NO_SHIFT: ScrollPoint = { x: 0, y: 0 };

/** The element the menu is anchored to; the page itself is not an anchor. */
const anchorElement = (element: HTMLElement | null): HTMLElement | null =>
  element && element !== document.body && element !== document.documentElement ? element : null;

const pointOf = (element: HTMLElement): ScrollPoint => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top };
};

export interface ContextMenuProps {
  readonly open: boolean;
  readonly anchor: MenuAnchor;
  readonly items: readonly ContextMenuItem[];
  readonly onClose: () => void;
  readonly ariaLabel: string;
  /** The element that opened the menu; keyboard dismissal returns focus to it. */
  readonly triggerRef?: { current: HTMLElement | null };
  /** Coarse pointer: rows take the 44px touch floor. */
  readonly touch?: boolean;
  /**
   * A type-to-filter field above the rows, named by this label. Typing keeps the rows whose label contains the words (any case)
   * and a group's heading stays with its first remaining row; ArrowDown moves from the field into the rows and Enter takes the
   * first. Absent: no field, and the menu is as it always was.
   */
  readonly filterLabel?: string;
}

/** The rows whose label holds every word of `query`; a heading moves to the first row of its group that is left. */
export function filterMenuItems(items: readonly ContextMenuItem[], query: string): readonly ContextMenuItem[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter(word => word !== '');
  if (words.length === 0) return items;
  const kept: ContextMenuItem[] = [];
  let heading: string | undefined;
  for (const item of items) {
    if (item.heading !== undefined) heading = item.heading;
    const label = item.label.toLowerCase();
    if (!words.every(word => label.includes(word))) continue;
    const { heading: _own, ...rest } = item;
    kept.push({
      ...rest,
      ...(heading === undefined ? {} : { heading }),
      separatorBefore: kept.length > 0 && (heading !== undefined || item.separatorBefore === true),
    });
    heading = undefined;
  }
  return kept;
}

/** Whether this browser has the top layer for a popover: the layer is shown by hand (`showPopover`) and never dismisses itself. */
const hasTopLayer = (): boolean =>
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

/** Whether the browser has this layer in its top layer now (a browser that cannot say has it not). */
function inTopLayer(node: HTMLElement): boolean {
  try {
    return node.matches(':popover-open');
  } catch {
    return false;
  }
}

/**
 * Put the layer of an open menu into the top layer; a layer that is shown already is left alone. A browser that refuses loses the
 * popover mark: a holder with the mark that is not shown is hidden by the browser, without it the menu is drawn in the page, as before.
 */
function showInTopLayer(node: HTMLElement | null): void {
  if (node === null || !hasTopLayer() || !node.hasAttribute('popover') || inTopLayer(node)) return;
  try {
    node.showPopover();
  } catch {
    node.removeAttribute('popover');
  }
}

/** What the top layer's own box looks like: no box at all (the browser gives a popover a margin, an edge, a fill and a size). */
const TOP_LAYER_BOX = {
  position: 'fixed',
  inset: 0,
  width: '100vw',
  height: '100vh',
  margin: 0,
  padding: 0,
  border: 0,
  background: 'transparent',
  overflow: 'visible',
  pointerEvents: 'none',
} as const;

/** The size of what is visible now: the visual viewport when there is one (a keyboard shortens it), else the window. */
function readViewport(): { readonly width: number; readonly height: number } {
  if (typeof window === 'undefined') return { width: 0, height: 0 };
  return {
    width: window.innerWidth,
    height: Math.round(Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight)),
  };
}

export function ContextMenu({
  open,
  anchor,
  items: allItems,
  onClose,
  ariaLabel,
  triggerRef,
  touch,
  filterLabel,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  /** While the reader is typing in the field, focus stays there; a hover or an arrow hands it to the rows. */
  /**
   * A touch screen never has a menu take the focus into its field by itself: that raises the keyboard, the window gets shorter, and
   * the menu was shut by the resize (the + beside "Chat" opened its menu and the keyboard closed it again). The person taps the field.
   */
  const touchScreen = touch === true || coarsePointer();
  const typing = useRef(filterLabel !== undefined && !touchScreen);
  const items = filterLabel === undefined ? allItems : filterMenuItems(allItems, query);
  const [size, setSize] = useState<MenuSize | null>(null);
  /** What the menu is placed in. A keyboard makes it shorter; the menu is placed anew in what is left, it is not closed. */
  const [viewport, setViewport] = useState(readViewport);
  /** The window's width when the menu opened: only another width (a turn of the device) closes it. */
  const openWidth = useRef(0);
  const [active, setActive] = useState(0);
  const layer = useRef<object>({});
  /**
   * True only when the close should hand focus back to the trigger — a keyboard
   * dismiss (Escape/Tab). An item that moves focus itself (Quote → composer) or
   * an outside tap must NOT yank it back.
   */
  const restoreOnClose = useRef(false);
  const restoreTarget = useRef<HTMLElement | null>(null);
  /** Where the trigger sat when the menu opened, and when the reader last wheeled / touched / keyed / pressed. */
  const originRef = useRef<ScrollPoint | null>(null);
  const lastReaderInputAt = useRef<number | null>(null);
  /** How far the trigger has travelled since opening, so the menu travels with it. */
  const [shift, setShift] = useState<ScrollPoint>(NO_SHIFT);

  const close = useCallback(() => {
    onClose();
  }, [onClose]);

  // Global dismissal + Escape stacking, live only while open.
  useEffect(() => {
    if (!open) return;
    const token = layer.current;
    const release = pushEscapeLayer(token);
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (!isTopEscapeLayer(token)) return;
      // Used here: without this the browser also sends its own close request (`use-back-dismiss`) to the list or sheet under the menu.
      event.preventDefault();
      event.stopPropagation();
      restoreOnClose.current = true;
      close();
    };
    const dismiss = () => close();
    // A shorter window is a keyboard coming up: place the menu again. Another width is the device turned: close it.
    const onResize = () => {
      if (window.innerWidth !== openWidth.current) close();
      else setViewport(readViewport());
    };
    const onViewport = () => setViewport(readViewport());
    const insideMenu = (target: EventTarget | null) => target instanceof Node && !!menuRef.current?.contains(target);
    const noteReaderInput = () => {
      lastReaderInputAt.current = Date.now();
    };
    const onScrollKey = (event: globalThis.KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key) && !insideMenu(event.target)) noteReaderInput();
    };
    const onPointerDown = (event: Event) => {
      if (!insideMenu(event.target)) noteReaderInput();
    };
    // Capture, so a scroll in ANY inner scroller (the session list, the
    // transcript) is seen — then decideScroll says whether it moved OUR anchor
    // and whether a reader or the page itself did it.
    const onScroll = (event: Event) => {
      const anchorEl = anchorElement(restoreTarget.current);
      const target = event.target;
      // A scroll aimed at the window or the document is the page scrolling: it holds everything.
      const insideScroller = !(target instanceof Node) || target === document || target.contains(anchorEl);
      const verdict = decideScroll({
        trigger: anchorEl ? { connected: anchorEl.isConnected, insideScroller } : null,
        readerDriven: isReaderDriven(lastReaderInputAt.current, Date.now()),
        origin: originRef.current,
        current: anchorEl?.isConnected ? pointOf(anchorEl) : null,
      });
      if (verdict.kind === 'dismiss') close();
      else if (verdict.kind === 'follow') {
        setShift(current =>
          current.x === verdict.dx && current.y === verdict.dy ? current : { x: verdict.dx, y: verdict.dy },
        );
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keydown', onScrollKey, true);
    window.addEventListener('wheel', noteReaderInput, { capture: true, passive: true });
    window.addEventListener('touchmove', noteReaderInput, { capture: true, passive: true });
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onViewport);
    window.addEventListener('popstate', dismiss);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keydown', onScrollKey, true);
      window.removeEventListener('wheel', noteReaderInput, true);
      window.removeEventListener('touchmove', noteReaderInput, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onViewport);
      window.removeEventListener('popstate', dismiss);
      release();
    };
  }, [open, close]);

  // Capture the opener and pick the first enabled item on each OPENING — where
  // an opening is (open, anchor point), not a render. A caller re-rendering with
  // a fresh `{x, y}` literal or a fresh `items` array must not re-pick the
  // active row, or the arrow keys would be undone under the reader's hands; so
  // the effect is keyed on a value that encodes exactly "which opening is this",
  // and `items` is read through a ref.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const anchorX = anchor.x;
  const anchorY = anchor.y;
  const opening = open ? `${anchorX},${anchorY}` : null;
  useLayoutEffect(() => {
    if (opening === null) return;
    restoreTarget.current = triggerRef?.current ?? (document.activeElement as HTMLElement | null);
    restoreOnClose.current = false;
    const anchorEl = anchorElement(restoreTarget.current);
    originRef.current = anchorEl?.isConnected ? pointOf(anchorEl) : null;
    lastReaderInputAt.current = null;
    setShift(NO_SHIFT);
    setQuery('');
    typing.current = filterLabel !== undefined && !touchScreen;
    openWidth.current = window.innerWidth;
    setViewport(readViewport());
    setActive(firstEnabledIndex(itemsRef.current));
  }, [opening, triggerRef, filterLabel, touchScreen]);

  // Measure after every render, so a menu whose rows changed is re-clamped
  // rather than left at a stale size. Cheap, and the write is idempotent: the
  // previous size object is kept when nothing moved, so this cannot loop.
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!open || !element) return;
    const next = { width: element.offsetWidth, height: element.offsetHeight };
    setSize(current => (current?.width === next.width && current.height === next.height ? current : next));
  });

  // The clamp itself is derived, not stored: position is a pure function of the
  // anchor, the measured size and the viewport, and deriving it during render is
  // what guarantees it is right in the same commit that paints the menu.
  const position =
    open && size && typeof window !== 'undefined'
      ? clampMenuPosition({ x: anchorX + shift.x, y: anchorY + shift.y }, size, viewport)
      : null;
  const positioned = position !== null;

  // WHERE A FIXED BOX REALLY LANDS. `position: fixed` is relative to the viewport only while no ancestor is transformed,
  // 'will-change: transform', filtered or contained; otherwise that ancestor is the containing block and the same
  // left/top land offset by its own position. The Inbox's swipe-deck card is one, so the quote menu opened far to the
  // right of the click or off screen (#B152). So read where the menu actually sits against where it was put, and
  // shift by the difference: the menu then opens at the viewport point it clamped to, whatever it is inside of.
  const [frame, setFrame] = useState<ScrollPoint>(NO_SHIFT);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure whenever the placed point changes, and while scroll-follow keeps moving the containing block after the clamp has stopped moving the point
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!open || !element || position === null) return;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const next = {
      x: Math.round(rect.left - (Number.parseFloat(element.style.left) || 0)),
      y: Math.round(rect.top - (Number.parseFloat(element.style.top) || 0)),
    };
    setFrame(current => (current.x === next.x && current.y === next.y ? current : next));
  }, [open, position?.left, position?.top, shift.x, shift.y]);

  // Move DOM focus to the active item once it is on screen (positioned). Keyed
  // on the boolean rather than on the derived object, which is new every render.
  useEffect(() => {
    if (!open || !positioned) return;
    if (typing.current) {
      filterRef.current?.focus();
      return;
    }
    const nodes = menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]');
    nodes?.[active]?.focus();
  }, [open, positioned, active]);

  // Return focus to the trigger on a keyboard dismiss only.
  useEffect(() => {
    if (open) return;
    if (!restoreOnClose.current) return;
    restoreOnClose.current = false;
    const target = restoreTarget.current;
    restoreTarget.current = null;
    if (target && typeof target.focus === 'function' && document.contains(target)) target.focus();
  }, [open]);

  // Open, the layer goes into the top layer in the same commit that draws it, so it is never seen below the page.
  const topLayer = hasTopLayer();
  const layerNode = useRef<HTMLDivElement | null>(null);
  const layerRef = useCallback((node: HTMLDivElement | null) => {
    layerNode.current = node;
    showInTopLayer(node);
  }, []);
  // The ref runs once. If React moves the holder while the menu is open (a waiting line changes its place) the browser takes the
  // layer out of the top layer by itself; after every render it is put back. A layer that is shown is not touched.
  useLayoutEffect(() => {
    if (open) showInTopLayer(layerNode.current);
  });

  if (!open) return null;

  const activate = (item: ContextMenuItem) => {
    if (item.disabled) return;
    // The action decides where focus goes next (a sheet, the composer), so a
    // pointer/keyboard activation does not restore to the trigger.
    restoreOnClose.current = false;
    close();
    item.onSelect();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target === filterRef.current) {
      // In the field a space or a Home is a letter; only the arrows, Enter and Tab are the menu's.
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        typing.current = false;
        setActive(
          event.key === 'ArrowDown' ? firstEnabledIndex(items) : nextEnabledIndex(items, firstEnabledIndex(items), -1),
        );
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const first = items.find(item => !item.disabled);
        if (first) activate(first);
      } else if (event.key === 'Tab') {
        event.preventDefault();
        restoreOnClose.current = true;
        close();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActive(index => nextEnabledIndex(items, index, 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActive(index => nextEnabledIndex(items, index, -1));
        break;
      case 'Home':
        event.preventDefault();
        setActive(firstEnabledIndex(items));
        break;
      case 'End':
        event.preventDefault();
        setActive(nextEnabledIndex(items, firstEnabledIndex(items), -1));
        break;
      case 'Tab':
        // A menu does not trap Tab; it closes and lets focus move on.
        event.preventDefault();
        restoreOnClose.current = true;
        close();
        break;
      case 'Enter':
      case ' ':
      case 'Spacebar': {
        event.preventDefault();
        const item = items[active];
        if (item) activate(item);
        break;
      }
      default:
        break;
    }
  };

  return (
    <div
      ref={layerRef}
      data-context-menu-layer=""
      {...(topLayer ? { popover: 'manual' as const, style: TOP_LAYER_BOX } : { className: 'contents' })}
    >
      {/*
        Outside-dismiss surface. A real button so a tap or a keyboard activation
        both close, and a reader meets something named. It does NOT restore
        focus to the trigger (an outside tap is not a keyboard dismiss).
      */}
      <button
        type="button"
        aria-label="Close menu"
        data-context-menu-dismiss=""
        tabIndex={-1}
        onPointerDown={() => close()}
        onContextMenu={event => {
          event.preventDefault();
          close();
        }}
        style={
          frame.x === 0 && frame.y === 0
            ? undefined
            : { left: -frame.x, top: -frame.y, right: 'auto', bottom: 'auto', width: '100vw', height: '100vh' }
        }
        className="pointer-events-auto fixed inset-0 z-50 cursor-default"
      />
      <div
        ref={menuRef}
        role="menu"
        data-context-menu=""
        aria-label={ariaLabel}
        aria-orientation="vertical"
        onKeyDown={onKeyDown}
        style={{
          left: (position?.left ?? anchor.x) - frame.x,
          top: (position?.top ?? anchor.y) - frame.y,
          visibility: positioned ? 'visible' : 'hidden',
          // A long menu (every panel of a ferret) scrolls inside itself rather than running off a phone's screen, and takes the room
          // below its trigger (never less than half the screen) instead of flipping up over the button that opened it.
          maxHeight: `min(calc(100dvh - 16px), max(50dvh, calc(100dvh - ${Math.round(anchorY)}px - 16px)))`,
        }}
        className="kt-popover pointer-events-auto fixed z-50 min-w-[196px] max-w-[min(280px,calc(100vw-16px))] overflow-y-auto overflow-x-hidden p-1 font-ui"
      >
        {filterLabel === undefined ? null : (
          <div className="sticky top-0 z-10 -mx-1 -mt-1 mb-1 flex items-center gap-1 border-b border-border-soft bg-surface px-2">
            <Search aria-hidden="true" className="shrink-0 text-muted" size={14} />
            <input
              ref={filterRef}
              type="text"
              aria-label={filterLabel}
              autoComplete="off"
              className="min-h-[var(--target-min)] min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-muted"
              data-menu-filter=""
              placeholder={filterLabel}
              value={query}
              // Tapping the field is the person's choice to type: from then on the focus stays in it, as with a keyboard.
              onFocus={() => {
                typing.current = true;
              }}
              onChange={event => {
                typing.current = true;
                setQuery(event.target.value);
                setActive(0);
              }}
            />
          </div>
        )}
        {items.map((item, index) => (
          <Fragment key={item.key}>
            {item.separatorBefore ? <hr className="kt-menu-sep" data-menu-separator="" /> : null}
            {item.heading === undefined ? null : (
              <div
                role="presentation"
                className="px-2 pb-0.5 pt-1 text-meta font-semibold uppercase tracking-wide text-muted"
                data-menu-heading=""
              >
                {item.heading}
              </div>
            )}
            {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-checked is set only on the menuitemcheckbox role below */}
            <button
              type="button"
              role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={item.checked}
              data-menu-key={item.key}
              data-danger={item.danger ? '' : undefined}
              tabIndex={index === active ? 0 : -1}
              disabled={item.disabled}
              onClick={() => activate(item)}
              onPointerEnter={() => {
                if (item.disabled) return;
                typing.current = false;
                setActive(index);
              }}
              className={cn(
                'kt-menu-item text-ui',
                touch && '[--menu-item-h:44px]',
                (!touch || item.hint) && '[--menu-item-py:4px]',
                // The ink is EXCLUSIVE, not layered. kteam wrote this as
                // `text-fg-soft` plus `text-err` on a danger row, and which one
                // wins is decided by the order Tailwind emits the two utilities,
                // not by the order they appear here — in this repo's build
                // `.text-fg-soft` is emitted last, so Stop and Migrate rendered
                // in the same ink as Resume and the destructive tone was silently
                // lost. Verified in the harness screenshot at both viewports.
                // (the danger ink and the disabled state are the row class's own, from `data-danger` / `disabled`)
              )}
            >
              {item.icon && <span className="shrink-0">{item.icon}</span>}
              {item.hint ? (
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.label}</span>
                  <span className="block text-meta font-normal leading-snug text-muted" data-menu-hint="">
                    {item.hint}
                  </span>
                </span>
              ) : (
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
              )}
              {item.detail && <span className="mono shrink-0 text-meta text-muted">{item.detail}</span>}
              {item.checked ? <Check aria-hidden="true" className="shrink-0" data-menu-check="" size={14} /> : null}
            </button>
          </Fragment>
        ))}
      </div>
    </div>
  );
}
