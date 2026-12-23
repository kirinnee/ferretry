/**
 * The browser entry for "every page at a phone's width" (U-M): the REAL `App` over the REAL generated surfaces (every
 * shipped plugin's own app half, its own stylesheet) and ONE FAKE machine whose daemon answers from `mobile-fake-daemon.ts`.
 * No daemon, no network. Everything on screen is fake data.
 *
 *   /d/ws/ferrets/zoe       a ferret's page     /d/ws/agenda   /d/ws/board   /d/ws/projects   /d/ws/insights
 *   /d/ws/settings[/<plugin>/<tab>]            /settings (this device)      /pair (the pairing page)
 *   ?holdRuntimes=<ms>      GET /v1/runtimes answers that many ms late (a machine that is slow to say what can run)
 *   ?noRuntimes=1           GET /v1/runtimes lists none (a machine with no login yet: New ferret offers "Add a login")
 *   ?holdProjects=<ms>      GET /v1/projects answers that many ms late (a machine that is slow to say what is registered)
 *   ?holdFerrets=<ms>       GET /v1/ferrets answers that many ms late (a machine whose ferret list is slow: the drawer's list is reading)
 *   ?project=1              the ferret page's ferret is filed under the registered project (Info › Project)
 *   ?busy=<ferret>          that ferret's turn is running (its composer is the busy one: Interrupt & send)
 *   ?title=<text>           the ferret page's ferret carries that task name (the header's name panel)
 *   ?theme=<family>-<mode>      ?style=<id>&palette=<id>&mode=light|dark (open wearing a look)      ?longProject=1 (one project named by a single long word)
 *   ?look=default           a fresh browser's own look (Paint); every other scene starts on Studio by name (support/browser/studio-start.ts)
 *
 * `window.__fakeRequests` lists every path the page asked for that the fake daemon has no answer for (a probe aid).
 */
import { createRoot } from 'react-dom/client';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { type DaemonlessPorts, registeredDaemonless, registeredPasskey } from '../../../src/connect/provides.ts';
import { WebCryptoRelayCrypto } from '../../../src/session/webcrypto.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { THEME_PREFERENCES_KEY, ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { answerFor, CONVERSATION_ROWS } from './mobile-fake-daemon.ts';
import { conversationSync } from './conversation-sync.ts';
import { budgetNoticeText } from '../../../../plugins/usage/daemon/lib/budget/notice.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const surfaces = generated.surfaces;

const NOTICES = (() => {
  const anchor = { id: 's1', name: 'hadi', agent: 'work' };
  const base = { anchor, login: 'work', period: 'daily' as const, spentUsd: 27.45, hardUsd: 20, resetsAtMs: Date.parse('2026-12-24T00:00:00Z'), timeZone: 'America/Los_Angeles', stopped: [anchor, { id: 's2', name: 'marin', agent: 'work' }], failed: [] as never[], alternative: 'home' };
  const weekly = { ...base, login: 'a-login-id-of-32-characters-xxxx', alternative: 'another-32-character-login-id-xx', period: 'weekly' as const, hardUsd: 120, spentUsd: 131.5, resetsAtMs: Date.parse('2026-12-28T08:00:00Z'), stopped: [] as never[] };
  return [
    { id: 'A101', notice: budgetNoticeText(base, 'fy', 'this machine', 'America/Los_Angeles'), at: 3 },
    { id: 'A102', notice: budgetNoticeText(weekly, 'fy', 'this machine', 'America/Los_Angeles'), at: 9 },
  ].map(entry => {
    const why = entry.notice.body;
    return { ...entry, why, summary: why.replace(/\s+/gu, ' ').trim().slice(0, 160) };
  });
})();
const noticeRow = (entry: (typeof NOTICES)[number]) => ({
  id: entry.id, ref: `^${entry.id}`, type: 'notice', state: 'open', title: entry.notice.title, urgency: 1, waiting: 'owner',
  about: { kind: 'machine' }, from: 'usage', raisedBy: 'daemon', raiser: 'usage',
  at: new Date(Date.now() - entry.at * 60_000).toISOString(), summary: entry.summary,
});
const unanswered: string[] = [];
(window as unknown as { __fakeRequests: string[] }).__fakeRequests = unanswered;

/** The routes a `?hold…=<ms>` parameter answers late, with how late. */
const held: Readonly<Record<string, number>> = {
  '/v1/runtimes': Number(params.get('holdRuntimes') ?? 0),
  '/v1/projects': Number(params.get('holdProjects') ?? 0),
  '/v1/ferrets': Number(params.get('holdFerrets') ?? 0),
};

const transport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces));
  if (params.get('noRuntimes') === '1' && request.method === 'GET' && request.path === '/v1/runtimes')
    return json({ format: 'present', runtimes: [] });
  // `?holdRuntimes=<ms>` / `?holdProjects=<ms>`: a read arrives late, so a page that waits for it is on screen while it does.
  if ((held[request.path] ?? 0) > 0 && request.method === 'GET')
    return new Promise(resolve =>
      window.setTimeout(
        () => resolve(answerFor(request) ?? json({ code: 'not_found', error: 'no answer' }, 404)),
        held[request.path],
      ),
    );
  // `?unlock=1`: the machine asks for a passkey on opening, so the app's real unlock prompt is on screen.
  if (params.get('unlock') === '1' && request.path !== '/v1/health' && !request.path.startsWith('/v1/access'))
    return json({ code: 'unlock_required', error: 'this machine asks for a passkey' }, 401);
  // `?question=1`: the ferret is waiting on a question, so the folded question line and its form are on screen.
  if (params.get('question') === '1' && /^\/v1\/ferrets\/[^/]+\/question$/u.test(request.path))
    return json({
      question: {
        format: 1,
        toolUseId: 'toolu_scene',
        header: 'Fix',
        text: 'Which fix should I apply to the redirect loop?',
        options: [
          { label: 'Patch the guard', description: 'Smallest change; keeps the old behaviour' },
          { label: 'Rewrite the reader', description: 'Cleaner, but touches more files' },
          { label: 'Leave it' },
        ],
        multiple: false,
        askedAt: new Date(Date.UTC(2026, 10, 17, 19, 55)).toISOString(),
      },
    });
  // `?busy=<ferret>`: that ferret is mid-turn, so its composer is the busy one.
  if (request.method === 'GET' && request.path === `/v1/ferrets/${params.get('busy') ?? ''}/prompt`)
    return json({ turnState: 'working', turnStateAt: new Date().toISOString() });
  if (request.method === 'GET' && request.path === '/v1/agenda/asks')
    return json({ v: 1, entity: 'ask', rows: NOTICES.map(noticeRow), next: null, version: 1, indexedAt: new Date().toISOString() });
  const one = /^\/v1\/agenda\/asks\/(A10[12])$/u.exec(request.path);
  if (request.method === 'GET' && one !== null) {
    const entry = NOTICES.find(each => each.id === one[1]);
    if (entry !== undefined) return json({ ...noticeRow(entry), why: entry.why, version: 1 });
  }
  const answer = answerFor(request);
  // `?model=<id>&effort=<word>&fast=1` re-words the ferret's model readout, so a phone can be shown the longest one.
  // `?title=<text>` re-titles the ferret the same way, so the header can be shown a given task name.
  if (answer !== undefined && /^\/v1\/ferrets\/[^/]+$/u.test(request.path) && typeof answer.body === 'object') {
    const model = params.get('model');
    const effort = params.get('effort');
    const title = params.get('title');
    return {
      ...answer,
      body: {
        ...(answer.body as object),
        ...(title === null ? {} : { title }),
        ...(model === null ? {} : { model }),
        ...(effort === null ? {} : { effort }),
        ...(params.get('fast') === '1' ? { fast: true } : {}),
        // `?project=1` files the ferret under the board's one registered project (the id the fake board and registry hand out).
        ...(params.get('project') === '1' ? { projectId: '9f3c2a54-7b1e-4d6a-9c11-2f8e77d3b901' } : {}),
      },
    };
  }
  if (answer !== undefined) return answer;
  unanswered.push(`${request.method} ${request.path}`);
  // A route this scene has no answer for is a plain refusal, which every page already draws as "nothing here".
  return json({ code: 'not_found', error: 'the fake machine has no answer' }, 404);
});
const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
list.add({ daemon: 'ws', machine: 'workshop-host', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
const crypto = new WebCryptoRelayCrypto();
const unreachable = async (): Promise<never> => {
  throw new Error('this scene pairs with nothing');
};
const daemonlessPorts: DaemonlessPorts = {
  crypto,
  subtle: window.crypto.subtle,
  indexedDB: window.indexedDB,
  now: () => Date.now(),
  after: (delayMs, run) => void window.setTimeout(run, delayMs),
  daemons: list,
  pairDirect: unreachable,
  pair: unreachable,
  hostedRelay: async () => ({ kind: 'undetermined', reason: 'this scene reads no relay directory' }),
};
// The REAL passkey prompt (Access's), over a browser that has no passkey for this machine.
const passkey = registeredPasskey(surfaces, {
  clientOf: (daemon, plugin) => runtime.client(daemon, plugin),
  daemons: list,
  origin: window.location.origin,
  credentials: {
    create: async () => Promise.reject(new DOMException('no passkey here', 'NotAllowedError')),
    get: async () => Promise.reject(new DOMException('no passkey here', 'NotAllowedError')),
  },
});
const runtime: ShellRuntime = new ShellRuntime({
  appVersion: generated.appVersion,
  surfaces,
  daemons: list,
  connect: async () => transport,
  passkey: () => passkey.passkey,
  daemonless: { views: registeredDaemonless(surfaces, daemonlessPorts).views, location: () => window.location.href },
  address: window,
});
// `?style=<id>&palette=<id>&mode=light|dark`: open the app already wearing that look (the stored preference the picker would write).
conversationSync(runtime, CONVERSATION_ROWS);

const storage = memoryStore();
startOnStudio(storage);
if (params.get('style') !== null)
  writeRecord(storage, THEME_PREFERENCES_KEY, {
    style: params.get('style'),
    palette: params.get('palette') ?? 'studio',
    mode: params.get('mode') ?? 'light',
    textScale: 'default',
  });

const themes = new ThemePreferenceStore(storage);
// A sweep changes the look on the LIVE page through this store, as the picker does (no reload per look).
(window as unknown as { __fyThemes: ThemePreferenceStore }).__fyThemes = themes;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <App
      runtime={runtime}
      themes={themes}
      layouts={new DeviceLayoutStore(storage)}
      browser={window}
      scroll={new ScrollMemory(null)}
    />,
  );
