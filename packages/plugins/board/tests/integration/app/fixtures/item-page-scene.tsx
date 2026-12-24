/**
 * The REAL item page (the Agenda's `ItemParts`) with Board's item-work panel in its slot, over a fake board: a from-work tab "Spec of F1" whose
 * text is long, so the newer-version line can be shown while the page is scrolled. Made-up words only.
 *
 *   ?theme=<family>-<mode>
 *   ?newer=1   version 3 arrives a moment after the first draw
 */
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { ItemParts } from '../../../../../agenda/app/features/agenda/item/item-parts.tsx';
import { specBytes } from '../../../../contract/index.ts';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../../app/lib/machine.ts';
import { itemWork } from '../../../../app/views/item-work.tsx';
import type { BoardRuntime } from '../../../../app/views/runtime.ts';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, PROJECT, servedBoard } from '../../../unit/app/board-support.ts';
import { specState, specTask } from '../../../unit/app/work-detail-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const section = (name: string, words: string): string => `## ${name}\n\n${words}\n`;
const more = (): string[] =>
  ['Rinse', 'Store', 'Travel', 'Repair', 'Colours', 'Packing'].map(name =>
    section(name, `Notes on the ${name.toLowerCase()} of the kettle. `.repeat(8)),
  );
const body = (tail: string): string =>
  [
    '# Fast kettle',
    section('Goal', 'Water boils in under two minutes, and the kettle shuts itself off.'),
    section('Lid', 'A square lid that stays cool and clips shut. The hinge is steel and the seal is soft.'),
    section('Handle', 'Wood, fixed with two pins, with a place for a thumb.'),
    section('Base', 'A flat base that sits level on a stove or on a plate of heat.'),
    section('Spout', 'A wide spout that pours without a drip.'),
    section('Whistle', tail),
    ...more(),
    section('Cleaning', 'The inside rinses clean with warm water; no tool is needed.'),
    section('Done when', '1. A litre boils in under two minutes.\n2. The whistle sounds once.'),
  ].join('\n');
const V2 = body('A short whistle when the water boils.');
const V3 = body('A long whistle when the water boils.');

const withSpec = (version: number, markdown: string) =>
  specTask(
    { id: 'F1', title: 'Fast kettle', lastTouchedAt: `2026-08-01T09:0${version}:00.000Z` },
    { spec: { version, bytes: specBytes(markdown), markdown } },
  );
const tasks = new Map([['F1', withSpec(2, V2)], ['F2', boardTask('F2', { title: 'Square lid', parent: { id: 'F1' } })]]);
const state = { current: specState({ version: 2 }) as Record<string, unknown> };
const store = new DaemonBoardStore(
  fakePort({
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/x' }] as never,
    card: async (_daemon, id) => {
      const found = tasks.get(id);
      return found === undefined ? null : { card: found };
    },
    specState: async () => state.current as never,
    approveSpec: async () => ({ ok: true, value: {} }) as never,
    ...servedBoard(async () => boardAnswer([...tasks.values()], { projectId: PROJECT })),
  }),
  fakeEnvironment(),
);
const Panel = itemWork({ store } as unknown as BoardRuntime, () => ferretNamer(new Map()));

if (params.get('newer') === '1')
  setTimeout(() => {
    tasks.set('F1', withSpec(3, V3));
    state.current = specState({ version: 3 });
    store.noteEvent(THIS_MACHINE.daemonId, { projectId: PROJECT, taskIds: ['F1'] });
  }, 700);

const read = {
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  action: { type: 'form', fields: [] },
  agenda: {
    premise: 'The kettle needs a spec.',
    whereWeAre: 'The spec waits for the owner.',
    context: '',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: { type: 'form', fields: [] }, after: 'Then the kettle is built.' }],
  },
  page: {
    type: 'todo',
    need: 'Read the spec and say yes.',
    leftOut: [],
    tabs: [{ id: 'spec', fromWork: 'spec', task: 'F1' }],
    steps: [{ id: 'read', text: 'Read the spec' }],
    ticks: { round: 1, done: {} },
  },
};

const shell = {
  runtime: {
    surfaces: [],
    appHook: (): unknown => undefined,
    deviceSync: (): undefined => undefined,
    subscribe: () => () => undefined,
    version: () => 0,
    titleOf: (plugin: string) => plugin,
    blockedLine: () => undefined,
    waiting: () => false,
    connection: () => ({ kind: 'connected' }),
    reach: () => ({}),
    place: () => null,
    half: () => ({
      kind: 'ready',
      panels: { 'item-work': (props: Record<string, unknown>) => <Panel {...(props as never)} /> },
    }),
  },
  views: { screens: new Map() },
  routes: { href: () => undefined },
  plan: {
    named: () => undefined,
    panels: (slot: string) => (slot === 'agenda.item-work' ? [{ plugin: 'board', id: 'item-work', order: 1 }] : []),
  },
} as never;

createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces>
    <ShellContext.Provider value={shell}>
      <RouterProvider>
        {/* The shell's own page scroller (`.fy-main`: shell.css, overflow-y auto, 16px padding), written out so the scene scrolls where the app does. */}
        <div style={{ display: 'flex', height: '100vh' }}>
        <main className="fy-main" data-scene-ready="" style={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: 'auto', padding: 16 }}>
          <ItemParts
            daemon="scene-machine"
            disabled={false}
            onAnswer={() => undefined}
            onTick={async () => undefined}
            owner={{}}
            pressed={null}
            read={read as never}
            renderTopicTab={() => null}
          />
        </main>
        </div>
      </RouterProvider>
    </ShellContext.Provider>
  </WithRegisteredSurfaces>,
);
