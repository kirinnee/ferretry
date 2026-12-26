/**
 * THROWAWAY (never merged), for the website: the REAL `PlacesPage` (THE ONE INBOX: requests as the first group, one line of filters, the agenda
 * items under it) over a scripted machine, MADE-UP rows only. It is a layout picture, not the render check on a real daemon.
 *
 *   ?story=agenda        (default) the segment 8 story: two Requests on top, then Nova's push, Mika's login question, Nova's login question
 *   ?story=approve       the segment 6 card: seven plugin approvals only (no Request, no login question, no line above)
 *   ?story=approve6      the same card with the Inbox's one line above six rows
 *   ?theme=studio-light|studio-dark
 *
 * Round 4d (26 Dec 2026, base 6e391bc0d5): the segment 6 card shot again, tall and filled. Round 4 (base 6e391bc0d5): the Agenda's own CSS is NOT imported here again. The app's stylesheet already carries every plugin's `styles.css`
 * (styles/index.css) and then the design system; importing a sheet here again would put it AFTER the design system and hide a rule that wins.
 */
import { createRoot } from 'react-dom/client';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';

const params = new URLSearchParams(window.location.search);
const themeName = params.get('theme') ?? 'studio-light';
const htmlEl = document.documentElement;
htmlEl.dataset.style = 'studio';
htmlEl.dataset.palette = 'studio';
htmlEl.dataset.mode = themeName.endsWith('dark') ? 'dark' : 'light';
htmlEl.dataset.theme = themeName;
document.body.style.margin = '0';
const story = params.get('story') ?? 'agenda';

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
  from: 'kai',
  raisedBy: 'agent',
  at: ago(n * 7),
  ...over,
});

/** One story, Thursday Oct 29: Kai is the lead (claude-opus-5-6), Nova reviews (claude-opus-5-6), Mika tests (gpt-6.2-sol). */
const AGENDA = [
  // Requests (they stop work): a secure entry, and an interrupt-now question about a full login.
  row(2, { type: 'input', urgency: 3, title: 'Enter the 6-digit code sent to your phone', from: 'nova' }),
  row(3, { urgency: 3, title: 'The first login is nearly full: let Kai switch to the second?', from: 'kai' }),
  // The agenda items under the heading "Agenda": the same three as in rounds 2 and 3.
  row(1, { type: 'permission', title: 'Nova wants to push the release branch', summary: 'Tests passed on all 3 targets.', from: 'nova', at: ago(7) }),
  // Mika is building the CSV export on the board (Doing); this is a question about that job, not a "finished".
  row(6, { type: 'agenda', title: 'Mika asks which login the export should use', summary: 'The test with 10,000 invoices is next.', from: 'mika' }),
  row(7, { type: 'agenda', title: 'Which login should Nova use tonight?', summary: 'The second has the most room left.', from: 'nova' }),
];
/**
 * A plugin a ferret saved: the daemon's own ask ("Approve the plugin <id>?", review.ts `reviewTitle`), from Kai. Made-up ids only.
 * One id is long (27 characters, under the daemon's cut of 28), so its title takes the two lines the row allows: with whole rows
 * and 12 px of air, that is what fills the card. Ages rise down the list, the newest first.
 */
const approve = (n: number, id: string, minutes: number): unknown =>
  row(n, { urgency: 2, title: `Approve the plugin ${id}?`, from: 'kai', raisedBy: 'daemon', at: ago(minutes) });
const APPROVALS = [
  approve(1, 'habit-tracker', 4),
  approve(2, 'pomodoro-timer', 11),
  approve(3, 'markdown-notes', 18),
  approve(4, 'quote-of-the-day', 26),
  approve(5, 'dark-timeline', 33),
  approve(6, 'daily-standup-notes-summary', 41),
  approve(7, 'reading-list', 52),
] as const;
/** ?story=approve : the seven rows alone (no line above). ?story=approve6 : six rows under the Inbox's one line. */
const OPEN: readonly unknown[] =
  story === 'approve' ? [...APPROVALS] : story === 'approve6' ? [...APPROVALS.slice(0, 6)] : AGENDA;
/** The five topics Kai leads, newest started first (the place's own order, `-at`): the Topics tab of Kai's chat lists the same five. */
const TOPICS = [
  row(40, { type: 'topic', title: 'Invoice CSV export', at: ago(25) }),
  row(45, { type: 'topic', title: 'Yearly invoice report', at: ago(60) }),
  row(43, { type: 'topic', title: 'Release 2.0', at: ago(180) }),
  row(44, { type: 'topic', title: 'Login budgets', at: ago(600) }),
  row(41, { type: 'topic', title: 'Move billing to new database', at: ago(2900) }),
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

/** Which topic each agenda item hangs on, so a row's quiet line names the job it belongs to. */
const AGENDAS_OF: Readonly<Record<string, readonly unknown[]>> = {
  A40: [{ id: 'A6', state: 'open', waiting: 'owner', action: 'choice' }],
  A43: [{ id: 'A1', state: 'open' }],
  A44: [{ id: 'A7', state: 'open', waiting: 'owner', action: 'choice' }],
};

const refused = (): never => {
  throw Object.assign(new Error('refused'), { status: 404, code: 'refused' });
};

const answerFor = (route: string, query: Record<string, string> | undefined, id: string | undefined): unknown => {
  if (route === 'GET /v1/ferrets') return [];
  if (route === 'GET /v1/topics/:id') return { id, agendas: story === 'agenda' ? (AGENDAS_OF[id ?? ''] ?? []) : [] };
  if (route === 'GET /v1/agendas/:id')
    return id === 'A6' || id === 'A7'
      ? { etag: `${id ?? 'A'}.v1`, action: { type: 'choice', recommended: 'first' } }
      : { etag: `${id ?? 'A'}.v1`, action: { type: 'got-it' } };
  if (route === 'POST /v1/agendas/:id/answer') return { answered: true };
  if (route === 'GET /v1/audit') return { records: [], kept: [], keptTotal: 0, unreadable: 0 };
  if (route === 'GET /v1/search') return { hits: [], total: 0, indexed: { cards: 0, asks: 0 } };
  if (route === 'POST /v1/push/seen') return { cleared: true, tags: [] };
  if (query?.type === 'topic') return pageOf(query.state === 'archived' ? ARCHIVED : TOPICS);
  if (query?.state === 'answered,dismissed') return pageOf(CLOSED);
  if (query === undefined) return refused();
  return pageOf(OPEN);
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
  answers: new AgendaAnswers(store, () => client as never, () => undefined, {
    backend: new MemoryAgendaOutboxBackend(),
  }),
  connection: daemonConnection({ daemonId: 'fy_daemon_scene' }),
  name: 'This machine',
  clearPort: { clientFor: () => undefined },
} as unknown as AgendaRuntime;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    // The 12 px above the page are the picture's air (plain page: on a phone the Inbox starts at the window's top edge).
    <div data-site="inbox" style={{ paddingTop: 12 }}>
      <PlacesPage onOpen={() => undefined} onOpenCard={() => undefined} runtime={runtime} />
    </div>,
  );
