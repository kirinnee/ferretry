/**
 * The REAL `AskPage` (head, sheet, item parts) with Board's item-work panel in the spec tab's slot, over a scripted machine and a fake
 * board. Made-up words only.
 *
 *   ?theme=<family>-<mode>
 *   ?title=long   a title that takes two lines on a phone
 *   ?newer=1      version 3 arrives a moment after the first draw
 */
import { AskPage } from '../../../../../agenda/app/features/agenda/ask-page.tsx';
import type { AgendaRuntime } from '../../../../../agenda/app/lib/agenda-runtime.ts';
import { AskStore } from '../../../../../agenda/app/lib/ask-store.ts';
import { FerretNames } from '../../../../../agenda/app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../../agenda/app/lib/machine.ts';
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { WithViewPlace } from '../../../../../../app/src/shell/view-place.tsx';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { specBytes } from '../../../../contract/index.ts';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../../app/lib/machine.ts';
import { itemWork } from '../../../../app/views/item-work.tsx';
import type { BoardRuntime } from '../../../../app/views/runtime.ts';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, PROJECT, servedBoard } from '../../../unit/app/board-support.ts';
import { specState, specTask } from '../../../unit/app/work-detail-support.ts';

const params = new URLSearchParams(window.location.search);
const LIMITED = new URLSearchParams(window.location.search).get('limited') === '1';
const VIEW = new URLSearchParams(window.location.search).get('view') ?? 'plan';
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const TITLE =
  params.get('title') === 'long'
    ? 'Approve the spec of the fast kettle, then say which colour of lid goes with it on the shelf'
    : 'Approve the kettle spec';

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
const tasks = new Map([
  ['F1', withSpec(2, V2)],
  ['F2', boardTask('F2', { title: 'Square lid', parent: { id: 'F1' } })],
]);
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
  }, 900);

const CHOICE = { type: 'choice', options: [{ id: 'approve', label: 'Approve' }, { id: 'change', label: 'Change' }, { id: 'not-now', label: 'Not now' }], recommended: 'approve', why: 'Approve starts the work.' };
const FORM = { type: 'form', fields: [{ id: 'steps', type: 'many', label: 'Chores', options: [{ label: 'Read the spec' }] }] };
const COLOUR_FORM = {
  type: 'form',
  fields: [
    { id: 'colour', type: 'one', label: 'Which colour for the lid?', options: [{ label: 'Teal', description: 'Cool and calm.' }, { label: 'Amber', description: 'Warm, like a stove.' }], recommended: ['Teal'] },
    { id: 'notes', type: 'text', label: 'Anything else to say about the lid?' },
    { id: 'ship', type: 'yesno', label: 'Ship it today?' },
  ],
};
const ACTION = VIEW === 'item' || VIEW === 'loop' ? CHOICE : VIEW === 'form' ? COLOUR_FORM : FORM;
const agenda = {
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: TITLE,
    topic: 'A7',
    premise: 'The kettle needs a spec.',
    context: '## Notes\n\nA plain copy of the page.',
    whereWeAre: 'The spec waits for the owner.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: ACTION, after: 'Then the kettle is built.' }],
  },
  action: ACTION,
  page: {
    type: VIEW === 'form' ? 'form' : VIEW === 'loop' ? 'choice' : 'todo',
    need: VIEW === 'loop' ? 'The loop stopped after three rounds. Say what happens next.' : 'Read the spec and say yes.',
    leftOut: [],
    tabs: VIEW === 'item' || VIEW === 'form' || VIEW === 'loop' ? [] : [{ id: 'spec', fromWork: 'spec', task: 'F1' }],
    steps: [{ id: 'read', text: 'Read the spec' }],
    ticks: { round: 1, done: {} },
  },
};
const ask = {
  id: 'A9',
  ref: '^A9',
  type: 'agenda',
  state: 'open',
  title: TITLE,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  raisedBy: 'agent',
  raiser: VIEW === 'loop' ? 'loops' : 'board',
  ...(VIEW === 'loop' ? { type: 'task', about: { kind: 'task', ref: 'F12' }, raiseKey: 'loops.held:F12:g1:3' } : {}),
  at: '2026-12-09T10:09:00.000Z',
  why: 'Why 9',
  version: 1,
};
const empty = { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: '2026-12-09T10:00:00.000Z' };
const answerFor = (route: string): unknown => {
  if (route === 'GET /v1/agenda/asks/:ask') return ask;
  if (route === 'GET /v1/agenda/asks/:ask/:child') return empty;
  if (route === 'GET /v1/agendas/:id') return agenda;
  if (route === 'GET /v1/ferrets') return [];
  if (route === 'GET /v1/grants')
    return { capabilities: [{ capability: 'fleet', configure: !LIMITED, configureRefusal: LIMITED ? 'device-not-granted' : 'granted' }] };
  if (route === 'PUT /v1/agendas/:id/ticks') return { changed: true };
  if (route === 'POST /v1/agendas/:id/answer') return { answered: true };
  throw Object.assign(new Error(`not served here: ${route}`), { status: 404 });
};
const client = {
  call: async (route: string) => answerFor(route),
  conditional: async (route: string) => ({ status: 200, etag: '"x"', body: route === 'GET /v1/agenda/asks' ? empty : answerFor(route) }),
  subscribe: () => () => undefined,
  keeps: () => true,
};
const runtime = {
  client,
  store: new AskStore(),
  names: new FerretNames(),
  answers: { give: async () => 'sent' },
  connection: daemonConnection({ daemonId: 'fy_daemon_scene' }),
  name: 'This machine',
  clearPort: { clientFor: () => undefined },
} as unknown as AgendaRuntime;

const REFUSED = Object.freeze({ kind: 'refused', refusal: 'device-not-granted' });
const OPEN = Object.freeze({ kind: 'open' });
const PLACE = {
  daemon: 'fy_daemon_scene',
  machine: 'This machine',
  online: true,
  authority: () => (LIMITED ? REFUSED : OPEN),
  authorityOf: () => (LIMITED ? REFUSED : OPEN),
  press: async (act: () => Promise<unknown>) => await act(),
} as never;
const shell = {
  runtime: {
    surfaces: [{ id: 'loops', manifest: { ui: { renderers: [{ key: 'ask:loops' }] } } }],
    uiHidden: () => false,
    appHook: (): unknown => undefined,
    authority: (): unknown => (LIMITED ? REFUSED : OPEN),
    deviceSync: (): undefined => undefined,
    subscribe: () => () => undefined,
    version: () => 0,
    titleOf: (plugin: string) => plugin,
    blockedLine: () => undefined,
    waiting: () => false,
    connection: () => ({ kind: 'connected' }),
    reach: () => ({}),
    place: () => PLACE,
    half: () => ({
      kind: 'ready',
      renderers: {
        'ask:loops': () => (
          <div data-fake-loops-card="" style={{ display: 'flex', gap: 8 }}>
            <button type="button">More rounds</button>
            <button type="button">Drop it</button>
          </div>
        ),
      },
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
        {/* The shell's page scroller (`.fy-main`: shell.css), written out so the sheet sizes itself as in the app. */}
        <main
          className="fy-main"
          data-scene-ready=""
          style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: '100vh', overflowY: 'auto', padding: 16 }}
        >
          <WithViewPlace
            place={{ daemon: 'fy_daemon_scene', machine: 'This machine', online: true, authority: () => (LIMITED ? REFUSED : OPEN), authorityOf: () => (LIMITED ? REFUSED : OPEN), press: async (act: () => Promise<unknown>) => await act() } as never}
          >
            <AskPage ask="A9" onBack={() => undefined} runtime={runtime} />
          </WithViewPlace>
        </main>
      </RouterProvider>
    </ShellContext.Provider>
  </WithRegisteredSurfaces>,
);
