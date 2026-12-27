/**
 * THE PAGES OF ONE THING AS A ROW OF TABS: a topic's own page and an item of the agenda draw the same row, so it is learned once. Each page
 * stands by its own name; the ones that do not fit are behind "More", never cut in half and never on a second line, and the page on show is
 * always in the row (`lib/fit-tabs.ts`). Where all the names fit without the space between them, they stand closer
 * together: a menu for the one page left over is a press for nothing. One page alone is no choice: then there is no row at all.
 *
 * Real tabs (WAI-ARIA): one of them is in the Tab order, the arrow keys, Home and End move along the ones in the row. The panel is the
 * caller's: `pageTabId` and `pagePanelId` name the pair.
 */

import { ChevronDown } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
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

export function PageTabs({ base, label, tabs, current, onPick, marker, sideways = false }: PageTabsProps) {
  const row = useRef<HTMLDivElement>(null);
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
  if (tabs.length < 2) return null;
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
      <div aria-label={label} className="kt-page-tabs__list" role="tablist">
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
