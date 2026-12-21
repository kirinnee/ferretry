/**
 * The browser entry for "What changed": the REAL `AskPage` of a topic or an agenda, with the control opened over a scripted
 * machine (fake text only), under the real `ask-list.css`, `what-changed.css` and the design system. A layout check, not the
 * render check on a real daemon.
 *
 *   ?kind=topic|agenda   which page (default topic)
 *   ?theme=studio-light|studio-dark
 *   ?rewrite=1           the page is open on a version written ONCE (no control); `window.fyRewrite()` is the machine's first rewrite
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import '../../../../app/features/agenda/ask-list.css';
import '../../../../app/features/changes/what-changed.css';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AGENDA_QUERY } from '../../../../app/lib/ask-find.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const kind = params.get('kind') === 'agenda' ? 'agenda' : 'topic';
const id = kind === 'topic' ? 'A40' : 'A41';
/** `?rewrite=1`: nothing was rewritten yet; `fyRewrite` is the first rewrite, a premise-only one (the row's title and time stay). */
let written = params.get('rewrite') === '1' ? 1 : 2;
const row = (summary: string) => ({
  id,
  ref: `^${id}`,
  type: kind,
  state: 'open',
  title: kind === 'topic' ? 'Phone file speed' : 'Approve the file-open spec',
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  from: 'lead',
  raisedBy: 'agent',
  at: AT,
  summary,
});
const AT = new Date().toISOString();
const STAMP = { etag: `${id}.v1`, at: new Date(Date.now() - 3_600_000).toISOString() };

const TOPIC = (premise: string, status: string, extra: unknown[]) => ({
  title: 'Phone file speed',
  premise,
  context: '',
  tabs: [{ id: 'status', title: 'Status', type: 'status', body: status }, ...extra],
});
const NOW_TOPIC = TOPIC(
  'Opening a file on the phone should feel instant.\n\nWe measure it on **five** phones now.',
  'At risk. The cache slipped to next week.\n\nNo blockers.',
  [{ id: 'risks', title: 'Risks', type: 'risks', body: 'The cache may not fit the oldest phone.' }],
);
const OLD_TOPIC = TOPIC(
  'Opening a file on the phone should feel instant.\n\nWe measure it on three phones.',
  'On track. The cache lands this week.\n\nNo blockers.',
  [],
);
const AGENDA = (premise: string, whereWeAre: string) => ({
  title: 'Approve the file-open spec',
  topic: 'A40',
  premise,
  context: '',
  whereWeAre,
  rounds: [{ action: { type: 'got-it' }, after: 'The lead carries on.' }],
  links: { tasks: [], artifacts: [] },
});

const full = {
  id,
  ref: `^${id}`,
  type: kind,
  state: 'open',
  title: kind === 'topic' ? 'Phone file speed' : 'Approve the file-open spec',
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  from: 'lead',
  raisedBy: 'agent',
  at: AT,
  why: 'The words of the page.',
  version: 2,
};

const answerFor = (route: string): unknown => {
  switch (route) {
    case 'GET /v1/agenda/asks/:ask':
      return { ...full, version: written, why: written === 1 ? 'Once.' : full.why };
    case 'GET /v1/ferrets':
      return [];
    case 'GET /v1/topics/:id':
      return written === 1
        ? { id, etag: `${id}.v1`, topic: OLD_TOPIC }
        : { id, etag: `${id}.v2`, previous: STAMP, topic: NOW_TOPIC };
    case 'GET /v1/topics/:id/previous':
      return { ...STAMP, id, of: `${id}.v2`, topic: OLD_TOPIC };
    case 'GET /v1/agendas/:id':
      return written === 1
        ? { id, etag: `${id}.v1`, agenda: AGENDA('The spec is written.', 'The build is ready.') }
        : {
            id,
            etag: `${id}.v2`,
            previous: STAMP,
            agenda: AGENDA(
              'The spec is written and **reviewed by two people**.',
              'The build is ready and the first phone passes.',
            ),
          };
    case 'GET /v1/agendas/:id/previous':
      return { ...STAMP, id, of: `${id}.v2`, agenda: AGENDA('The spec is written.', 'The build is ready.') };
    default:
      return {
        v: 1,
        entity: 'ask',
        rows: params.get('rewrite') === '1' ? [row('Once.')] : [],
        next: null,
        version: written,
        indexedAt: new Date().toISOString(),
      };
  }
};

/** The listeners of `asks.v2.changed`: `fyRewrite` is the machine saying an ask was rewritten. */
const heard = new Set<() => void>();
const client = {
  call: async (route: string) => {
    const answer = answerFor(route);
    // The SETTLED signal: the stamp of the version written once was read and answered ("no previous version"), so a test that
    // asserts "no control" asserts it of a page that has finished reading, not of one still reading.
    if (written === 1 && (route === 'GET /v1/topics/:id' || route === 'GET /v1/agendas/:id'))
      document.documentElement.dataset.settledV1 = '';
    return answer;
  },
  conditional: async (route: string) => ({ status: 200, etag: '"x"', body: answerFor(route) }),
  subscribe: (_event: unknown, listener: () => void) => {
    heard.add(listener);
    return () => void heard.delete(listener);
  },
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

Object.assign(window, {
  // A rewrite that leaves the list row exactly as it was (its title, time and summary): only the event says it happened.
  fyRewrite: (): void => {
    written = 2;
    for (const listener of [...heard]) listener();
  },
});

const root = document.getElementById('root');
// The page opens on a list that already holds the row (so the rewrite below is a change of a row it shows, not its first arrival).
if (params.get('rewrite') === '1') await runtime.store.read(runtime.connection.daemonId, runtime.client, AGENDA_QUERY);
if (root !== null)
  createRoot(root).render(
    <RouterProvider>
      <AskPage ask={id} onBack={() => undefined} runtime={runtime} />
    </RouterProvider>,
  );
