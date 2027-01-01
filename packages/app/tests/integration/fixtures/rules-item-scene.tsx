/** The real agenda page, real panel slot and real Asks app half over invented rules. */
import { createRoot } from 'react-dom/client';
import type { PluginClient } from '@ferretry/kernel/manifest';
import asksApp from '../../../../core/asks/app/index.ts';
import asksManifest from '../../../../core/asks/manifest.ts';
import { AskPage } from '../../../../plugins/agenda/app/features/agenda/ask-page.tsx';
import { MemoryAgendaOutboxBackend } from '../../../../plugins/agenda/app/features/outbox/agenda-outbox.ts';
import type { AgendaRuntime } from '../../../../plugins/agenda/app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../plugins/agenda/app/lib/ask-answers.ts';
import { AskStore } from '../../../../plugins/agenda/app/lib/ask-store.ts';
import { FerretNames } from '../../../../plugins/agenda/app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../plugins/agenda/app/lib/machine.ts';
import { noteClientDaemon } from '../../../src/connect/daemon-of.ts';
import { ShellContext } from '../../../src/shell/context.tsx';
import { RouterProvider } from '@ferretry/app/testing/router';
import { itemRuleRoutes } from './item-rules.ts';

const daemon = 'ws';
const at = '2026-10-01T20:00:00Z';
document.documentElement.dataset.theme = 'studio-light';
const item = {
  id: 'A1',
  ref: '^A1',
  type: 'agenda',
  state: 'open',
  title: 'Rules to review',
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'ferret', ref: 'zoe' },
  from: 'zoe',
  raisedBy: 'agent',
  raiser: 'zoe',
  at,
  version: 1,
  why: 'Review the rules below. Each decision is shared with the Rules tab.',
};
const action = { type: 'got-it' };
const agenda = {
  id: 'A1',
  etag: 'A1.v1',
  state: 'open',
  waiting: 'owner',
  lead: 'zoe',
  topic: 'A1',
  action,
  agenda: {
    title: item.title,
    topic: 'A1',
    premise: item.why,
    context: '',
    whereWeAre: item.why,
    links: { tasks: [], artifacts: [] },
    rounds: [{ action, after: 'Approved rules hold from then on.' }],
  },
  page: {
    v: 1,
    type: 'got-it',
    overview: [{ label: 'Context', text: 'Standing rules for this assistant.' }],
    leftOut: ['tabs'],
    tabs: [],
    ticks: { round: 1, done: {} },
  },
};
const pageOf = (rows: readonly unknown[]) => ({ v: 1, entity: 'ask', rows, next: null, version: 1, indexedAt: at });
const rules = itemRuleRoutes();
const client = {
  call: async (route: string, init?: { params?: Record<string, string>; body?: unknown }) => {
    const key = route.replace(':ferretId', init?.params?.ferretId ?? '');
    const rule = rules[key];
    if (rule !== undefined) return rule({ method: route.split(' ')[0] ?? 'GET', path: key, body: init?.body });
    if (route === 'GET /v1/agenda/asks/:ask') return item;
    if (route === 'GET /v1/agendas/:id') return agenda;
    if (route === 'GET /v1/agenda/asks/:ask/:child') return pageOf([]);
    if (route === 'GET /v1/tidy') return { lines: [] };
    if (route === 'GET /v1/agenda/waits') return { waits: [] };
    return pageOf([]);
  },
  conditional: async (route: string) => ({
    status: 200,
    etag: '"scene"',
    body: route === 'GET /v1/ferrets' ? [{ id: 'zoe', name: 'Zoe', state: 'idle' }] : pageOf([item]),
  }),
  subscribe: () => () => undefined,
};
noteClientDaemon(client, daemon);
const half = asksApp.build?.({ client: client as unknown as PluginClient } as never);
if (half === undefined) throw new Error('Asks did not build');
const store = new AskStore();
const runtime = {
  client,
  store,
  names: new FerretNames(),
  answers: new AgendaAnswers(
    store,
    () => client as never,
    () => undefined,
    { backend: new MemoryAgendaOutboxBackend() },
  ),
  connection: daemonConnection({ daemonId: daemon }),
  name: 'This machine',
  clearPort: { clientFor: () => undefined },
  refresh: () => undefined,
  dispose: () => undefined,
} as unknown as AgendaRuntime;
const shell = {
  runtime: {
    surfaces: [{ id: 'asks', manifest: asksManifest }],
    uiHidden: () => false,
    appHook: () => undefined,
    subscribe: () => () => undefined,
    version: () => 0,
    titleOf: () => 'Asks',
    blockedLine: () => undefined,
    pluginOff: () => false,
    partClosed: () => false,
    waiting: () => false,
    connection: () => ({ kind: 'connected' }),
    reach: () => ({}),
    place: () => null,
    half: () => ({ kind: 'ready', ...half }),
  },
  views: { screens: new Map() },
  routes: { href: () => undefined },
  plan: {
    panels: (slot: string) =>
      (asksManifest.ui?.panels ?? [])
        .filter(panel => panel.slot === slot && panel.id === 'item-rules')
        .map(panel => ({ ...panel, plugin: 'asks' })),
    named: () => undefined,
  },
} as never;
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <ShellContext.Provider value={shell}>
      <RouterProvider>
        <div className="fy-main" style={{ height: '100vh' }}>
          <AskPage ask="A1" onBack={() => undefined} runtime={runtime} />
        </div>
      </RouterProvider>
    </ShellContext.Provider>,
  );
