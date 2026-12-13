/**
 * THE SIDE COLUMN'S TWO SHORT ROWS OF TABS: the GROUPS first (Live, Work, Setup, Stats: `groupTabs`), then the tabs of the group on
 * show under them.
 *
 * Thirteen tabs in one long row had to be scrolled sideways to find. Now the first row is a handful of group names and the
 * second is that group's own tabs (five at most), which wrap onto a second line before they ever scroll: nothing hides behind
 * a menu or off an edge. A group remembers the tab last chosen in it (for the visit), so going back to a group lands where the
 * person was. "+" (New terminal, New browser, Open file) stays at the end of the first row, because it is an act and not a tab.
 * The tabs are a real WAI-ARIA tablist (roving tabindex; arrows move focus AND selection inside the group, Home/End jump); the
 * groups are plain buttons that say which one is on show. The words, the groups and the order are
 * `ferret-workspace-model.ts`'s; this draws them and knows no panel.
 */

import { Plus } from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '../ui/context-menu.tsx';
import { useInputModality } from '../ui/hooks/use-input-modality.ts';
import { cn } from '../ui/lib/class-names.ts';
import { groupTabs, type NewTabChoice, nextTab, type PhoneTab } from './ferret-workspace-model.ts';
import { ICON_BUTTON_CLASS, phoneChipId } from './phone-tab-row.tsx';

/** The tab last chosen in each group, kept for the visit (not saved), so a group opens where the person left it. */
const lastInGroup = new Map<string, string>();

/** Forgets every group's remembered tab (a test starts clean). */
export const forgetSideTabs = (): void => {
  lastInGroup.clear();
};

/**
 * Two levels, drawn differently so a person reads them as two: the GROUPS are one quiet segmented control (a filled track, the
 * active segment raised on the surface colour with a soft shadow, no outline), the TABS are plain text, smaller and lighter, the
 * active one underlined 2px in the accent. Colours, radii and shadows are theme tokens only, so every style and palette draws them.
 */
const SEGMENT =
  'flex h-7 max-w-[14rem] shrink-0 items-center rounded-control px-control-x text-cell font-semibold leading-none transition-colors max-md:h-11';
const SEGMENT_ACTIVE = 'bg-surface text-fg shadow-control';
const SEGMENT_IDLE = 'text-muted hover:text-fg';
const TAB =
  'flex h-8 max-w-[14rem] shrink-0 items-center border-b-2 px-2.5 text-meta font-medium leading-none transition-colors max-md:h-11';
const TAB_ACTIVE = 'border-accent text-fg';
const TAB_IDLE = 'border-transparent text-muted hover:text-fg';

export interface SideTabRowProps {
  /** Instance id for the tab ids — two retained pages must not collide. */
  readonly rowId: string;
  readonly tabs: readonly PhoneTab[];
  readonly active: string;
  readonly onSelect: (key: string) => void;
  /** What "+" opens. None: no "+". */
  readonly choices: readonly NewTabChoice[];
  readonly onChoose: (choice: NewTabChoice) => void;
  /** What the tabs are called for a screen reader. */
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
  const chips = useRef(new Map<string, HTMLButtonElement>());
  const plus = useRef<HTMLButtonElement | null>(null);
  const { touchAffected } = useInputModality();
  const [anchor, setAnchor] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const groups = groupTabs(tabs);
  const current = groups.find(group => group.tabs.some(tab => tab.key === active)) ?? groups[0];
  // The group on show remembers the tab on show, whoever chose it (a click, the keyboard, or a panel asking to be shown).
  useEffect(() => {
    if (current !== undefined) lastInGroup.set(current.label, active);
  }, [current, active]);

  const open = (group: (typeof groups)[number]): void => {
    const remembered = lastInGroup.get(group.label);
    const target = group.tabs.find(tab => tab.key === remembered) ?? group.tabs[0];
    if (target !== undefined) onSelect(target.key);
  };
  const own = current?.tabs ?? [];
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const next = nextTab(own, active, event.key);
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
  const plusButton =
    items.length > 0 ? (
      <button
        aria-expanded={anchor !== null}
        aria-haspopup="menu"
        aria-label="New tab"
        className={cn(ICON_BUTTON_CLASS, 'ml-auto')}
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
    ) : null;
  // One group alone needs no row of group names: its tabs are the first row, and "+" ends it.
  const showGroups = groups.length > 1;

  return (
    <div
      className="relative flex min-w-0 shrink-0 flex-col border-b border-border-soft bg-surface px-3 pt-2"
      data-phone-tab-row=""
      data-side-tab-row=""
    >
      {showGroups ? (
        <nav aria-label="Tab groups" className="flex min-w-0 items-center gap-2 pb-1.5" data-tab-groups="">
          <div
            className="flex min-w-0 flex-wrap items-center gap-0.5 rounded-control bg-surface-3 p-0.5"
            data-tab-group-track=""
          >
            {groups.map(group => (
              <button
                aria-pressed={group === current}
                className={cn(SEGMENT, group === current ? SEGMENT_ACTIVE : SEGMENT_IDLE)}
                data-tab-group={group.label}
                key={group.label}
                onClick={() => open(group)}
                type="button"
              >
                <span className="truncate">{group.label}</span>
              </button>
            ))}
          </div>
          {plusButton}
        </nav>
      ) : null}
      <div className="flex min-w-0 items-start gap-0.5">
        <div
          aria-label={label}
          aria-orientation="horizontal"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1"
          data-tab-list=""
          role="tablist"
        >
          {own.map(tab => (
            <button
              aria-selected={tab.key === active}
              className={cn(TAB, tab.key === active ? TAB_ACTIVE : TAB_IDLE)}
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
              title={`${current?.label ?? ''}: ${tab.label}`}
              type="button"
            >
              <span className="truncate">{tab.label}</span>
            </button>
          ))}
        </div>
        {showGroups ? null : plusButton}
      </div>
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
