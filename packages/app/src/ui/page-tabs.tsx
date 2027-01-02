/**
 * THE PAGES OF ONE THING AS A ROW OF TABS: a topic's own page and an item of the agenda draw the same row, so it is learned once. Each page
 * stands by its own name; the ones that do not fit are behind "More", never cut in half and never on a second line, and the page on show is
 * always in the row (`lib/fit-tabs.ts`). Where all the names fit without the space between them, they stand closer
 * together: a menu for the one page left over is a press for nothing. One page alone is no choice: then there is no row at all.
 *
 * A row that scrolls sideways (`sideways`) is moved by the wheel, by a drag of the mouse and by an arrow at each end that is there only while more
 * tabs wait beyond that end; the tab on show is always scrolled into sight, and no name is ever cut with dots.
 *
 * Real tabs (WAI-ARIA): one of them is in the Tab order, the arrow keys, Home and End move along the ones in the row. The panel is the
 * caller's: `pageTabId` and `pagePanelId` name the pair.
 */

import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { arrowScrollBy, scrollEdges, wheelScrollDelta } from '../shell/tab-row-scroll.ts';
import { ContextMenu, type MenuAnchor } from './context-menu.tsx';
import { fitTabs } from './lib/fit-tabs.ts';

export interface PageTabSpec {
  readonly key: string;
  readonly title: string;
  /** Before the name: what kind of page it is, where a row holds two kinds (a topic's page inside an item). */
  readonly mark?: ReactNode;
  /** After the name: a count to see without opening the page. */
  readonly badge?: ReactNode;
  /** What a screen reader says for the tab, where the name alone is not enough ('Plan, 3 pages, open: Costs'). Absent: the name. */
  readonly spoken?: string;
}

export interface PageTabsProps {
  /** What the ids of the tabs and of the panel start with; one row's own on the page. */
  readonly base: string;
  /** What the row is, for a screen reader. */
  readonly label: string;
  readonly tabs: readonly PageTabSpec[];
  readonly current: string;
  /** `how` is 'key' when an arrow key or Home/End moved along the tabs, 'press' for a press: a caller may open something only on a press. */
  readonly onPick: (key: string, how?: 'press' | 'key') => void;
  /** The `data-*` attribute that names each tab, e.g. `data-item-tab`. */
  readonly marker: `data-${string}`;
  /** Every tab stands in the row and the row scrolls sideways, the last one cut off when it does not fit: no "More" hides a page behind one press more. */
  readonly sideways?: boolean;
}

export const pageTabId = (base: string, key: string): string => `${base}-tab-${key}`;
export const pagePanelId = (base: string): string => `${base}-panel`;

interface Measured {
  readonly room: number;
  readonly gap: number;
  readonly more: number;
  readonly widths: ReadonlyMap<string, number>;
}
const UNMEASURED: Measured = { room: 0, gap: 0, more: 0, widths: new Map() };
const same = (a: Measured, b: Measured): boolean =>
  a.room === b.room &&
  a.gap === b.gap &&
  a.more === b.more &&
  a.widths.size === b.widths.size &&
  [...a.widths].every(([key, width]) => b.widths.get(key) === width);

const stepOf = (key: string, at: number, count: number): number | undefined =>
  ({ ArrowRight: (at + 1) % count, ArrowLeft: (at - 1 + count) % count, Home: 0, End: count - 1 })[key];

const MoreWords = () => (
  <>
    More
    <ChevronDown aria-hidden="true" size={16} />
  </>
);

/** An arrow lies over this much of the strip's end (44 px with a finger, 32 with a mouse) while more tabs wait beyond it. */
const ARROW_PX = 44;
/** The tab stands whole in the strip, and under no arrow. */
const wholeIn = (strip: HTMLElement, tab: HTMLElement): boolean => {
  const [box, at, over] = [strip.getBoundingClientRect(), tab.getBoundingClientRect(), scrollEdges(strip)];
  return at.left >= box.left + (over.start ? ARROW_PX : 0) - 1 && at.right <= box.right - (over.end ? ARROW_PX : 0) + 1;
};
/** Slides the strip alone (scrollIntoView would move every box around it, the sheet too) until the tab stands in it with room for an arrow at each end; at the strip's own ends there is no more to slide and no arrow. */
const slideTo = (strip: HTMLElement, tab: HTMLElement): void => {
  const [box, at] = [strip.getBoundingClientRect(), tab.getBoundingClientRect()];
  strip.scrollLeft +=
    at.left < box.left + ARROW_PX
      ? at.left - box.left - ARROW_PX
      : at.right > box.right - ARROW_PX
        ? Math.min(at.right - box.right + ARROW_PX, at.left - box.left - ARROW_PX)
        : 0;
};

/** A drag shorter than this is still a press on a tab. */
const DRAG_PX = 4;

export function PageTabs({ base, label, tabs, current, onPick, marker, sideways = false }: PageTabsProps) {
  const row = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [beyond, setBeyond] = useState<{ readonly start: boolean; readonly end: boolean }>({
    start: false,
    end: false,
  });
  const drag = useRef<{ readonly x: number; readonly left: number; moved: boolean } | null>(null);
  /** The tab on show stood whole in the strip when a person last moved it, and how wide the strip was then: a smaller strip may cut it, a person may slide it away. */
  const stood = useRef<{ inSight: boolean; width: number }>({ inSight: true, width: 0 });
  const ruler = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState(UNMEASURED);
  const [menu, setMenu] = useState<MenuAnchor>();
  // The ruler holds every name as the row would draw it, so a width is known for a tab that is not in the row, in any font and at any zoom.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another list of tabs (or a longer name) is what has to be measured again
  useLayoutEffect(() => {
    const [box, names] = [row.current, ruler.current];
    if (box === null || names === null) return;
    const measure = (): void => {
      const cells = [...names.children] as HTMLElement[];
      const more = cells.pop()?.offsetWidth ?? 0;
      const gap = Number.parseFloat(getComputedStyle(names).columnGap) || 0;
      const widths = new Map(cells.map(cell => [cell.dataset.width ?? '', cell.offsetWidth]));
      const next = { room: box.clientWidth === 0 ? 0 : box.clientWidth - more - gap, gap, more, widths };
      setSize(held => (same(held, next) ? held : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const each of [box, ...names.children]) observer.observe(each);
    return () => observer.disconnect();
  }, [tabs]);
  // SIDEWAYS: which ends have more tabs beyond them (the arrows are drawn only then), the wheel moves the row, and the tab on show is in sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row is looked at again when its tabs change
  useEffect(() => {
    const strip = list.current;
    if (!sideways || strip === null) return undefined;
    const shown = (): HTMLElement | null => document.getElementById(pageTabId(base, current));
    const look = (): void => {
      // A row that is hidden has no ends: its arrows stay, so it comes back as it was.
      if (strip.clientWidth === 0) return;
      const { start, end } = scrollEdges(strip);
      setBeyond(was => (was.start === start && was.end === end ? was : { start, end }));
    };
    const moved = (): void => {
      if (strip.clientWidth === 0) return;
      const tab = shown();
      // Only a strip as wide as it was: what a new width cut off, no person slid away.
      if (tab !== null && strip.clientWidth === stood.current.width) stood.current.inSight = wholeIn(strip, tab);
      look();
    };
    // Another width (a button that comes, a window that is turned, the row after full screen): the tab that stood in sight stays in sight.
    const resized = (): void => {
      // Kept while it is hidden too: a browser that brings the row back at its beginning may tell of that slide before it tells of the size.
      stood.current.width = strip.clientWidth;
      if (strip.clientWidth === 0) return;
      const tab = shown();
      if (tab !== null && stood.current.inSight && !wholeIn(strip, tab)) slideTo(strip, tab);
      look();
    };
    // The shell's own rule: a row with nothing to scroll, or already at the end the wheel pushes toward, leaves the wheel to the page.
    const wheel = (event: WheelEvent): void => {
      const by = wheelScrollDelta(event, strip);
      if (by === null) return;
      event.preventDefault();
      strip.scrollLeft += by;
    };
    look();
    strip.addEventListener('scroll', moved, { passive: true });
    strip.addEventListener('wheel', wheel, { passive: false });
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resized);
    watch?.observe(strip);
    return () => {
      strip.removeEventListener('scroll', moved);
      strip.removeEventListener('wheel', wheel);
      watch?.disconnect();
    };
  }, [sideways, tabs, base, current]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row moves when the tab on show changes
  useEffect(() => {
    if (!sideways) return;
    const strip = list.current;
    const element = document.getElementById(pageTabId(base, current));
    if (strip === null || element === null) return;
    slideTo(strip, element);
    stood.current.inSight = true;
  }, [sideways, base, current, tabs.length]);
  if (tabs.length < 2) return null;
  const scrollBy = (direction: 1 | -1): void => {
    const strip = list.current;
    if (strip !== null) strip.scrollBy({ left: arrowScrollBy(direction, strip.clientWidth), behavior: 'smooth' });
  };
  const dragStart = (event: PointerEvent<HTMLDivElement>): void => {
    const strip = list.current;
    if (!sideways || strip === null || event.pointerType !== 'mouse' || event.button !== 0) return;
    drag.current = { x: event.clientX, left: strip.scrollLeft, moved: false };
  };
  const dragMove = (event: PointerEvent<HTMLDivElement>): void => {
    const [strip, held] = [list.current, drag.current];
    if (strip === null || held === null) return;
    // A button let go of OUTSIDE the row never says so here: a move with no button down ends the drag.
    if (event.buttons === 0) {
      drag.current = null;
      return;
    }
    const by = event.clientX - held.x;
    if (!held.moved && Math.abs(by) < DRAG_PX) return;
    held.moved = true;
    strip.scrollLeft = held.left - by;
  };
  const dragEnd = (): void => {
    const held = drag.current;
    // The press that ends a drag is no press on the tab under the mouse: it is let go of after the click that follows.
    if (held?.moved) window.setTimeout(() => (drag.current = null), 0);
    else drag.current = null;
  };
  const fit = sideways ? { shown: tabs, hidden: [] } : fitTabs(tabs, size.widths, current, size);
  const names = [...size.widths.values()].reduce((sum, width) => sum + width, 0);
  const close = !sideways && fit.hidden.length > 0 && names <= size.room + size.gap + size.more;
  const { shown, hidden } = close ? { shown: tabs, hidden: [] } : fit;
  const move = (event: KeyboardEvent<HTMLButtonElement>, at: number): void => {
    const to = stepOf(event.key, at, shown.length);
    const next = to === undefined ? undefined : shown[to];
    if (next === undefined) return;
    event.preventDefault();
    onPick(next.key, 'key');
    document.getElementById(pageTabId(base, next.key))?.focus();
  };
  const openMenu = (): void => {
    const at = trigger.current?.getBoundingClientRect();
    setMenu({ x: at?.left ?? 0, y: (at?.bottom ?? 0) + 4, end: at?.right ?? 0 });
  };
  return (
    <div
      className="kt-page-tabs"
      data-close={close ? '' : undefined}
      data-sideways={sideways ? '' : undefined}
      ref={row}
    >
      {sideways && beyond.start ? (
        <button
          aria-label="Earlier tabs"
          className="kt-page-tabs__arrow"
          data-page-tabs-arrow="start"
          onClick={() => scrollBy(-1)}
          tabIndex={-1}
          type="button"
        >
          <ChevronLeft aria-hidden="true" size={16} />
        </button>
      ) : null}
      <div
        aria-label={label}
        className="kt-page-tabs__list"
        onClickCapture={event => {
          if (drag.current?.moved) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onPointerCancel={dragEnd}
        onPointerDown={dragStart}
        onPointerMove={dragMove}
        onPointerUp={dragEnd}
        ref={list}
        role="tablist"
      >
        {shown.map((tab, at) => (
          <button
            aria-controls={pagePanelId(base)}
            aria-label={tab.spoken}
            aria-selected={tab.key === current}
            className="kt-page-tab"
            id={pageTabId(base, tab.key)}
            key={tab.key}
            onClick={() => onPick(tab.key, 'press')}
            onKeyDown={event => move(event, at)}
            role="tab"
            tabIndex={tab.key === current ? 0 : -1}
            type="button"
            {...{ [marker]: tab.key }}
          >
            {tab.mark}
            <span className="kt-page-tab__name">{tab.title}</span>
            {tab.badge}
          </button>
        ))}
      </div>
      {sideways && beyond.end ? (
        <button
          aria-label="Later tabs"
          className="kt-page-tabs__arrow"
          data-page-tabs-arrow="end"
          onClick={() => scrollBy(1)}
          tabIndex={-1}
          type="button"
        >
          <ChevronRight aria-hidden="true" size={16} />
        </button>
      ) : null}
      {hidden.length === 0 ? null : (
        <button
          aria-expanded={menu !== undefined}
          aria-haspopup="menu"
          className="kt-page-tab"
          data-page-tabs-more=""
          onClick={openMenu}
          ref={trigger}
          type="button"
        >
          <MoreWords />
        </button>
      )}
      <ContextMenu
        anchor={menu ?? { x: 0, y: 0 }}
        ariaLabel={`More: ${label}`}
        items={hidden.map(tab => ({
          key: tab.key,
          label: tab.title,
          icon: tab.mark,
          detail: tab.badge,
          onSelect: () => onPick(tab.key),
        }))}
        onClose={() => setMenu(undefined)}
        open={menu !== undefined && hidden.length > 0}
        touch
        triggerRef={trigger}
      />
      <div aria-hidden="true" className="kt-page-tabs__ruler" inert ref={ruler}>
        {tabs.map(tab => (
          <span className="kt-page-tab" data-width={tab.key} key={tab.key}>
            {tab.mark}
            <span className="kt-page-tab__name">{tab.title}</span>
            {tab.badge}
          </span>
        ))}
        <span className="kt-page-tab">
          <MoreWords />
        </span>
      </div>
    </div>
  );
}
