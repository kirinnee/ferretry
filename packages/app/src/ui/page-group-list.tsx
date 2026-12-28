/**
 * THE SMALL LIST UNDER A GROUP'S TAB ("Plan" with pages below it): the group's own page first, then its pages, the open one ticked. It stands
 * under the tab (never a sheet that covers the page), and ONE press away closes it: a press beside it (which does nothing else on the page),
 * Escape, or beginning to scroll. A choice opens the page and closes the list. Words and tokens only; at most eight rows high, then it scrolls
 * in itself.
 */
import type { GroupableTab, TabGroup } from '@ferretry/core-asks/contract/v2';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isTopEscapeLayer, pushEscapeLayer } from './hooks/use-dialog-focus.ts';

type Group<T extends GroupableTab> = Extract<TabGroup<T>, { readonly kind: 'group' }>;

/**
 * The rows of the list: the group's own page first, by the group's name, then the pages below by the part after the slash.
 * Read from the group itself: a VALUE taken from the Asks contract here would load that whole contract with every shared UI part
 * (the dev server does not cut it down, and a browser cannot load it).
 */
const rowsOf = <T extends GroupableTab>(group: Group<T>): readonly { readonly id: string; readonly name: string }[] => [
  ...(group.own === undefined ? [] : [{ id: group.own.id, name: group.name }]),
  ...group.pages.map(page => ({ id: page.tab.id, name: page.name })),
];

/** Where the list stands: its left edge, and either its top (under the tab) or its bottom (above it), and the height it may take. */
type Place =
  | { readonly left: number; readonly top: number; readonly bottom?: undefined; readonly maxHeight?: number }
  | { readonly left: number; readonly bottom: number; readonly top?: undefined; readonly maxHeight?: number };

const EDGE = 12;
const MAX_HEIGHT = 352;
const MIN_HEIGHT = 88;

/** The foot of the nearest ancestor that scrolls (the page the tab is on); the window's foot when none does. */
function scrollerBottom(from: HTMLElement): number {
  for (let node = from.parentElement; node !== null; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node.getBoundingClientRect().bottom;
  }
  return window.innerHeight;
}

export function PageGroupList<T extends GroupableTab>({
  group,
  openId,
  anchorId,
  onChoose,
  onClose,
}: {
  readonly group: Group<T>;
  /** The page that is open now, if it is one of the group. */
  readonly openId: string | undefined;
  /** The id of the tab the list hangs under: looked up here, once the tab is in the page (a tab behind "More" is drawn a moment later). */
  readonly anchorId: string | undefined;
  readonly onChoose: (id: string) => void;
  readonly onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // The list is one layer of Escape, like the other small windows: only the top layer answers the key.
  const layer = useRef<object>({});
  useEffect(() => pushEscapeLayer(layer.current), []);
  const [place, setPlace] = useState<Place>({ left: 0, top: 0 });
  // Under the tab, its left edge, pushed in when it would leave the page. The tab is looked up HERE: while the page is drawn a tab that
  // stands behind "More" is not in it yet, so it is asked for again on the next frames until it is.
  useLayoutEffect(() => {
    let frame = 0;
    let tries = 0;
    const put = (): void => {
      const at = anchorId === undefined ? null : document.getElementById(anchorId);
      if (at === null) {
        tries += 1;
        if (tries < 8) frame = requestAnimationFrame(put);
        return;
      }
      const width = box.current?.offsetWidth ?? 220;
      const edge = at.getBoundingClientRect();
      const left = Math.max(8, Math.min(edge.left, window.innerWidth - width - 8));
      // Room below is what the tab's own scrolling page shows below it: the answer buttons under that page cover anything drawn beyond it.
      const below = Math.min(window.innerHeight, scrollerBottom(at)) - edge.bottom - EDGE;
      const above = edge.top - EDGE;
      const want = Math.min(box.current?.scrollHeight ?? 0, MAX_HEIGHT, window.innerHeight * 0.6);
      // Under the tab while it fits there; above it when it does not and there is more room above; scrolling in itself either way.
      const up = below < want && above > below;
      const room = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, window.innerHeight * 0.6, up ? above : below));
      setPlace(
        up
          ? { left, bottom: window.innerHeight - edge.top + 6, maxHeight: room }
          : { left, top: edge.bottom + 6, maxHeight: room },
      );
    };
    put();
    return () => cancelAnimationFrame(frame);
  }, [anchorId]);
  useEffect(() => {
    // Heard in the CAPTURE phase and kept: the page the list stands on (an item) closes itself on Escape, so a key that went on would close
    // the item with the list. The first Escape closes the list and puts the focus back on the tab; the second one is the page's.
    const keys = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !isTopEscapeLayer(layer.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      // The focus goes back to the tab it came from, not lost with the list.
      if (anchorId !== undefined) document.getElementById(anchorId)?.focus();
    };
    // Beginning to scroll the page closes it (a touch that moves, the wheel, a scroll of the page).
    // A scroll or a slide INSIDE the list is the list's own (a long group is reached by it): only the page beside it closes it.
    const away = (event: Event): void => {
      if (event.target instanceof Node && box.current?.contains(event.target)) return;
      onClose();
    };
    document.addEventListener('keydown', keys, true);
    window.addEventListener('scroll', away, { passive: true, capture: true });
    window.addEventListener('touchmove', away, { passive: true });
    return () => {
      document.removeEventListener('keydown', keys, true);
      window.removeEventListener('scroll', away, { capture: true });
      window.removeEventListener('touchmove', away);
    };
  }, [onClose, anchorId]);
  useEffect(() => {
    // The open page first, else the first row.
    (
      box.current?.querySelector<HTMLElement>('[aria-current="true"]') ??
      box.current?.querySelector<HTMLElement>('button')
    )?.focus();
  }, []);
  return (
    <>
      {/* A press beside the list closes it and lands on nothing below. */}
      <div aria-hidden="true" className="kt-page-group__beside" data-pagelist-beside="" onClick={onClose} />
      <div
        aria-label={`Pages of ${group.name}`}
        className="kt-page-group"
        data-pagelist={group.name}
        ref={box}
        role="menu"
        style={place}
      >
        {rowsOf(group).map(row => (
          <button
            aria-current={row.id === openId ? 'true' : undefined}
            className="kt-page-group__row"
            data-pagelist-page={row.id}
            key={row.id}
            onClick={() => onChoose(row.id)}
            role="menuitem"
            type="button"
          >
            <span aria-hidden="true" className="kt-page-group__tick">
              {row.id === openId ? '✓' : ''}
            </span>
            <span className="kt-page-group__name">{row.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** The small arrow after a group's tab name: the tab has a list of pages under it. Drawn, never spoken (the tab's own words say it). */
export function GroupArrow() {
  return (
    <span aria-hidden="true" className="kt-page-tab__arrow">
      <svg aria-hidden="true" focusable="false" height="14" role="presentation" viewBox="0 0 16 16" width="14">
        <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
      </svg>
    </span>
  );
}
