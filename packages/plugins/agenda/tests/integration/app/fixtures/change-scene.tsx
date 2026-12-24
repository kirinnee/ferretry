/** Throwaway scene: the REAL AskPage for the Board's plan question, over a scripted machine (made-up words). */
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import '../../../../app/features/agenda/ask-page.css';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { createAgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { noteClientDaemon } from '../../../../../../app/src/connect/daemon-of.ts';
import { memoryHeldStore } from '@ferretry/kernel/manifest';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const OPTIONS = [
  { id: 'approve', label: 'Approve', detail: 'The spec is right: start the work.' },
  { id: 'change', label: 'Change', detail: 'It needs changes.' },
  { id: 'not-now', label: 'Not now' },
];
const ACTION = { type: 'choice', options: OPTIONS, recommended: 'approve', why: 'Approve starts the work.' };
const ROUND = {
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Approve the spec of Badge colour',
    topic: 'A7',
    premise: '&F1 has a spec (version 1) that needs your yes.',
    context: '',
    whereWeAre: '&F1 waits at spec version 1.',
    links: { tasks: ['F1'], artifacts: [] },
    rounds: [{ action: ACTION, after: 'Approve starts the work.' }],
  },
  action: ACTION,
};
const ASK = {
  id: 'A9',
  ref: '^A9',
  type: 'agenda',
  state: 'open',
  title: 'Approve the spec of Badge colour',
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  raisedBy: 'agent',
  at: '2026-12-09T10:09:00.000Z',
  why: 'Why 9',
  version: 1,
  raiser: 'board',
};
const none = { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: '2026-12-09T10:00:00.000Z' };
const base = {
  heldStore: memoryHeldStore({ now: () => Date.now() }),
  keeps: () => true,
  subscribe: () => () => undefined,
  call: async (route: string) => {
    if (route === 'GET /v1/agenda/asks/:ask') return ASK;
    if (route === 'GET /v1/agenda/asks/:ask/:child') return none;
    if (route === 'GET /v1/agendas/:id') return ROUND;
    if (route === 'POST /v1/agendas/:id/answer') return { answered: true };
    if (route === 'GET /v1/ferrets') return [];
    throw Object.assign(new Error(`not served here: ${route}`), { status: 404 });
  },
  conditional: async (route: string) => {
    if (route === 'GET /v1/ferrets') return { status: 200, etag: '"f"', body: [] };
    return { status: 200, etag: '"x"', body: none };
  },
};
const client = base as never;
noteClientDaemon(client, 'fy_daemon_scene');
const store = new AskStore();
const answers = new AgendaAnswers(store, () => client, () => undefined, { backend: new MemoryAgendaOutboxBackend(), locks: null });
const runtime = createAgendaRuntime(client, store, answers, { now: () => Date.now(), schedule: () => () => undefined });
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <RouterProvider>
      <AskPage ask="A9" onBack={() => undefined} runtime={runtime} />
    </RouterProvider>,
  );
