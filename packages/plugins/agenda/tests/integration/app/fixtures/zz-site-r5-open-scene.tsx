/**
 * THROWAWAY (never merged), for the website: ONE OPENED ITEM of the Inbox, as the real app draws it: the REAL `AskPage` (its one-line head,
 * what is asked and its answers) and, in the slot the page offers for it (`agenda.conversation`), the REAL message box (Conversation's
 * `Composer`, the phone's), over a scripted machine. MADE-UP words only.
 *
 *   ?theme=studio-light|studio-dark
 *
 * Round 4 (base 6e391bc0d5). Said plainly: the real app fills that slot with Conversation's whole chat screen, which also draws Nova's
 * transcript above the box; this scene places the box alone there (the component and its props are the chat page's own).
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { ConversationClientProvider } from '../../../../../conversation/app/client.ts';
import { Composer } from '../../../../../conversation/app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../../conversation/app/composer/drafts.ts';
import { daemonConnection as chatConnection } from '../../../../../conversation/app/composer/seam.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import { AgendaClientContext } from '../../../../app/lib/agenda-client-context.tsx';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
html.dataset.theme = theme;
const fill = document.createElement('style');
fill.textContent = 'html, body, #root { height: 100%; margin: 0; }';
document.head.append(fill);
const phone = window.matchMedia('(max-width: 767px)').matches;

const DAEMON = 'fy_daemon_scene';
const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

/** The first item of the Inbox list, whole: Nova's push, on the topic "Release 2.0". One story, Thursday Oct 29. */
const ASK = {
  id: 'A1',
  ref: '^A1',
  type: 'permission',
  state: 'open',
  title: 'Nova wants to push the release branch',
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  from: 'nova',
  raisedBy: 'agent',
  at: ago(7),
  summary: 'Tests passed on all 3 targets.',
  why: 'Tests passed on all 3 targets. The branch holds the CSV export and the yearly report page.',
  recommendation: 'Approve — all three test runs passed',
  howToResolve: 'Say whether I may push the release branch tonight.',
  context: 'Kai wrote the plan and Nova reviewed it. The export is built and waits for a check.',
  version: 1,
};

const LIST = [
  ASK,
  { id: 'A6', ref: '^A6', type: 'agenda', state: 'open', title: 'Mika asks which login the export should use', urgency: 1, waiting: 'owner', about: { kind: 'machine' }, from: 'mika', raisedBy: 'agent', at: ago(42) },
  { id: 'A7', ref: '^A7', type: 'agenda', state: 'open', title: 'Which login should Nova use tonight?', urgency: 1, waiting: 'owner', about: { kind: 'machine' }, from: 'nova', raisedBy: 'agent', at: ago(49) },
];

const refused = (): never => {
  throw Object.assign(new Error('refused'), { status: 404, code: 'refused' });
};
const answerFor = (route: string, init?: { query?: Record<string, string>; params?: Record<string, string> }): unknown => {
  const id = init?.params?.id ?? init?.params?.ask;
  if (route === 'GET /v1/agenda/asks/:ask') return id === 'A1' ? ASK : refused();
  // The item's own tabs and messages: none in this story.
  if (route === 'GET /v1/agenda/asks/:ask/:child')
    return { v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: ago(0) };
  if (route === 'GET /v1/ferrets') return [];
  if (route === 'GET /v1/ferrets/:ferretId/fs') return { entries: [] };
  if (route === 'GET /v1/ferrets/:ferretId/agenda-mode') return { enabled: true, restartRequired: false, note: 'ok' };
  if (route === 'GET /v1/topics/:id') return { id, agendas: id === 'A43' ? [{ id: 'A1', state: 'open' }] : [] };
  if (route === 'GET /v1/agendas/:id') return { etag: `${id ?? 'A'}.v1`, action: { type: 'got-it' } };
  if (route === 'GET /v1/audit') return { records: [], kept: [], keptTotal: 0, unreadable: 0 };
  if (route === 'GET /v1/search') return { hits: [], total: 0, indexed: { cards: 0, asks: 0 } };
  if (route === 'POST /v1/push/seen') return { cleared: true, tags: [] };
  if (route === 'POST /v1/agendas/:id/answer') return { answered: true };
  if (route === 'GET /v1/agenda/asks' && init?.query !== undefined)
    return {
      v: 1,
      entity: 'ask',
      rows: init.query.type === 'topic'
        ? [{ id: 'A43', ref: '^A43', type: 'topic', state: 'open', title: 'Release 2.0', urgency: 1, waiting: 'owner', about: { kind: 'machine' }, at: ago(180) }]
        : LIST,
      next: null,
      version: 1,
      indexedAt: ago(0),
    };
  return refused();
};

const client = {
  call: async (route: string, init?: { query?: Record<string, string>; params?: Record<string, string> }) =>
    answerFor(route, init),
  conditional: async (route: string, _params: unknown, init?: { query?: Record<string, string> }) => ({
    status: 200,
    etag: `"${JSON.stringify(init?.query ?? {})}"`,
    body: answerFor(route, { query: init?.query }),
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
  connection: daemonConnection({ daemonId: DAEMON }),
  name: 'This machine',
  clearPort: { clientFor: () => undefined },
} as unknown as AgendaRuntime;

// ─── the message box: Conversation's own Composer over a client that answers nothing dangerous ─────────────────────
class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}
const chatClient = { call: async () => ({}), subscribe: () => () => undefined } as never;
const drafts = new DaemonDraftStore(new MemoryStorage());
const api = {
  send: async () => ({ disposition: 'queued' }) as never,
};

/** What the slot draws: the box alone, as the chat page props it under an item (the chip is hidden there by the ask page's own CSS). */
function MessageBox() {
  return (
    <ConversationClientProvider client={chatClient}>
      <Composer
        api={api}
        compact={phone}
        daemon={chatConnection(DAEMON)}
        draftSlot="A1"
        draftStore={drafts}
        ferretId="nova"
        placeholder="Reply to Nova…"
      />
    </ConversationClientProvider>
  );
}

const root = document.getElementById('root');
if (root === null) throw new Error('no root');
createRoot(root).render(
  <RouterProvider screens={[]}>
    <WithSlotPanels slots={{ 'agenda.conversation': [{ plugin: 'conversation', id: 'agenda-conversation', view: MessageBox }] }}>
      <AgendaClientContext.Provider value={client as never}>
        {/* The item fills the place it is given (on a phone: the whole screen). The 12 px around it are the picture's air. */}
        <div
          data-site="open"
          style={{ boxSizing: 'border-box', display: 'flex', flexDirection: 'column', height: '100%', padding: 12 }}
        >
          <AskPage ask="A1" onBack={() => undefined} runtime={runtime} />
        </div>
      </AgendaClientContext.Provider>
    </WithSlotPanels>
  </RouterProvider>,
);
