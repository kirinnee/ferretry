/**
 * THE ONE TAB BAR of a ferret: Chat, then one tab for every open terminal, browser page and panel, and + for opening another.
 * Nothing keeps a second tab list of its own. Every tab but Chat leads with what it is (its favicon, a globe, a terminal glyph, its
 * panel's icon) and ends with what it is doing (`tab-glyphs.tsx`). The bar is one thin line along the top, or, on a wide screen when
 * this device chose it, a slim rail down the side (`vertical`): the same tabs, the same keys, the same close.
 */
import { ChevronLeft, ChevronRight, LayoutGrid, Maximize2, Minimize2, Plus, X } from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { readAskBeforeClosing } from '../ui/ask-before-closing.ts';
import { ContextMenu, type ContextMenuItem } from '../ui/context-menu.tsx';
import { useInputModality } from '../ui/hooks/use-input-modality.ts';
import type { TabOrientation } from '../ui/tab-orientation.ts';
import { useMotionAllowed } from '../ui/use-motion-allowed.ts';
import { CloseManyAsk } from './close-many-ask.tsx';
import { CHAT_TAB, type NewTabChoice, nextTab, type PhoneTab, phoneChipId, tabNote } from './ferret-workspace-model.ts';
import { InstanceTabGrid } from './instance-tab-grid.tsx';
import { PanelGlyph, statusOf, statusWord, TabLeading, TabStatus } from './tab-glyphs.tsx';
import { type CloseScope, closeTargets, splitForQuestion } from './tab-close-plan.ts';
import { type OpenedBy, useSwallowLiftClick, useTabMenuGesture } from './tab-menu-gesture.ts';
import { arrowScrollBy, scrollEdges, wheelScrollDelta } from './tab-row-scroll.ts';
import type { CloseFailure } from './workspace-instances.ts';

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
  /** Closes several tabs for the close menu; `asked` are the tabs the row's one shared question covered. Absent: the menu closes them one by one with `onClose`. */
  readonly onCloseMany?: (keys: readonly string[], asked: ReadonlySet<string>) => Promise<readonly CloseFailure[]>;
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
  onCloseMany,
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
  const motion = useMotionAllowed();
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback((): void => {
    const element = row.current;
    if (element === null || vertical) return;
    const next = scrollEdges(element);
    setEdges(current => (current.start === next.start && current.end === next.end ? current : next));
  }, [vertical]);
  const tabsSignature = tabs.map(tab => tab.key + tab.label).join('\u0000');
  const keysSignature = tabs.map(tab => tab.key).join('\u0000');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for tabs added, removed or renamed
  useLayoutEffect(measure, [measure, tabsSignature]);
  useEffect(() => {
    const element = row.current;
    if (element === null || vertical) return;
    // A vertical wheel over the row scrolls it sideways; a non-passive listener, because it must cancel the page scroll.
    const onWheel = (event: WheelEvent): void => {
      const by = wheelScrollDelta(event, element);
      if (by === null) return;
      event.preventDefault();
      element.scrollLeft += by;
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [vertical, measure]);
  const scrollBy = (direction: -1 | 1): void =>
    row.current?.scrollBy({
      left: arrowScrollBy(direction, row.current.clientWidth),
      behavior: motion ? 'smooth' : 'auto',
    });
  const [menu, setMenu] = useState<{
    readonly key: string;
    readonly x: number;
    readonly y: number;
    readonly by: OpenedBy;
  } | null>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const gestureFor = useTabMenuGesture((key, x, y, trigger, by) => {
    menuTrigger.current = trigger;
    setMenu({ key, x, y, by });
  });
  useSwallowLiftClick(menu?.by === 'touch');
  /** After a bulk close the tab the menu opened on may be gone: focus then goes to the active tab, not to the page. */
  const refocus = useRef(false);
  const [ask, setAsk] = useState<{
    readonly named: readonly PhoneTab[];
    readonly quiet: readonly PhoneTab[];
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the keys signature re-reveals the active tab when tabs come or go
  useLayoutEffect(() => {
    const reveal = (): void => pills.current.get(active)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    reveal();
    if (row.current === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row.current);
    const pill = pills.current.get(active);
    if (pill !== undefined) observer.observe(pill);
    return () => observer.disconnect();
    // The keys too: a tab selected before it registered, or tabs closed to its left, move it out of view with `active` unchanged.
  }, [active, keysSignature]);
  // A tab a ferret just opened ("new") is brought into view of the row WITHOUT being selected or focused: at 390 and in a narrow
  // column it is added at the far end, where nothing would show its mark. Once per tab that becomes new.
  const freshKeys = tabs
    .filter(tab => statusOf(tab) === 'new')
    .map(tab => tab.key)
    .join('\u0000');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for the set of new tabs
  useLayoutEffect(() => {
    if (freshKeys === '' || vertical) return;
    for (const key of freshKeys.split('\u0000'))
      pills.current.get(key)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [freshKeys, vertical]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the tab list changes
  useEffect(() => {
    if (!refocus.current || menuTrigger.current?.isConnected !== false) return;
    refocus.current = false;
    // Only when focus fell to the page: a person typing elsewhere (the chat) keeps it.
    if (document.activeElement === null || document.activeElement === document.body) chips.current.get(active)?.focus();
  }, [keysSignature, active]);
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
  const closeKeys = async (keys: readonly string[], asked: ReadonlySet<string>): Promise<void> => {
    setClosing(current => new Set([...current, ...keys]));
    try {
      const failures =
        onCloseMany !== undefined
          ? await onCloseMany(keys, asked)
          : (
              await Promise.all(
                keys.map(async key => {
                  try {
                    await onClose?.(key);
                    return [];
                  } catch (error) {
                    return [{ key, message: error instanceof Error ? error.message : 'Could not close the tab.' }];
                  }
                }),
              )
            ).flat();
      const label = (key: string): string => tabs.find(tab => tab.key === key)?.label ?? key;
      setProblem(
        failures.length === 0
          ? null
          : failures.map(failure => `Could not close ${label(failure.key)}: ${failure.message}`).join(' '),
      );
    } finally {
      setClosing(current => new Set([...current].filter(key => !keys.includes(key))));
      // The close has settled: a tab that is still here needs no refocus later, so a much later removal cannot move focus.
      setTimeout(() => {
        refocus.current = false;
      }, 100);
    }
  };
  /** One question for the whole act: the tabs still in use are named once; the answer decides which are closed. */
  const closeMany = (keys: readonly string[]): void => {
    if (keys.length === 0) return;
    // The menu row is gone by now: focus the tab it opened on first, so the dialog and a Cancel give focus back to it.
    menuTrigger.current?.focus();
    refocus.current = true;
    const { named, quiet } = splitForQuestion(tabs, keys);
    if (named.length === 0 || readAskBeforeClosing() === 'off') void closeKeys(keys, new Set());
    else setAsk({ named, quiet });
  };
  const answerAsk = (answer: 'all' | 'quiet' | 'cancel'): void => {
    const pending = ask;
    setAsk(null);
    if (pending === null || answer === 'cancel') {
      refocus.current = false;
      return;
    }
    const quiet = pending.quiet.map(tab => tab.key);
    if (answer === 'quiet') void closeKeys(quiet, new Set());
    else
      void closeKeys(
        [...pending.named, ...pending.quiet].map(tab => tab.key),
        new Set(pending.named.map(tab => tab.key)),
      );
  };
  const menuItems = (key: string): readonly ContextMenuItem[] => {
    const reach = (scope: CloseScope): readonly string[] => closeTargets(tabs, key, scope);
    const rows: readonly (readonly [string, string, readonly string[]])[] = [
      ['others', 'Close others', reach('others')],
      ['before', vertical ? 'Close above' : 'Close to the left', reach('before')],
      ['after', vertical ? 'Close below' : 'Close to the right', reach('after')],
      ['all', 'Close all', reach('all')],
    ];
    return [
      ...(key === CHAT_TAB
        ? []
        : [
            { key: 'close', label: 'Close', icon: <X size={14} aria-hidden="true" />, onSelect: () => void close(key) },
          ]),
      ...rows.map(([id, text, keys], index) => ({
        key: id,
        label: text,
        disabled: keys.length === 0,
        onSelect: () => closeMany(keys),
        ...(index === 0 && key !== CHAT_TAB ? { separatorBefore: true } : {}),
      })),
    ];
  };
  /**
   * An edge of the overflowing row: a slot BESIDE the tabs (never over them), so no tab text is ever under an arrow; the tabs are
   * cut cleanly at its edge, softened by a short fade. Both slots exist while the row overflows (so the row's width does not change as
   * an end is reached); the arrow itself shows only on the side that still has tabs, and never on touch, where only the fade shows.
   */
  const arrowSlot = (side: 'start' | 'end') => {
    const overflowing = edges.start || edges.end;
    if (!overflowing) return null;
    return (
      <>
        {touchAffected ? null : (
          <div className="flex w-[var(--target-min)] shrink-0 items-center justify-center" data-tab-slot={side}>
            {edges[side] ? (
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                className="kt-tab w-full justify-center !px-0"
                data-tab-scroll={side}
                onMouseDown={event => event.preventDefault()}
                onClick={() => scrollBy(side === 'start' ? -1 : 1)}
              >
                {side === 'start' ? (
                  <ChevronLeft size={14} aria-hidden="true" />
                ) : (
                  <ChevronRight size={14} aria-hidden="true" />
                )}
              </button>
            ) : null}
          </div>
        )}
        {edges[side] ? (
          <span
            aria-hidden="true"
            data-tab-fade={side}
            className={`pointer-events-none absolute inset-y-0 ${touchAffected ? 'w-8' : 'w-3'} ${side === 'start' ? 'bg-gradient-to-r' : 'bg-gradient-to-l'} from-surface to-transparent`}
            style={{ [side === 'start' ? 'left' : 'right']: touchAffected ? 0 : 'var(--target-min)' }}
          />
        ) : null}
      </>
    );
  };
  return (
    <div
      className={`min-w-0 bg-surface ${vertical ? 'flex min-h-0 shrink-0 flex-col border-r border-border-soft' : 'shrink-0 border-b border-border-soft'}`}
      data-side-tab-row=""
      data-phone-tab-row=""
      data-tab-orientation={orientation}
    >
      <div className={vertical ? 'relative flex min-h-0 flex-1 flex-col' : 'relative flex min-w-0 items-center px-1'}>
        <div className={vertical ? 'contents' : 'relative flex min-w-0 flex-1'}>
          {vertical ? null : arrowSlot('start')}
          <div
            role="tablist"
            aria-label={label}
            aria-orientation={orientation}
            className={
              vertical
                ? 'flex min-h-0 flex-col items-stretch overflow-y-auto overflow-x-hidden [scrollbar-width:none]'
                : 'flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none] [scroll-padding-inline:1.5rem]'
            }
            data-tab-list=""
            ref={row}
          >
            {tabs.map(tab => {
              const note = tabNote(tab);
              const instance = tab.key !== CHAT_TAB;
              const closable = onClose !== undefined && instance;
              const gesture = gestureFor(tab.key);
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
                    className={`kt-tab select-none [-webkit-touch-callout:none] ${vertical ? 'min-w-0 flex-1 justify-start' : 'max-w-[14rem] shrink-0'} ${tab.key === active && closable ? '!rounded-r-none' : ''}`}
                    tabIndex={tab.key === active ? 0 : -1}
                    title={[tab.label, instance ? statusWord(statusOf(tab)) : '', note]
                      .filter(part => part !== '')
                      .join(' · ')}
                    {...(instance && [statusWord(statusOf(tab)), note].some(part => part !== '')
                      ? {
                          'aria-description': [statusWord(statusOf(tab)), note].filter(part => part !== '').join(' · '),
                        }
                      : {})}
                    onClick={() => onSelect(tab.key)}
                    onKeyDown={event => {
                      if (!gesture.onMenuKey(event)) onKeyDown(event);
                    }}
                    onContextMenu={gesture.onContextMenu}
                    onPointerDown={gesture.onPointerDown}
                    onPointerMove={gesture.onPointerMove}
                    onPointerUp={gesture.onPointerEnd}
                    onPointerCancel={gesture.onPointerEnd}
                    onClickCapture={gesture.onClickCapture}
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
          {vertical ? null : arrowSlot('end')}
        </div>
        {grid ? (
          <button
            type="button"
            className="kt-tab shrink-0 gap-1 !px-2"
            aria-label={
              freshKeys === ''
                ? `Show all ${tabs.length} tabs`
                : `Show all ${tabs.length} tabs, ${freshKeys.split('\u0000').length} new`
            }
            aria-haspopup="dialog"
            aria-expanded={gridOpen}
            data-instance-grid-open=""
            onClick={() => setGridOpen(true)}
          >
            <LayoutGrid size={14} aria-hidden="true" />
            <span className="text-meta">{tabs.length}</span>
            {freshKeys === '' ? null : (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full bg-current text-accent"
                data-grid-new=""
              />
            )}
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
      {ask === null ? null : <CloseManyAsk named={ask.named} quiet={ask.quiet} onAnswer={answerAsk} />}
      <ContextMenu
        anchor={menu ?? { x: 0, y: 0 }}
        ariaLabel="Tab actions"
        open={menu !== null}
        onClose={() => setMenu(null)}
        touch={touchAffected}
        triggerRef={menuTrigger}
        items={menu === null ? [] : menuItems(menu.key)}
      />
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
