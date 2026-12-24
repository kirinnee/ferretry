/**
 * The REAL AskPage with words kept on this device that Remove can take away and Undo can bring back (made-up words only).
 *
 *   ?mode=open     an OPEN long form whose question was reworded while the words were kept: they stand under their old question (Remove, Undo)
 *   ?mode=closed   a form answered on another device while words wait here: "You had started an answer here. It was not sent:" (Remove, Undo)
 *   ?theme=studio-light|studio-dark
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { wordsOf } from '../../../../app/features/agenda/item/item-sections.tsx';
import { KEPT_STORAGE_KEY } from '../../../../app/hooks/use-kept.ts';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { keepForm } from '../../../../app/lib/form-values.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const mode = params.get('mode') === 'closed' ? 'closed' : 'open';
const DAEMON = 'fy_daemon_scene';

const LONG = 'The gate sticks when the weather turns, so the night job should wait until the morning crew has checked it and written down what they saw. '.repeat(3);
const FIELDS = [
  { id: 'colour', type: 'one', label: 'The colour', options: [{ label: 'Red' }, { label: 'Blue' }] },
  { id: 'note', type: 'text', label: 'A note' },
] as const;
const SECTIONS = [
  { id: 'colour', title: 'The colour', body: `Pick a colour for the gate. ${LONG}` },
  { id: 'note', title: 'A note', body: `Anything to add? ${LONG}` },
];
const page = { type: 'long-form', need: 'Answer what you like.', leftOut: [], tabs: [], sections: SECTIONS, ticks: { round: 1, done: {} } };

const kept: Record<string, { text: string; at: number }> = {};
if (mode === 'open')
  kept[`${DAEMON}/A9/item/1`] = {
    text: JSON.stringify({
      form: keepForm(FIELDS as never, {}, [{ id: 'colour', question: 'The old colour', answer: 'Red, for the gate' }]),
      sig: Object.fromEntries(SECTIONS.map(each => [each.id, wordsOf(each)])),
      titles: { colour: 'The colour', note: 'A note' },
      wrote: {},
    }),
    at: Date.now(),
  };
else
  kept[`${DAEMON}/A9/item/1`] = {
    text: JSON.stringify({
      form: keepForm(FIELDS as never, { colour: 'Red', note: 'Please keep the job away from the quiet hours.' }),
      sig: Object.fromEntries(SECTIONS.map(each => [each.id, wordsOf(each)])),
      titles: { colour: 'The colour', note: 'A note' },
      wrote: {},
    }),
    at: Date.now(),
  };
localStorage.setItem(KEPT_STORAGE_KEY, JSON.stringify({ format: 1, kept }));

const state = mode === 'open' ? 'open' : 'answered';
const agenda = {
  id: 'A9',
  etag: mode === 'open' ? 'etag-1' : 'etag-2',
  state,
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'The gate',
    topic: 'A7',
    premise: 'A few questions about the gate.',
    context: '',
    whereWeAre: 'Waiting for your thoughts.',
    links: { tasks: [], artifacts: [] },
    rounds: [
      {
        action: { type: 'form', fields: FIELDS },
        ...(mode === 'open'
          ? {}
          : { reply: { at: '2026-12-24T01:00:00.000Z', by: 'host', answer: { effect: 'answer', values: { colour: 'Blue' } } } }),
      },
    ],
  },
  action: { type: 'form', fields: FIELDS },
  page,
};
const ask = {
  id: 'A9',
  ref: '^A9',
  type: 'agenda',
  state,
  title: 'The gate',
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  raisedBy: 'agent',
  raiser: 'board',
  why: 'Why 9',
  at: '2026-12-24T00:00:00.000Z',
  version: 1,
};
const empty = { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: '2026-12-09T10:00:00.000Z' };
const answerFor = (route: string): unknown => {
  if (route === 'GET /v1/agenda/asks/:ask') return ask;
  if (route === 'GET /v1/agenda/asks/:ask/:child') return empty;
  if (route === 'GET /v1/agendas/:id') return agenda;
  if (route === 'GET /v1/ferrets') return [];
  throw Object.assign(new Error(`not served here: ${route}`), { status: 404 });
};
const client = {
  call: async (route: string) => answerFor(route),
  conditional: async (route: string) => ({
    status: 200,
    etag: '"x"',
    body: route === 'GET /v1/agenda/asks' ? empty : answerFor(route),
  }),
  subscribe: () => () => undefined,
  keeps: () => true,
};
const runtime = {
  client,
  store: new AskStore(),
  names: new FerretNames(),
  answers: { give: async () => 'sent' },
  connection: daemonConnection({ daemonId: DAEMON }),
  name: 'This machine',
  clearPort: { clientFor: () => undefined },
} as unknown as AgendaRuntime;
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
    half: () => ({ kind: 'ready', panels: {} }),
  },
  views: { screens: new Map() },
  routes: { href: () => undefined },
  plan: { named: () => undefined, panels: () => [] },
} as never;
createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces>
    <ShellContext.Provider value={shell}>
      <RouterProvider>
        <main
          className="fy-main"
          data-scene-ready=""
          style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: '100vh', overflowY: 'auto', padding: 16 }}
        >
          <AskPage ask="A9" onBack={() => undefined} runtime={runtime} />
        </main>
      </RouterProvider>
    </ShellContext.Provider>
  </WithRegisteredSurfaces>,
);
