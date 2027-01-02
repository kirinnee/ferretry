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
 *   ?zoe=pinned|helpers     zoe's row is pinned / zoe has two helpers (the sub-ferrets' chevron)
 *   ?asks=<n>               only n open items, all needing the owner (the agenda number under the box)
 *   ?agenda=off             the machine's Agenda plugin is off (the Inbox page without an Agenda); `window.__switchAgenda(on)` throws the switch while the page is open
 *   ?layout=<name>          a layout this device saved before (right-board: the column holds another screen on the right; held-nothing; phone-right: a phone
 *                           override that moves the column right; never: "Never" for the column beside the page); absent = nothing saved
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
import { DeviceLayoutStore, storedOverrides } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import type { LayoutOverrides } from '../../../src/layout/layout.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { THEME_PREFERENCES_KEY, ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { answerFor, CONVERSATION_ROWS } from './mobile-fake-daemon.ts';
import { conversationSync } from './conversation-sync.ts';
import { u3Answer } from './zz-u3-machine.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const surfaces = generated.surfaces;

const unanswered: string[] = [];
(window as unknown as { __fakeRequests: string[] }).__fakeRequests = unanswered;
(window as unknown as { __switchAgenda: (on: boolean) => void }).__switchAgenda = (on: boolean) => {
  agendaOn = on;
  pluginsGeneration += 1;
  transport.openFeed();
  transport.emit({ name: 'kernel.plugins-changed', payload: { generation: pluginsGeneration } });
};

/** The routes a `?hold…=<ms>` parameter answers late, with how late. */
const held: Readonly<Record<string, number>> = {
  '/v1/runtimes': Number(params.get('holdRuntimes') ?? 0),
  '/v1/projects': Number(params.get('holdProjects') ?? 0),
  '/v1/ferrets': Number(params.get('holdFerrets') ?? 0),
};

/** Whether the machine's Agenda is on; `window.__switchAgenda` flips it and says so as the daemon does (`kernel.plugins-changed`). */
let agendaOn = params.get('agenda') !== 'off';
let pluginsGeneration = 1;

const transport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, agendaOn ? {} : { agenda: { on: false } }));
  if (params.get('noRuntimes') === '1' && request.method === 'GET' && request.path === '/v1/runtimes')
    return json({ format: 'present', runtimes: [] });
  // `?holdRuntimes=<ms>` / `?holdProjects=<ms>`: a read arrives late, so a page that waits for it is on screen while it does.
  const u3 = u3Answer(request);
  if (u3 !== undefined) return u3 as never;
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
// The scene machine is simply up: its live feed answers at once (a machine with no feed for 5 s is "not answering", and the bar says so over the page).
transport.autoOpenFeed = true;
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
  clientOf: (daemon, plugin) => runtime.passkeyClient(daemon, plugin),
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

// `?layout=<name>`: a layout this device saved earlier, as the stored record a past session would have left.
const SAVED_LAYOUTS: Readonly<Record<string, LayoutOverrides>> = {
  'right-board': { side: { show: 'wide-only', holds: 'board.board', at: 'right' } },
  'held-nothing': { side: { show: 'always', holds: 'none' } },
  'phone-right': { phone: { side: { holds: 'board.board', at: 'right' } } },
  never: { side: { show: 'never', holds: 'ferrets.ferrets' } },
};
const saved = SAVED_LAYOUTS[params.get('layout') ?? ''];
if (saved !== undefined) writeRecord(storage, APP_STORAGE.layout, storedOverrides(saved));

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
      scroll={new ScrollMemory(params.get('scroll') === 'real' ? window.sessionStorage : null)}
    />,
  );
