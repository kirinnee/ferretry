import { Settings } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { PROJECT_TABS, type ProjectTab, prCountWord, SETTINGS_TAB, TAB_LABEL } from './tabs-model.ts';

/**
 * THE TAB LIST: on a big screen it stands on the head's own line; on a phone it is the head's SECOND line, alone, over the full width.
 * A list with no room scrolls sideways inside itself (one row, never two lines) and the last tab is cut in half, so it can be seen
 * there is more; each tab is a 44 px target on a finger. The open tab stands in view by itself, and the last one has air at its right.
 * The one number is at PRs ("99+" from 100 on, "N+" when it is a floor). Settings is not in the list: it is the gear, {@link ProjectGear}.
 */
export function ProjectTabList({
  tabs,
  selected,
  onSelect,
  prCount,
  prCountMore,
}: {
  readonly tabs: readonly ProjectTab[];
  readonly selected: ProjectTab;
  readonly onSelect: (tab: ProjectTab) => void;
  /** Open PRs of this project, when the watch knows it. */
  readonly prCount?: number;
  /** The number is a floor (the watch holds only the newest PRs of a repository): "N+". */
  readonly prCountMore?: boolean;
}) {
  const row = tabs.filter(tab => PROJECT_TABS.some(each => each === tab));
  const number = prCount === undefined ? undefined : prCountWord(prCount, prCountMore);
  const list = useRef<HTMLDivElement>(null);
  const drawn = row.join(' ');
  // ONLY the list moves, sideways, and only when another tab opens or the list itself changes (Board, PRs and CI come a moment later).
  // `scrollIntoView` moves the page too: asked at every drawing, it pulled a person who had scrolled down back to the top whenever a
  // read landed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `selected` and `drawn` are what make it look again.
  useLayoutEffect(() => {
    const box = list.current;
    const open = box?.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
    if (box === null || open === undefined) return;
    const { left, right } = box.getBoundingClientRect();
    if (open.left < left) box.scrollLeft -= left - open.left;
    else if (open.right > right) box.scrollLeft += open.right - right;
  }, [selected, drawn]);
  return (
    <div
      aria-label="Project sections"
      className="flex min-w-0 flex-1 gap-[6px] overflow-x-auto pr-[40%] sm:pr-xs max-[359px]:gap-0 max-[359px]:[--fy-tab-px:5px]"
      data-project-tabs=""
      ref={list}
      role="tablist"
      style={{ scrollbarWidth: 'none' }}
    >
      {row.map(tab => (
        <button
          aria-controls="project-tabpanel"
          aria-selected={tab === selected}
          className="kt-tab min-h-[44px] !min-w-0 shrink-0 gap-1 md:min-h-0"
          data-project-tab={tab}
          id={`project-tab-${tab}`}
          key={tab}
          role="tab"
          style={{ paddingInline: 'var(--fy-tab-px, 6px)' }}
          type="button"
          onClick={() => onSelect(tab)}
        >
          {TAB_LABEL[tab]}
          {tab === 'prs' && number !== undefined && (
            <span className="mono text-2xs text-faint" data-project-tab-count="">
              {number}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** Settings: the gear in the head, marked while it is open. */
export function ProjectGear({
  selected,
  onSelect,
}: {
  readonly selected: ProjectTab;
  readonly onSelect: (tab: ProjectTab) => void;
}) {
  return (
    <button
      aria-controls="project-tabpanel"
      aria-label={TAB_LABEL[SETTINGS_TAB]}
      aria-pressed={selected === SETTINGS_TAB}
      className="kt-tab min-h-[44px] min-w-[44px] shrink-0 justify-center md:min-h-0"
      data-project-tab={SETTINGS_TAB}
      id={`project-tab-${SETTINGS_TAB}`}
      type="button"
      onClick={() => onSelect(SETTINGS_TAB)}
    >
      <Settings size={16} aria-hidden="true" />
    </button>
  );
}

/** The panel of the selected tab: a tab not selected is not mounted, so it reads what it needs when it is opened and not before. */
export function ProjectTabPanel({
  selected,
  children,
}: {
  readonly selected: ProjectTab;
  readonly children: ReactNode;
}) {
  return (
    <div
      aria-labelledby={`project-tab-${selected}`}
      className="grid min-w-0 content-start gap-panel px-[16px] md:px-0"
      data-project-tabpanel={selected}
      id="project-tabpanel"
      role="tabpanel"
    >
      {children}
    </div>
  );
}
