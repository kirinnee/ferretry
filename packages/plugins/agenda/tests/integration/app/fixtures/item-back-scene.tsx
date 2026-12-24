/**
 * The REAL `AskPage` over a scripted machine that can go OFFLINE and come BACK: an agenda form, answered "elsewhere" while this device is away.
 *   window.__offline(true|false)   window.__elsewhere()   window.__back()
 * Made-up words only.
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
const FIELDS = [{ id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] }];
const agendaOf = (state: 'open' | 'answered') => ({
  id: 'A9',
  etag: state === 'open' ? 'etag-1' : 'etag-2',
  state,
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Night settings',
    topic: 'A7',
    premise: 'The night job needs your settings.',
    context: '',
    whereWeAre: 'Waiting for the form.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: { type: 'form', fields: FIELDS } }],
  },
  action: { type: 'form', fields: FIELDS },
});
const askOf = (state: 'open' | 'answered') => ({
  id: 'A9', ref: '^A9', type: 'agenda', state, title: 'Night settings', urgency: 1, waiting: 'owner',
  about: { kind: 'machine' }, raisedBy: 'agent', raiser: 'board', at: '2026-12-09T10:09:00.000Z', why: 'Why 9', version: 1,
});
const machine = { agenda: agendaOf('open') as unknown, ask: askOf('open') as unknown, offline: false };
const empty = { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: '2026-12-09T10:00:00.000Z' };
const answerFor = (route: string): unknown => {
  if (route === 'GET /v1/agenda/asks/:ask') return machine.ask;
  if (route === 'GET /v1/agenda/asks/:ask/:child') return empty;
  if (route === 'GET /v1/agendas/:id') return machine.agenda;
  if (route === 'GET /v1/ferrets') return [];
  if (route === 'POST /v1/agendas/:id/answer')
    throw Object.assign(new Error('This ask changed since you read it.'), { status: 409, code: 'ask_changed' });
  throw Object.assign(new Error(`not served here: ${route}`), { status: 404 });
};
const gone = (): never => {
  throw new TypeError('Failed to fetch');
};
const client = {
  call: async (route: string) => (machine.offline ? gone() : answerFor(route)),
  conditional: async (route: string) => {
    if (machine.offline) gone();
    return { status: 200, etag: '"x"', body: route === 'GET /v1/agenda/asks' ? empty : answerFor(route) };
  },
  subscribe: () => () => undefined,
  keeps: () => true,
};
const listeners = new Set<() => void>();
const w = window as unknown as Record<string, unknown>;
w.__offline = (on: boolean) => {
  machine.offline = on;
};
w.__elsewhere = () => {
  machine.agenda = agendaOf('answered');
  machine.ask = askOf('answered');
};
// What the runtime does when the event stream comes live again: it tells the open page once.
w.__back = () => {
  machine.offline = false;
  for (const listener of [...listeners]) listener();
};
const runtime = {
  client,
  store: new AskStore(),
  names: new FerretNames(),
  answers: { give: async () => 'sent' },
  connection: daemonConnection({ daemonId: 'fy_daemon_scene' }),
  name: 'This machine',
  clearPort: { clientFor: () => undefined },
  onBack: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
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
