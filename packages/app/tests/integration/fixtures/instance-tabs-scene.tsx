/**
 * The browser entry for T6's instance tabs over fake data: the shell's tab row with running, in-use and ended instances and a
 * working ✕, and on a phone the tab grid. The REAL `SideTabRow` and `InstanceTabGrid`, a plain React state in place of the store.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=row   (a phone width also gets the grid button)
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { NewTabChoice, PhoneTab } from '../../../src/shell/ferret-workspace-model.ts';
import { SideTabRow } from '../../../src/shell/side-tab-row.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'row';

const ROW_TABS: readonly PhoneTab[] = [
  { key: 'chat', label: 'Chat' },
  { key: 'terminals.terminals:a', label: 'dev server', opener: 'Kit', inUse: true },
  { key: 'terminals.terminals:b', label: 'bash', opener: 'You' },
  { key: 'browsers.browser:a', label: 'Docs: instance tabs for the ferret workspace (long page title)', opener: 'Kit' },
  { key: 'ferrets.files:a', label: 'side-tab-row.tsx' },
  { key: 'terminals.processes:a', label: 'build:all', state: 'ended' },
];
// T8: what browser pages and files register: a ferret's page says who opened it and that it is in use; two open files
// of the same name are told apart by their folder.
const PAGES_AND_FILES: readonly PhoneTab[] = [
  { key: 'chat', label: 'Chat' },
  { key: 'browsers.browser:a', label: 'grafana', opener: 'Kit', inUse: true },
  { key: 'browsers.browser:b', label: 'Claims queue', opener: 'You' },
  { key: 'ferrets.files:src/index.ts', label: 'src/index.ts' },
  { key: 'ferrets.files:test/index.ts', label: 'test/index.ts' },
  { key: 'ferrets.files:README.md', label: 'README.md' },
];
const TABS = scene === 'pages-files' ? PAGES_AND_FILES : ROW_TABS;
const choices: readonly NewTabChoice[] = [
  {
    id: 'new-terminal',
    label: 'New terminal',
    panel: 'terminals.terminals',
    panelId: 'terminals',
    group: 'Live',
    action: 'new-terminal',
  },
  {
    id: 'new-browser',
    label: 'New page',
    panel: 'browsers.browser',
    panelId: 'browser',
    group: 'Live',
    action: 'new-page',
  },
];

function Scene() {
  const [tabs, setTabs] = useState(TABS);
  const [active, setActive] = useState(TABS[1]?.key ?? 'chat');
  return (
    <div className="mx-auto max-w-[1280px]" data-case={scene}>
      <SideTabRow
        rowId="scene"
        tabs={tabs}
        active={active}
        grid={window.matchMedia('(max-width: 767px)').matches}
        choices={choices}
        onChoose={() => {}}
        onSelect={setActive}
        onClose={async key => {
          setTabs(current => current.filter(tab => tab.key !== key));
        }}
        label="Ferret tabs"
      />
      <p className="m-0 p-3 text-meta text-muted">Active: {active}</p>
    </div>
  );
}
createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
