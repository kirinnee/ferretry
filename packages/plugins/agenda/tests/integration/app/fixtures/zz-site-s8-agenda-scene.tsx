/**
 * The browser entry for the four places: the REAL `PlacesPage` under the REAL `ask-list.css` and `places.css` and the
 * design system, over a scripted machine (fake rows only). The scene is a layout check, not the render check on a real daemon.
 *
 *   ?place=requests|inbox|topics|log   which place (default inbox)
 *   ?empty=1                           the machine holds nothing (the "All done" screen)
 *   ?cut=1                             the open read has more behind it (the tab counts say "n+")
 *   ?stale=1                           an agenda's round changes after its row was drawn (a tap is refused: "This changed.")
 *   ?theme=studio-light|studio-dark
 */
import { createRoot } from 'react-dom/client';
import '../../../../app/features/agenda/ask-list.css';
import '../../../../app/features/places/places.css';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { PLACES, type Place } from '../../../../app/lib/places.ts';

const params = new URLSearchParams(window.location.search);
const themeName = params.get('theme') ?? 'studio-light';
const htmlEl = document.documentElement;
htmlEl.dataset.style = 'studio';
htmlEl.dataset.palette = 'studio';
htmlEl.dataset.mode = themeName.endsWith('dark') ? 'dark' : 'light';
htmlEl.dataset.theme = themeName;
document.body.style.margin = '0';
const asked = params.get('place');
const place: Place = PLACES.find(each => each === asked) ?? 'inbox';
const empty = params.get('empty') === '1';
const cut = params.get('cut') === '1';
const stale = params.get('stale') === '1';
/** How many times each agenda has been read: the first read draws the button, a later one is the tap's. */
const reads = new Map<string, number>();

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
  row(1, { type: 'permission', title: 'Nova wants to push the release branch', summary: 'Tests passed on all 3 targets.', from: 'nova' }),
  row(2, { type: 'input', urgency: 3, title: 'Enter the 6-digit code sent to your phone', from: 'kai' }),
  row(3, { urgency: 3, title: 'The first login is nearly full: let Kai switch to the second?', from: 'kai' }),
  row(5, { type: 'review', title: 'Look at the new invoice page and tell Mika if it works', from: 'mika' }),
  row(6, { type: 'agenda', title: 'Mika finished the invoice export', summary: 'Tested on 40 sample invoices.', from: 'mika' }),
  row(7, { type: 'agenda', title: 'Which login should Nova use tonight?', summary: 'The second has the most room left.', from: 'nova' }),
];
const TOPICS = [
  row(40, { type: 'topic', title: 'Invoice export rewrite', from: 'kai', at: ago(25) }),
  row(41, { type: 'topic', title: 'Move billing to the new database', from: 'kai', at: ago(600) }),
  row(43, { type: 'topic', title: 'Release 2.0', from: 'nova', at: ago(2900) }),
];
const CLOSED = [row(30, { state: 'answered', title: 'Spec approved', at: ago(90) })];
const ARCHIVED = [row(42, { type: 'topic', state: 'archived', title: 'Old login sweep', at: ago(300) })];

const pageOf = (rows: readonly unknown[]) => ({
  v: 1,
  entity: 'ask',
  rows,
  next: cut ? 'c1' : null,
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
              { id: 'A6', state: 'open', waiting: 'owner', action: 'got-it' },
              { id: 'A7', state: 'open', waiting: 'owner', action: 'choice' },
            ]
          : [],
    };
  if (route === 'GET /v1/agendas/:id') {
    const seen = (reads.get(id ?? '') ?? 0) + 1;
    reads.set(id ?? '', seen);
    // A7's writer rewrites the round after the row was drawn when ?stale=1: the tap's read no longer says what was shown.
    if (id === 'A7')
      return {
        etag: stale && seen > 1 ? 'A7.v2' : 'A7.v1',
        action: { type: 'choice', recommended: stale && seen > 1 ? 'second' : 'first' },
      };
    return { etag: 'A6.v1', action: { type: 'got-it' } };
  }
  if (route === 'POST /v1/agendas/:id/answer') {
    if (stale) throw Object.assign(new Error('the agenda changed'), { status: 409, code: 'ask_changed' });
    return { answered: true };
  }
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
