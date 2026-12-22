/**
 * THE ONE TAB BAR of a ferret: Chat, then one tab for every open terminal, browser page and panel, and + for opening another.
 * Nothing keeps a second tab list of its own. Every tab but Chat leads with what it is (its favicon, a globe, a terminal glyph, its
 * panel's icon) and ends with what it is doing (`tab-glyphs.tsx`). The bar is one thin line along the top, or, on a wide screen when
 * this device chose it, a slim rail down the side (`vertical`): the same tabs, the same keys, the same close.
 */
import { LayoutGrid, Maximize2, Minimize2, Plus, X } from 'lucide-react';
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '../ui/context-menu.tsx';
import { useInputModality } from '../ui/hooks/use-input-modality.ts';
import type { TabOrientation } from '../ui/tab-orientation.ts';
import { CHAT_TAB, type NewTabChoice, nextTab, type PhoneTab, phoneChipId, tabNote } from './ferret-workspace-model.ts';
import { InstanceTabGrid } from './instance-tab-grid.tsx';
import { PanelGlyph, statusOf, statusWord, TabLeading, TabStatus } from './tab-glyphs.tsx';

/** No module state remains; kept for existing scene reset callers. */
export const forgetSideTabs = (): void => {};

/** Past this many entries the + menu is grouped under headings, and past the second a field filters it. */
const GROUPED_FROM = 6;
const FILTERED_FROM = 10;

/** The + menu's rows: every choice at once, filed under its group's heading once there are enough to need one. */
export function newTabItems(
  choices: readonly NewTabChoice[],
  onChoose: (choice: NewTabChoice) => void,
): readonly ContextMenuItem[] {
  const grouped = choices.length > GROUPED_FROM;
  return choices.map((choice, index) => {
    const starts = grouped && choice.group !== choices[index - 1]?.group;
    return {
      key: choice.id,
      label: choice.label,
      icon: <PanelGlyph panelId={choice.panelId} />,
      onSelect: () => onChoose(choice),
      ...(starts ? { heading: choice.group, separatorBefore: index > 0 } : {}),
    };
  });
}

export interface SideTabRowProps {
  readonly rowId: string;
  readonly tabs: readonly PhoneTab[];
  readonly active: string;
  readonly onSelect: (key: string) => void;
  readonly onClose?: (key: string) => Promise<void>;
  readonly choices: readonly NewTabChoice[];
  readonly onChoose: (choice: NewTabChoice) => void;
  readonly label?: string;
  /** A phone: a button beside + opens every tab as a grid of cards. */
  readonly grid?: boolean;
  /** Wide screens: the button that gives the column the whole row ("Expand") and takes it back ("Back to chat"). */
  readonly expand?: { readonly expanded: boolean; readonly onToggle: () => void };
  /** `vertical`: a rail down the side (wide screens only; the workspace never passes it on a phone). */
  readonly orientation?: TabOrientation;
}
export function SideTabRow({
  rowId,
  tabs,
  active,
  onSelect,
  onClose,
  choices,
  onChoose,
  label = 'Side panel tabs',
  grid = false,
  expand,
  orientation = 'horizontal',
}: SideTabRowProps) {
  const vertical = orientation === 'vertical';
  const chips = useRef(new Map<string, HTMLButtonElement>());
  const pills = useRef(new Map<string, HTMLDivElement>());
  const row = useRef<HTMLDivElement | null>(null);
  const plus = useRef<HTMLButtonElement | null>(null);
  const { touchAffected } = useInputModality();
  const [anchor, setAnchor] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [gridOpen, setGridOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    const reveal = (): void => pills.current.get(active)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    reveal();
    if (row.current === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row.current);
    const pill = pills.current.get(active);
    if (pill !== undefined) observer.observe(pill);
    return () => observer.disconnect();
  }, [active]);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    // A rail runs up and down, so its arrows are the row's left and right.
    const key = vertical
      ? event.key === 'ArrowDown'
        ? 'ArrowRight'
        : event.key === 'ArrowUp'
          ? 'ArrowLeft'
          : event.key
      : event.key;
    const next = nextTab(tabs, event.currentTarget.dataset.phoneChip ?? active, key);
    if (next === null) return;
    event.preventDefault();
    onSelect(next);
    chips.current.get(next)?.focus();
  };
  const inFlight = useRef(new Set<string>());
  const close = async (key: string): Promise<void> => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setClosing(current => new Set([...current, key]));
    try {
      await onClose?.(key);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not close the tab.');
    } finally {
      inFlight.current.delete(key);
      setClosing(current => new Set([...current].filter(item => item !== key)));
    }
  };
  return (
    <div
      className={`min-w-0 bg-surface ${vertical ? 'flex min-h-0 shrink-0 flex-col border-r border-border-soft' : 'shrink-0 border-b border-border-soft'}`}
      data-side-tab-row=""
      data-phone-tab-row=""
      data-tab-orientation={orientation}
    >
      <div className={vertical ? 'relative flex min-h-0 flex-1 flex-col' : 'relative flex min-w-0 items-center px-1'}>
        <div
          role="tablist"
          aria-label={label}
          aria-orientation={orientation}
          className={
            vertical
              ? 'flex min-h-0 flex-col items-stretch overflow-y-auto [scrollbar-width:none]'
              : 'flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none]'
          }
          data-tab-list=""
          ref={row}
        >
          {tabs.map(tab => {
            const note = tabNote(tab);
            const instance = tab.key !== CHAT_TAB;
            const closable = onClose !== undefined && instance;
            return (
              <div
                key={tab.key}
                className={`flex items-center rounded-control ${vertical ? 'min-w-0' : 'shrink-0'}`}
                data-instance-pill={tab.key}
                ref={element => {
                  if (element === null) pills.current.delete(tab.key);
                  else pills.current.set(tab.key, element);
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab.key === active}
                  id={phoneChipId(rowId, tab.key)}
                  data-phone-chip={tab.key}
                  className={`kt-tab ${vertical ? 'min-w-0 flex-1 justify-start' : 'max-w-[14rem] shrink-0'} ${tab.key === active && closable ? '!rounded-r-none' : ''}`}
                  tabIndex={tab.key === active ? 0 : -1}
                  title={[tab.label, instance ? statusWord(statusOf(tab)) : '', note]
                    .filter(part => part !== '')
                    .join(' · ')}
                  {...(instance
                    ? { 'aria-description': [statusWord(statusOf(tab)), note].filter(part => part !== '').join(' · ') }
                    : {})}
                  onClick={() => onSelect(tab.key)}
                  onKeyDown={onKeyDown}
                  ref={element => {
                    if (element === null) chips.current.delete(tab.key);
                    else chips.current.set(tab.key, element);
                  }}
                >
                  {instance ? <TabLeading tab={tab} /> : null}
                  <span className="truncate" data-tab-title="">
                    {tab.label}
                  </span>
                  {instance ? <TabStatus tab={tab} /> : null}
                </button>
                {closable ? (
                  <button
                    type="button"
                    aria-label={`Close ${tab.label}`}
                    disabled={closing.has(tab.key)}
                    className={`kt-tab w-[var(--target-min)] shrink-0 justify-center !px-0 ${tab.key === active ? '!rounded-l-none' : ''}`}
                    style={tab.key === active ? { background: 'var(--select-fill)' } : undefined}
                    onClick={() => void close(tab.key)}
                    data-close-instance={tab.key}
                  >
                    <X size={10} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        {grid ? (
          <button
            type="button"
            className="kt-tab shrink-0 gap-1 !px-2"
            aria-label={`Show all ${tabs.length} tabs`}
            aria-haspopup="dialog"
            aria-expanded={gridOpen}
            data-instance-grid-open=""
            onClick={() => setGridOpen(true)}
          >
            <LayoutGrid size={14} aria-hidden="true" />
            <span className="text-meta">{tabs.length}</span>
          </button>
        ) : null}
        {choices.length === 0 ? null : (
          <button
            type="button"
            className={`kt-tab shrink-0 !px-2 ${vertical ? 'justify-center' : 'sticky right-0'}`}
            aria-label="New tab"
            aria-haspopup="menu"
            aria-expanded={anchor !== null}
            data-phone-new-tab=""
            ref={plus}
            onClick={() => {
              const box = plus.current?.getBoundingClientRect();
              setAnchor({ x: box?.right ?? 0, y: (vertical ? box?.top : box?.bottom) ?? 0 });
            }}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        )}
        {expand === undefined ? null : (
          <button
            type="button"
            className="kt-tab shrink-0 !px-2"
            aria-label={expand.expanded ? 'Back to chat' : 'Expand'}
            title={expand.expanded ? 'Back to chat (Esc)' : 'Expand'}
            data-side-expand={expand.expanded ? 'on' : 'off'}
            onClick={expand.onToggle}
          >
            {expand.expanded ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
          </button>
        )}
      </div>
      {problem === null ? null : (
        <p role="alert" className="m-0 px-2 text-meta text-err">
          {problem}
        </p>
      )}
      {grid ? (
        <InstanceTabGrid
          open={gridOpen}
          tabs={tabs}
          active={active}
          closing={closing}
          onSelect={onSelect}
          onClose={key => void close(key)}
          onDismiss={() => setGridOpen(false)}
        />
      ) : null}
      <ContextMenu
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel="New tab"
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        touch={touchAffected}
        triggerRef={plus}
        items={newTabItems(choices, onChoose)}
        {...(choices.length > FILTERED_FROM ? { filterLabel: 'Find a panel' } : {})}
      />
    </div>
  );
}
