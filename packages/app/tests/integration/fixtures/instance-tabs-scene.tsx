/**
 * The browser entry for T6's instance tabs over fake data: the shell's tab row with running, in-use and ended instances and a
 * working ✕, and on a phone the tab grid. The REAL `SideTabRow` and `InstanceTabGrid`, a plain React state in place of the store.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=row   (a phone width also gets the grid button)
 *   ?scene=many  (more tabs than fit: the edge arrows and fades, the close menu, the bulk question)
 *   ?scene=all   (every status, every file icon, a page icon and a globe)
 *   ?orientation=vertical  (the rail)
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
// A 1x1 PNG, drawn at icon size: the scene's stand-in for a page icon the daemon read.
const FAVICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const MANY: readonly PhoneTab[] = [
  { key: 'chat', label: 'Chat' },
  ...Array.from({ length: 24 }, (_, index): PhoneTab => {
    const kind = index % 4;
    return kind === 0
      ? {
          key: `terminals.terminals:${index}`,
          label: `shell ${index}`,
          ...(index % 8 === 0 ? { inUse: true, status: 'working' as const } : {}),
        }
      : kind === 1
        ? {
            key: `browsers.browser:${index}`,
            label: `page ${index}`,
            glyph: 'browser',
            ...(index % 8 === 1 ? { favicon: FAVICON } : {}),
          }
        : {
            key: `ferrets.files:src/file${index}.${kind === 2 ? 'ts' : 'json'}`,
            label: `file${index}.${kind === 2 ? 'ts' : 'json'}`,
          };
  }),
];
const FILE_NAMES = [
  'app.tsx',
  'data.json',
  'README.md',
  'logo.png',
  'dist.zip',
  'run.sh',
  'sheet.csv',
  'bun.lock',
  'LICENSE.bin',
];
const ALL: readonly PhoneTab[] = [
  { key: 'chat', label: 'Chat' },
  { key: 'terminals.terminals:w', label: 'working', status: 'working', inUse: true, glyph: 'terminal' },
  { key: 'terminals.terminals:i', label: 'idle (no mark)', glyph: 'terminal' },
  { key: 'browsers.browser:n', label: 'needs you', status: 'needs-you', glyph: 'browser' },
  { key: 'browsers.browser:e', label: 'error', status: 'error', glyph: 'browser' },
  { key: 'terminals.processes:x', label: 'ended', state: 'ended', glyph: 'job' },
  { key: 'browsers.browser:f', label: 'page icon', favicon: FAVICON, glyph: 'browser' },
  { key: 'browsers.browser:g', label: 'globe', glyph: 'browser' },
  ...FILE_NAMES.map((name): PhoneTab => ({ key: `ferrets.files:${name}`, label: name })),
];
const TABS = scene === 'pages-files' ? PAGES_AND_FILES : scene === 'many' ? MANY : scene === 'all' ? ALL : ROW_TABS;
const vertical = params.get('orientation') === 'vertical';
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
        {...(vertical ? { orientation: 'vertical' as const } : {})}
        onCloseMany={async keys => {
          setTabs(current => current.filter(tab => !keys.includes(tab.key)));
          return [];
        }}
      />
      <p className="m-0 p-3 text-meta text-muted">Active: {active}</p>
    </div>
  );
}
createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
