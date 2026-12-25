import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@ferretry/app/testing/router';
import '../../../../app/styles.css';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import type { Place } from '../../../../app/lib/places.ts';
import { noteClientDaemon } from '../../../../../../app/src/connect/daemon-of.ts';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import { createAgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { full, row } from '../../../support/app/ask-world.ts';
import { placesWorld } from '../../../support/app/places-world.ts';
import { topicRead } from '../../../support/app/topic-world.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const off = params.get('topics') === 'off';
const view = params.get('view') ?? 'inbox';
const ago = (m: number): string => new Date(Date.now() - m * 60_000).toISOString();
const TOPIC = row(40, { type: 'topic', title: 'Garden plan', from: 'fern', at: ago(20) });
const base = { type: 'agenda', waiting: 'owner', from: 'fern' } as const;
const world = placesWorld({
  open: [
    row(1, { ...base, title: 'Look at the new flower bed', summary: 'It is planted and watered.', at: ago(12) }),
    row(2, { ...base, title: 'Which seeds for the spring?', summary: 'Tomatoes did best last year.', at: ago(40) }),
    row(3, { ...base, title: 'The shed has a new lock', summary: 'The key hangs inside the door.', at: ago(90) }),
  ],
  topics: [TOPIC],
  closed: [row(11, { state: 'answered', title: 'Paint the fence green', at: ago(300) })],
  archived: [row(41, { type: 'topic', state: 'archived', title: 'Old compost heap', at: ago(900) })],
});
world.daemon.routes = {
  'GET /v1/topics/:id': () => view === 'item' ? { ...topicRead(), id: 'A40' } : ({
    ...topicRead(),
    id: 'A40',
    agendas: ['A1', 'A2', 'A3'].map(id => ({ id, state: 'open', waiting: 'owner', action: id === 'A2' ? 'choice' : 'got-it' })),
  }),
  'GET /v1/audit': () => ({ records: [] }),
};
const item = (id: string, title: string, action: unknown, page: Record<string, unknown>) => ({
  id, etag: `${id}.v1`, state: 'open', waiting: 'owner', topic: 'A40',
  agenda: {
    title, topic: 'A40', premise: 'The bed by the wall is planted.', context: '', whereWeAre: 'It is waiting for you.',
    links: { tasks: [], artifacts: [] }, rounds: [{ action, after: 'Then the next bed is dug.' }],
  },
  action,
  page: { need: 'Look at the bed and say if it is good.', leftOut: [], ...page },
});
const CHOICE = { type: 'choice', recommended: 'tomato', options: [{ id: 'tomato', label: 'Tomatoes', effect: 'Sown in March.' }, { id: 'beans', label: 'Beans', effect: 'Sown in May.' }] };
world.daemon.agendas.A1 = item('A1', 'Look at the new flower bed', { type: 'got-it' }, { type: 'got-it', tabs: [{ id: 'garden', fromTopic: 'status' }] });
world.daemon.agendas.A2 = item('A2', 'Which seeds for the spring?', CHOICE, { type: 'choice', tabs: [] });
world.daemon.agendas.A3 = item('A3', 'The shed has a new lock', { type: 'got-it' }, { type: 'got-it', tabs: [] });
world.daemon.asks.A1 = full(1, { ...base, title: 'Look at the new flower bed', at: ago(12) });
world.daemon.asks.A40 = full(40, { type: 'topic', title: 'Garden plan', from: 'fern' });
const base2 = world.client();
const client = { ...base2, conditional: async (route: string, p: unknown, init?: unknown) =>
  route === 'GET /v1/ferrets' ? { status: 200, etag: '"f"', body: [{ id: 'fern', name: 'fern' }] } : route === 'GET /v1/agenda/asks' ? { status: 200, etag: JSON.stringify((init as { query?: unknown })?.query ?? {}), body: world.daemon.pagesFor?.((init as { query?: Record<string, string> })?.query ?? {}) } : await (base2.conditional as (a: string, b: unknown, c?: unknown) => Promise<unknown>)(route, p, init) } as typeof base2;
noteClientDaemon(client as never, 'fy_daemon_scene');
const store = new AskStore();
const answers = new AgendaAnswers(store, () => client, () => undefined, { backend: new MemoryAgendaOutboxBackend(), locks: null });
const runtime = createAgendaRuntime(client, store, answers, { now: () => Date.now(), schedule: () => () => undefined });
const AGENDA_SCREENS = [
  { plugin: 'agenda', id: 'agenda', path: 'agenda', label: 'Agenda' },
  { plugin: 'agenda', id: 'agenda-ask', path: 'agenda/:ferret/:ask', label: 'Ask' },
  { plugin: 'agenda', id: 'agenda-topic', path: 'topic/:topic', label: 'Topic' },
];
const topics = { id: 'topics' };
const shell = {
  runtime: {
    surfaces: [topics],
    listedSurfaces: () => (off ? [] : [topics]),
    standing: () => (off ? { state: 'blocked', reason: 'off' } : { state: 'allowed' }),
    appHook: () => undefined, subscribe: () => () => undefined, version: () => 0, titleOf: (p: string) => p,
    blockedLine: () => undefined, connection: () => ({ kind: 'connected' }), reach: () => ({}), place: () => null,
  },
  views: { screens: new Map() }, routes: { href: () => undefined }, plan: { named: () => undefined, panels: () => [] },
} as never;
const none = () => undefined;
const body = view === 'item' || view === 'topic'
  ? <AskPage ask={view === 'item' ? 'A1' : 'A40'} onBack={none} runtime={runtime} />
  : <PlacesPage onOpen={none} onOpenCard={none} onPlace={none} place={view as Place} runtime={runtime} />;
const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<RouterProvider screens={AGENDA_SCREENS as never} shell={shell}>{body}</RouterProvider>);
