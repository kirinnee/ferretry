import type { ReactNode } from 'react';
import { type ProjectTab, TAB_LABEL } from './tabs-model.ts';

/**
 * THE TAB BAR AND ITS PANEL. The bar scrolls sideways inside itself on a narrow screen (the page never does), each tab is
 * a 44 px target, and the panel under it is the one selected tab's content: a tab not selected is not mounted, so it reads
 * what it needs when it is opened and not before.
 */
export function ProjectTabs({
  tabs,
  selected,
  onSelect,
  children,
}: {
  readonly tabs: readonly ProjectTab[];
  readonly selected: ProjectTab;
  readonly onSelect: (tab: ProjectTab) => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-panel" data-project-tabs="">
      <div
        aria-label="Project sections"
        className="flex min-w-0 gap-xs overflow-x-auto border-b border-border-strong pb-xs"
        role="tablist"
      >
        {tabs.map(tab => (
          <button
            aria-controls="project-tabpanel"
            aria-selected={tab === selected}
            className="kt-tab min-h-[44px] shrink-0"
            data-project-tab={tab}
            id={`project-tab-${tab}`}
            key={tab}
            role="tab"
            type="button"
            onClick={() => onSelect(tab)}
          >
            {TAB_LABEL[tab]}
          </button>
        ))}
      </div>
      <div
        aria-labelledby={`project-tab-${selected}`}
        className="grid min-w-0 content-start gap-panel"
        data-project-tabpanel={selected}
        id="project-tabpanel"
        role="tabpanel"
      >
        {children}
      </div>
    </div>
  );
}
