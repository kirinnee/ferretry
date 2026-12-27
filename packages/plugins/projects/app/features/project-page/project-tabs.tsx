import { Settings } from 'lucide-react';
import type { ReactNode } from 'react';
import { PROJECT_TABS, type ProjectTab, prCountWord, SETTINGS_TAB, TAB_LABEL } from './tabs-model.ts';

/**
 * THE TAB LIST, which stands on the head's own line (the way back, the name, the tabs, the gear, Start, the three dots). A list with
 * no room scrolls sideways inside itself (one row, never two lines), so Start and the dots never leave the screen; each tab is a
 * 44 px target on a finger. The open tab stands in view by itself, and the last one has air at its right so it can be cut in half and
 * still be reached. The one number is at PRs ("99+" from 100 on). Settings is the gear after the list, marked while it is open.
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
  return (
    <>
      <div
        aria-label="Project sections"
        className="flex min-w-0 flex-1 gap-[6px] overflow-x-auto pr-xs max-[359px]:gap-0 max-[359px]:[--fy-tab-px:5px]"
        data-project-tabs=""
        role="tablist"
        style={{ scrollbarWidth: 'none' }}
      >
        {row.map(tab => (
          <button
            aria-controls="project-tabpanel"
            aria-selected={tab === selected}
            className="kt-tab min-h-[44px] shrink-0 gap-1 md:min-h-0"
            data-project-tab={tab}
            id={`project-tab-${tab}`}
            key={tab}
            ref={node => {
              if (tab === selected) node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            }}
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
    </>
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
      className="grid min-w-0 content-start gap-panel"
      data-project-tabpanel={selected}
      id="project-tabpanel"
      role="tabpanel"
    >
      {children}
    </div>
  );
}
