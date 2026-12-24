/**
 * The REAL `AskPage` (head, sheet, item parts) over a scripted machine: a to-do or a long form, whole page. Made-up words only.
 *   ?theme=<family>-<mode>   ?kind=todo|long
 */
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { ShellContext } from '../../../../../../app/src/shell/context.tsx';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const KIND = params.get('kind') === 'long' ? 'long' : 'todo';
const TITLE = KIND === 'long' ? 'Plan the spring planting' : 'Do the garden chores';

const TODO_ACTION = { type: 'form', fields: [{ id: 'steps', type: 'many', label: 'Chores', options: [{ label: 'Water the ferns' }, { label: 'Rake the leaves' }, { label: 'Mend the gate' }] }] };
const LONG_ACTION = {
  type: 'form',
  fields: [
    { id: 'colour', type: 'one', label: 'Which colour for the gate?', options: [{ label: 'Moss' }, { label: 'Plum' }] },
    { id: 'start', type: 'yesno', label: 'May the work start next Monday?' },
    { id: 'note', type: 'text', label: 'Anything for the painter?' },
  ],
};
const ACTION = KIND === 'long' ? LONG_ACTION : TODO_ACTION;
const page =
  KIND === 'long'
    ? {
        type: 'long-form',
        need: 'Answer what you like. Nothing is required.',
        leftOut: [],
        tabs: [{ id: 'own', title: 'The plan', text: 'The gate is painted in the spring.' }],
        sections: [
          { id: 'colour', title: 'The gate colour', body: 'Pick the paint for the garden gate.' },
          { id: 'start', title: 'When the work starts', body: 'The painter has a free week.' },
          { id: 'note', title: 'A word for the painter', body: '' },
        ],
        ticks: { round: 1, done: {} },
      }
    : {
        type: 'todo',
        need: 'Do the chores in the garden. Take your time.',
        leftOut: [],
        tabs: [{ id: 'own', title: 'The plan', text: 'Three chores, one afternoon.' }],
        steps: [
          { id: 'a', text: 'Water the ferns', detail: 'Morning is best.' },
          { id: 'b', text: 'Rake the leaves' },
          { id: 'c', text: 'Mend the gate' },
        ],
        ticks: { round: 1, done: {} },
      };
const agenda = {
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: TITLE,
    topic: 'A7',
    premise: 'The garden needs care.',
    context: '## Notes\n\nA plain copy of the page.',
    whereWeAre: 'Both are open.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: ACTION, after: 'Then it is done.' }],
  },
  action: ACTION,
  page,
};
const ask = {
  id: 'A9', ref: '^A9', type: 'agenda', state: 'open', title: TITLE, urgency: 1, waiting: 'owner',
  about: { kind: 'machine' }, raisedBy: 'agent', raiser: 'board', at: '2026-12-09T10:09:00.000Z', why: 'Why 9', version: 1,
};
const empty = { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: '2026-12-09T10:00:00.000Z' };
const answerFor = (route: string): unknown => {
  if (route === 'GET /v1/agenda/asks/:ask') return ask;
  if (route === 'GET /v1/agenda/asks/:ask/:child') return empty;
  if (route === 'GET /v1/agendas/:id') return agenda;
  if (route === 'GET /v1/ferrets') return [];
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
  client, store: new AskStore(), names: new FerretNames(), answers: { give: async () => 'sent' },
  connection: daemonConnection({ daemonId: 'fy_daemon_scene' }), name: 'This machine', clearPort: { clientFor: () => undefined },
} as unknown as AgendaRuntime;
const shell = {
  runtime: {
    surfaces: [], appHook: (): unknown => undefined, deviceSync: (): undefined => undefined, subscribe: () => () => undefined,
    version: () => 0, titleOf: (plugin: string) => plugin, blockedLine: () => undefined, waiting: () => false,
    connection: () => ({ kind: 'connected' }), reach: () => ({}), place: () => null,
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
        <main className="fy-main" data-scene-ready="" style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: '100vh', overflowY: 'auto', padding: 16 }}>
          <AskPage ask="A9" onBack={() => undefined} runtime={runtime} />
        </main>
      </RouterProvider>
    </ShellContext.Provider>
  </WithRegisteredSurfaces>,
);
