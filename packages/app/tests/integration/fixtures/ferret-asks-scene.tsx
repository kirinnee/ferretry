/**
 * The browser entry for "a ferret with a pending ask shows it": the REAL `App` over ONE FAKE machine whose plugins are the
 * REAL generated surfaces — the real Conversation page and composer, the real Agenda line above the composer, the real side
 * toggle — answered by a fake transport. No daemon, no network. Everything on screen is fake data.
 *
 *   /d/ws/ferrets/zoe/chat      the ferret's chat
 *   ?agenda=on|off              whether the ferret works in agenda mode (the line above the composer draws only when on)
 *   ?asks=<n>                   how many open asks wait on the owner (default 1)
 *   ?state=<state>              the ferret's state: idle (default), working, stopped
 *   ?theme=<family>-<mode>
 */

import { createRoot } from 'react-dom/client';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { type DaemonlessPorts, registeredDaemonless } from '../../../src/connect/provides.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DEFAULT_LAYOUT } from '@ferretry/plugin-layouts/contract';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore, storedOverrides } from '../../../src/layout/device-layout.ts';
import type { PasskeyHandler, PasskeyProvision } from '../../../src/passkey/passkey.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { conversationSync } from './conversation-sync.ts';
import { FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const agendaOn = params.get('agenda') !== 'off';
const asks = Number(params.get('asks') ?? '1');
const instances = params.getAll('instances').at(-1);
const closedTerminals = new Set<string>();
// `?terms=N&pages=M` sets how many shells and browser pages the fake machine lists (default 2 and 1): the unified tab bar's 0 / 3 / 8 cases.
const termCount = Number(params.get('terms') ?? '2');
const pageCount = Number(params.get('pages') ?? '1');
let pageOpen = instances !== 'none' && pageCount > 0;

const AT = '2026-11-18T09:00:00.000Z';
const surfaces = generated.surfaces;

const summary = {
  id: 'zoe',
  name: 'zoe',
  role: 'lead',
  harness: 'claude-code',
  runtime: 'main',
  runner: 'tmux',
  folder: '/work/project',
  state: params.get('state') ?? 'idle',
  createdAt: AT,
  stateAt: AT,
  title: 'Fixture running',
};

/** A 1 x 1 PNG: the fake page's "own" icon, drawn at tab-icon size. */
const FAKE_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PAGE_TITLES = ['Invoice 88', 'Grafana: latency', 'Claims queue', 'Release notes'];
const askTitle = (n: number): string => (n === 1 ? 'Which fix should I apply?' : `Fake ask number ${n}`);

/** The asks as 5.0 lists them (`GET /v1/agenda/asks`: one row per ask, the ferret's own raise, waiting on the owner). */
const askRows = Array.from({ length: asks }, (_, i) => ({
  id: `A${i + 1}`,
  ref: `^A${i + 1}`,
  type: 'choice',
  state: 'open',
  title: askTitle(i + 1),
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'ferret', ref: 'zoe' },
  from: 'zoe',
  raisedBy: 'agent',
  at: '2026-11-18T08:30:00.000Z',
}));
const askPage = { v: 1, entity: 'ask', rows: askRows, next: null, version: 1, indexedAt: AT };

/** What runs under the fake ferret (the Processes panel reads it): made-up commands, one of each look. */
const secondsAgo = (seconds: number): string => new Date(Date.parse(AT) - seconds * 1000).toISOString();
const fakeProcess = (id: number, command: string, kind: string, state: string, age: number, parentId?: number) => ({
  id: `${id}.${id}`,
  pid: id,
  ...(parentId === undefined ? {} : { parentId: `${parentId}.${parentId}` }),
  command,
  commandTruncated: false,
  kind,
  state,
  startedAt: secondsAgo(age),
  output: { source: 'file' },
  stoppable: true,
});
const processes = {
  sessionId: 'zoe',
  observedAt: AT,
  available: true,
  processes: [
    fakeProcess(100, 'bun test --watch', 'command', 'running', 134),
    fakeProcess(200, 'bun run dev', 'background', 'sleeping', 3_900),
    fakeProcess(201, 'vite --port 5173', 'server', 'sleeping', 3_899, 200),
    fakeProcess(300, 'sleep 600', 'background', 'running', 20),
  ],
};

/**
 * `?badtheme=1`: the owner's theme file is one that tries to hide text: text and ground the same colour, a transparent text colour,
 * a type size of 0 and of 0px, a control height of 0, a type size of 900px, a see-through focus ring. The app must draw the palette's own pair and sizes (`theme/contrast-floor.ts`).
 */
const BAD_MODE = {
  fg: '#808080',
  bg: '#808080',
  'card-bg': '#808080',
  'fg-soft': 'transparent',
  'text-sm': '0',
  'text-base': '0px',
  'text-md': '0',
  'control-h': '0',
  // A size far too big, and a focus ring that cannot be seen.
  'text-lg': '900px',
  'focus-color': 'transparent',
  // A gap in % (a padding of six times the width) and a soft accent the colour of the accent ink.
  'flow-4': '600%',
  'accent-soft': '#4f52d6',
  // One harmless colour, so a test can tell the file has been applied and the bad parts of it left out.
  'accent-border': '#0b57d0',
};
const BAD_THEME = { id: 'bad', label: 'Bad', light: BAD_MODE, dark: BAD_MODE };

const grants = {
  capabilities: ['fleet', 'terminal', 'browser', 'filesystem', 'warden', 'pairing', 'secrets'].map(capability => ({
    capability,
    use: true,
    configure: true,
    granted: { use: true, configure: true },
    useRefusal: 'granted',
    configureRefusal: 'granted',
    mayGrant: false,
    origin: 'default',
  })),
  governed: true,
  hostLocal: false,
  steppedUp: false,
};

/** What the Console pane shows: a made-up agent screen whose lines are as wide as a real pane's (a long path included). */
const consolePane = [
  'Fake Agent v0.0.0',
  '~/projects/demo-app',
  '',
  '> Read the file /work/fixture/state/session-0001/turns/turn-001.md now, then carefully follow every instruction in',
  '  it. This is your complete task for this turn.',
  '  Waiting for the fixture to answer.',
  '',
  '────────────────────────────────────────────────────────────────────────────────────────────────────',
  '> Once fixed, resend your message',
  '────────────────────────────────────────────────────────────────────────────────────────────────────',
].join('\n');

(window as unknown as { __unanswered: string[] }).__unanswered = [];
const transport = new FakeTransport((request: TransportRequest): TransportAnswer => {
  const path = request.path.split('?')[0] ?? request.path;
  if (path === '/v1/plugins') return json(inventoryOf(surfaces));
  if (path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
  if (path === '/v1/grants') return json(grants);
  if (path === '/v1/warden/verdicts') return json([]);
  if (path === '/v1/ferrets/zoe') return json(summary);
  if (path === '/v1/ferrets') return json([summary]);
  if (path === '/v1/ferrets/zoe/agenda-mode')
    return json({
      enabled: agendaOn,
      restartRequired: false,
      note: 'Agenda mode applies from the ferret’s next launch.',
    });
  if (path === '/v1/agenda/asks') return json(askPage);
  if (path === '/v1/layouts/current' && params.get('badtheme') === '1')
    return json({ layout: DEFAULT_LAYOUT, theme: BAD_THEME });
  if (path === '/v1/ferrets/zoe/snapshot') return json(consolePane);
  if (path === '/v1/ferrets/zoe/processes') return json(processes);
  if (request.method === 'DELETE' && path.startsWith('/v1/ferrets/zoe/terminals/')) {
    const id = path.split('/').at(-1) ?? '';
    closedTerminals.add(id);
    return json({ closed: true, id });
  }
  if (path === '/v1/ferrets/zoe/terminals') {
    const terminals =
      instances === undefined || instances === 'none'
        ? []
        : ['dev', 'logs', 'build', 'tests']
            .slice(0, termCount)
            .map((title, index) => ({
              id: String(index + 1).padStart(12, '0'),
              sessionId: 'zoe',
              title,
              state: 'running',
              cols: 80,
              rows: 24,
              viewers: 1,
              createdAt: AT,
              lastActivityAt: AT,
              // `dev` is one a ferret is using, so closing it asks (the shared close ask); `logs` sits idle and closes at once.
              ...(title === 'dev' ? { inUse: { by: 'ferret', name: 'Kit' } } : {}),
            }))
            .filter(terminal => !closedTerminals.has(terminal.id));
    return json({
      sessionId: 'zoe',
      terminals,
      limits: {
        perSession: 4,
        global: 12,
        runningGlobal: terminals.length,
        idleTimeoutSeconds: 1800,
        scrollbackLines: 5000,
      },
    });
  }
  if (path === '/v1/ferrets/zoe/fs/changes') return json({ repo: true, branch: 'main', changes: [] });
  if (path === '/v1/ferrets/zoe/fs')
    return json({ root: '/work/project', path: '', entries: [{ name: 'main.ts', type: 'file', size: 25 }] });
  if (path === '/v1/ferrets/zoe/fs/file') return json({ path: 'main.ts', content: 'console.log("hello");', size: 21 });
  if (path === '/v1/ferrets/zoe/fs/diff') return { status: 200, body: '', headers: { 'content-type': 'text/plain' } };
  if (path === '/v1/ferrets/zoe/browser') {
    if (request.method === 'POST' && (request.body as { action?: string })?.action === 'close-page') pageOpen = false;
    const status = {
      sessionId: 'zoe',
      state: pageOpen ? 'running' : 'stopped',
      url: 'https://example.invalid/invoices/88',
      title: 'Invoice 88',
      pages: pageOpen
        ? PAGE_TITLES.slice(0, pageCount).map((title, index) => ({
            id: `p${index + 2}`,
            url: `https://example.invalid/${index === 0 ? 'invoices/88' : `page-${index + 2}`}`,
            title,
            // the second page shows a check only a person can pass: its tab reads "Needs you"
            ...(index === 1 ? { challenge: { provider: 'cloudflare' } } : {}),
            // fake icons: the first page has its own (a 1 px picture the tab draws at icon size), the third was too large to take
            ...(index === 0 ? { favicon: FAKE_ICON } : {}),
            ...(index === 2 ? { faviconWhy: 'too-large' } : {}),
          }))
        : [],
      activePageId: 'p2',
      canGoBack: false,
      canGoForward: false,
      pageState: 'ready',
      viewport: { width: 640, height: 480 },
      viewers: 1,
      persistentProfile: true,
      idleTimeoutSeconds: 900,
      capacity: { running: 1, maximum: 3 },
    };
    return json(request.method === 'POST' ? { status } : status);
  }
  if (path === '/v1/browser/login' && request.method === 'GET') return json({ state: 'closed', profilePrimed: true });
  (window as unknown as { __unanswered: string[] }).__unanswered.push(`${request.method} ${path}`);
  return json({ ok: true });
});
/** A test reaches the fake daemon's event feed from the page (`ferret-page-reveal.visual.test.ts`). */
(window as unknown as { __emit: (name: string, payload: unknown) => void }).__emit = (name, payload) =>
  transport.emit({ name, payload });
const handler: PasskeyHandler = {
  need: () => undefined,
  confirm: async () => true,
  ask: async () => false,
  focus: () => undefined,
  locked: () => [],
  subscribe: () => () => undefined,
};
const provision = { handler, Prompts: () => null } as unknown as PasskeyProvision;
const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
list.add({ daemon: 'ws', machine: 'workshop-host', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
const runtime = new ShellRuntime({
  appVersion: '5.0.0',
  surfaces,
  daemons: list,
  connect: async () => transport,
  passkey: () => provision,
  daemonless: {
    views: registeredDaemonless(surfaces, {} as DaemonlessPorts).views,
    location: () => window.location.href,
  },
});
conversationSync(runtime, []);
const storage = memoryStore();
startOnStudio(storage);
// `?sidepanels=queue,ferret-info` makes this device list exactly those `ferret.side` panels (what a layout like Compact lists).
const sidePanels = params.get('sidepanels');
// `?badlayout=1` is a file that tries to hide what must be seen: it lists NO panel above the composer and none in "Needs you", and no
// place but Ferrets in the nav. The shell draws them anyway (`layout/required-parts.ts`).
const badLayout = params.get('badlayout') === '1';
if (sidePanels !== null || badLayout)
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      panels: {
        ...(sidePanels === null ? {} : { 'ferret.side': sidePanels.split(',') }),
        ...(badLayout ? { 'conversation.above-composer': [], 'home.needs': [] } : {}),
      },
      ...(badLayout ? { nav: { items: ['ferrets'] } } : {}),
    }),
  );

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(storage)}
      layouts={new DeviceLayoutStore(storage)}
      browser={window}
      scroll={new ScrollMemory(null)}
    />,
  );
