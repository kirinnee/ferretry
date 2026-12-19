/**
 * The browser entry for the four places: the REAL `PlacesPage` under the REAL `ask-list.css` and `places.css` and the
 * design system, over a scripted machine (fake rows only). The scene is a layout check, not the render check on a real daemon.
 *
 *   ?place=requests|inbox|topics|log   which place (default inbox)
 *   ?empty=1                           the machine holds nothing (the "All done" screen)
 *   ?theme=studio-light|studio-dark
 */
import { createRoot } from 'react-dom/client';
import '../../../../app/features/agenda/ask-list.css';
import '../../../../app/features/places/places.css';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { PLACES, type Place } from '../../../../app/lib/places.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const asked = params.get('place');
const place: Place = PLACES.find(each => each === asked) ?? 'inbox';
const empty = params.get('empty') === '1';

const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const row = (n: number, over: Record<string, unknown>) => ({
  id: `A${n}`,
  ref: `^A${n}`,
  type: 'task',
  state: 'open',
  title: `Ask ${n}`,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  from: 'ferret-1',
  raisedBy: 'agent',
  at: ago(n * 7),
  ...over,
});

const OPEN = [
  row(1, {
    type: 'permission',
    title: 'Approve the spec: fast file listing on phone',
    summary: 'Adds a paged read; no new store.',
  }),
  row(2, { type: 'input', urgency: 3, title: 'Enter the 6-digit code GitHub just sent' }),
  row(3, { urgency: 3, title: 'The release login is full and no other login has the same model' }),
  row(4, { type: 'notice', urgency: 0, title: 'CI was red once; fixed by itself' }),
  row(5, { type: 'review', title: 'Look at the new Inbox and tell me if it works' }),
];
const TOPICS = [
  row(40, { type: 'topic', title: 'Phone file speed', from: 'lead', at: ago(12) }),
  row(41, { type: 'topic', title: 'Release 5.0', from: 'lead', at: ago(600) }),
];
const CLOSED = [row(30, { state: 'answered', title: 'Spec approved', at: ago(90) })];
const ARCHIVED = [row(42, { type: 'topic', state: 'archived', title: 'Old login sweep', at: ago(300) })];

const pageOf = (rows: readonly unknown[]) => ({
  v: 1,
  entity: 'ask',
  rows,
  next: null,
  version: 1,
  indexedAt: ago(0),
});

const answerFor = (route: string, query: Record<string, string> | undefined, id: string | undefined): unknown => {
  if (route === 'GET /v1/ferrets') return [];
  if (route === 'GET /v1/topics/:id')
    return {
      id,
      agendas:
        id === 'A40'
          ? [
              { id: 'A1', state: 'open' },
              { id: 'A5', state: 'open' },
            ]
          : [],
    };
  if (route === 'GET /v1/audit') return { records: [], kept: [], keptTotal: 0, unreadable: 0 };
  if (route === 'GET /v1/search')
    return {
      hits: [
        {
          kind: 'ask',
          id: 'A1',
          ferret: 'ferret-1',
          title: 'Approve the spec',
          state: 'open',
          standing: 'open',
          match: { line: 'the spec for fast file listing' },
        },
      ],
      total: 1,
      indexed: { cards: 0, asks: 1 },
    };
  if (empty) return pageOf([]);
  if (query?.type === 'topic') return pageOf(query.state === 'archived' ? ARCHIVED : TOPICS);
  return pageOf(query?.state === 'answered,dismissed' ? CLOSED : OPEN);
};

const client = {
  call: async (route: string, init?: { query?: Record<string, string>; params?: Record<string, string> }) =>
    answerFor(route, init?.query, init?.params?.id),
  conditional: async (route: string, _params: unknown, init?: { query?: Record<string, string> }) => ({
    status: 200,
    etag: `"${JSON.stringify(init?.query ?? {})}"`,
    body: answerFor(route, init?.query, undefined),
  }),
  subscribe: () => () => undefined,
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

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <PlacesPage
      onOpen={() => undefined}
      onOpenCard={() => undefined}
      onPlace={() => undefined}
      place={place}
      runtime={runtime}
    />,
  );
