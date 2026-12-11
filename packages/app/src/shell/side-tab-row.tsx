/**
 * THE SIDE COLUMN'S ONE ROW OF TABS, filed under named groups (Live, Work, Setup, Stats: `groupTabs`).
 *
 * Thirteen tabs in a plain row read as a jumble, so each group has a small label and a thin line before it. The row is ONE
 * line that scrolls sideways, never wraps, and hides no tab behind a menu: a soft fade on an edge says "more this way", and
 * the tab on show is scrolled into view. "+" (New terminal, New browser, Open file) stays at the row's end, outside the
 * scroll, because it is an act and not a tab. A real WAI-ARIA tablist (roving tabindex; arrows move focus AND selection,
 * Home/End jump). The words, the groups and the order are `ferret-workspace-model.ts`'s; this draws them and knows no panel.
 */

import { Plus } from 'lucide-react';
import { type KeyboardEvent, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '../ui/context-menu.tsx';
import { useInputModality } from '../ui/hooks/use-input-modality.ts';
import { cn } from '../ui/lib/class-names.ts';
import { groupTabs, type NewTabChoice, nextTab, type PhoneTab } from './ferret-workspace-model.ts';
import { CHIP_CLASS, ICON_BUTTON_CLASS, phoneChipId } from './phone-tab-row.tsx';

/** How wide a fading edge is, in px. */
const FADE_PX = 20;

/** The mask that fades the edges the row can still scroll toward. */
const fadeMask = (start: boolean, end: boolean): string | undefined => {
  if (!start && !end) return undefined;
  const left = start ? `transparent 0, #000 ${FADE_PX}px` : '#000 0';
  const right = end ? `#000 calc(100% - ${FADE_PX}px), transparent 100%` : '#000 100%';
  return `linear-gradient(to right, ${left}, ${right})`;
};

export interface SideTabRowProps {
  /** Instance id for the tab ids — two retained pages must not collide. */
  readonly rowId: string;
  readonly tabs: readonly PhoneTab[];
  readonly active: string;
  readonly onSelect: (key: string) => void;
  /** What "+" opens. None: no "+". */
  readonly choices: readonly NewTabChoice[];
  readonly onChoose: (choice: NewTabChoice) => void;
  /** What the row is called for a screen reader. */
  readonly label?: string;
}

export function SideTabRow({
  rowId,
  tabs,
  active,
  onSelect,
  choices,
  onChoose,
  label = 'Side panel tabs',
}: SideTabRowProps) {
  const row = useRef<HTMLDivElement | null>(null);
  const chips = useRef(new Map<string, HTMLButtonElement>());
  const plus = useRef<HTMLButtonElement | null>(null);
  const { touchAffected } = useInputModality();
  const [anchor, setAnchor] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [edges, setEdges] = useState<{ readonly start: boolean; readonly end: boolean }>({ start: false, end: false });
  const groups = groupTabs(tabs);

  /** Which edges the row can still scroll toward. */
  const measure = useCallback((): void => {
    const element = row.current;
    if (element === null) return;
    const start = element.scrollLeft > 1;
    const end = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
    setEdges(previous => (previous.start === start && previous.end === end ? previous : { start, end }));
  }, []);
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);
  // The tabs (their number or their words) change how far the row scrolls: read the edges again after each draw.
  useLayoutEffect(measure);

  // Keep the active tab in view whenever it changes (centred when the row scrolls).
  useLayoutEffect(() => {
    const element = row.current;
    const chip = chips.current.get(active);
    if (element === null || chip === undefined) return;
    const within = chip.getBoundingClientRect().left - element.getBoundingClientRect().left + element.scrollLeft;
    const left = within - (element.clientWidth - chip.offsetWidth) / 2;
    element.scrollTo?.({ left: Math.max(0, left) });
  }, [active]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const next = nextTab(tabs, active, event.key);
    if (next === null) return;
    event.preventDefault();
    onSelect(next);
    chips.current.get(next)?.focus();
  };

  const items: readonly ContextMenuItem[] = choices.map(choice => ({
    key: choice.id,
    label: choice.label,
    onSelect: () => onChoose(choice),
  }));
  const mask = fadeMask(edges.start, edges.end);

  return (
    <div
      className="relative flex min-w-0 shrink-0 items-center gap-sm border-b border-border-soft bg-surface px-3 py-0.5"
      data-phone-tab-row=""
      data-side-tab-row=""
    >
      <div
        aria-label={label}
        aria-orientation="horizontal"
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-edge-end={edges.end ? '' : undefined}
        data-edge-start={edges.start ? '' : undefined}
        onScroll={measure}
        ref={row}
        role="tablist"
        style={mask === undefined ? undefined : { maskImage: mask, WebkitMaskImage: mask }}
      >
        {groups.map((group, index) => (
          <div
            className="flex shrink-0 items-center gap-0.5"
            data-tab-group={group.label}
            key={group.label}
            role="presentation"
          >
            {index === 0 ? null : (
              <span aria-hidden="true" className="mx-1.5 h-4 w-px shrink-0 bg-border-soft" data-tab-group-line="" />
            )}
            <span
              aria-hidden="true"
              className="shrink-0 px-1 text-meta font-medium uppercase tracking-wide text-faint"
              data-tab-group-label=""
            >
              {group.label}
            </span>
            {group.tabs.map(tab => (
              <button
                aria-selected={tab.key === active}
                className={cn(
                  CHIP_CLASS,
                  tab.key === active
                    ? 'bg-surface-2 text-fg shadow-[inset_0_0_0_1px_var(--border-strong)]'
                    : 'text-muted hover:text-fg',
                )}
                data-phone-chip={tab.key}
                id={phoneChipId(rowId, tab.key)}
                key={tab.key}
                onClick={() => onSelect(tab.key)}
                onKeyDown={onKeyDown}
                ref={element => {
                  if (element === null) chips.current.delete(tab.key);
                  else chips.current.set(tab.key, element);
                }}
                role="tab"
                tabIndex={tab.key === active ? 0 : -1}
                title={`${group.label}: ${tab.label}`}
                type="button"
              >
                <span className="truncate">{tab.label}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      {items.length > 0 ? (
        <button
          aria-expanded={anchor !== null}
          aria-haspopup="menu"
          aria-label="New tab"
          className={ICON_BUTTON_CLASS}
          data-phone-new-tab=""
          onClick={() => {
            const box = plus.current?.getBoundingClientRect();
            setAnchor({ x: box?.right ?? 0, y: box?.bottom ?? 0 });
          }}
          ref={plus}
          type="button"
        >
          <Plus aria-hidden="true" size={16} />
        </button>
      ) : null}
      <ContextMenu
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel="New tab"
        items={items}
        onClose={() => setAnchor(null)}
        open={anchor !== null}
        touch={touchAffected}
        triggerRef={plus}
      />
    </div>
  );
}
