import type { ReactNode } from 'react';
import { type ProjectTab, TAB_LABEL } from './tabs-model.ts';

/**
 * THE TAB LIST, which stands on the head's own line (the way back, the name, the tabs, Start, the three dots). A list with no room
 * scrolls sideways inside itself, so Start and the dots never leave the screen; each tab is a 44 px target on a finger and has just
 * 6 px at its sides and 6 px between, so all four whole tabs fit a phone 344 px wide.
 */
export function ProjectTabList({
  tabs,
  selected,
  onSelect,
}: {
  readonly tabs: readonly ProjectTab[];
  readonly selected: ProjectTab;
  readonly onSelect: (tab: ProjectTab) => void;
}) {
  return (
    <div
      aria-label="Project sections"
      className="flex min-w-0 flex-1 gap-[6px] overflow-x-auto max-[359px]:gap-0 max-[359px]:[--fy-tab-px:5px]"
      data-project-tabs=""
      role="tablist"
      style={{ scrollbarWidth: 'none' }}
    >
      {tabs.map(tab => (
        <button
          aria-controls="project-tabpanel"
          aria-selected={tab === selected}
          className="kt-tab min-h-[44px] shrink-0 md:min-h-0"
          data-project-tab={tab}
          id={`project-tab-${tab}`}
          key={tab}
          role="tab"
          style={{ paddingInline: 'var(--fy-tab-px, 6px)' }}
          type="button"
          onClick={() => onSelect(tab)}
        >
          {TAB_LABEL[tab]}
        </button>
      ))}
    </div>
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
