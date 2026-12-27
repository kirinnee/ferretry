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

const PROJECT = '11111111-1111-4111-8111-111111111111';
const FOLDER = '/work/project';
const ferretCount = Number(params.get('ferrets') ?? '2');
const makeFerret = (id: string, state: string, index: number) => ({
  ...summary,
  id,
  name: id,
  folder: FOLDER,
  state,
  title: `Chat ${id}`,
  stateAt: new Date(Date.parse(AT) - index * 60_000).toISOString(),
});
const FILLER = ['moss', 'pike', 'wren', 'otto', 'lena', 'nora', 'finn', 'ivy', 'hugo', 'maya', 'theo', 'rosa', 'jade', 'sage', 'neil', 'ada', 'leo', 'uma'];
const allFerrets = [
  makeFerret('zoe', 'idle', 0),
  makeFerret('kai', 'idle', 1),
  ...FILLER.slice(0, Math.max(0, ferretCount - 2)).map((id, index) => makeFerret(id, index % 3 === 0 ? 'stopped' : 'idle', index + 2)),
];
const projectRecord = { id: PROJECT, name: 'shop', path: FOLDER, source: 'existing-folder', createdAt: AT, handle: 'shop' };
const FILES = ['src/entry.ts', 'src/entry-point/very/deep/folder/with-a-long-name.ts', 'README.md', 'src/util.ts'];
const entryText = ['// entry', 'export const one = 1;', 'export const two = 2;', 'export const three = 3;', ''].join('\n');
const index = { builtAt: AT, indexed: FILES.length, coverage: 'complete', skipped: [], biggestFolders: [{ folder: 'src', files: 3 }], nestedWorktrees: [] };
(window as unknown as { __read: string[] }).__read = [];
(window as unknown as { __unanswered: string[] }).__unanswered = [];
(window as unknown as { __gates: ((a: TransportAnswer) => void)[] }).__gates = [];
/** The stand-in GitHub answers the held post when the test says so: yes, no, or not sure. */
(window as unknown as { __answerPost: (kind: string) => void }).__answerPost = kind => {
  const gate = (window as unknown as { __gates: ((a: TransportAnswer) => void)[] }).__gates.shift();
  gate?.(
    kind === 'yes'
      ? json({ kind: 'posted', id: '1', replayed: false }, 201)
      : kind === 'no'
        ? json({ code: 'refused', error: 'GitHub refused it: the commit is gone' }, 422)
        : json({ kind: 'unknown' }, 202),
  );
};
const transport = new FakeTransport((request: TransportRequest): TransportAnswer => {
  const path = decodeURIComponent(request.path.split('?')[0] ?? request.path);
  (window as unknown as { __seen?: string[] }).__seen = [...((window as unknown as { __seen?: string[] }).__seen ?? []), `${request.method} ${path}`];
  if (path === '/v1/plugins') return json(inventoryOf(surfaces));
  if (path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
  if (path === '/v1/grants') return json(grants);
  if (path === '/v1/warden/verdicts') return json([]);
  if (path === '/v1/ferrets') return json(allFerrets);
  if (path.startsWith('/v1/ferrets/') && !path.slice('/v1/ferrets/'.length).includes('/')) {
    const found = allFerrets.find(item => item.id === path.split('/').at(-1));
    return found === undefined ? json({ code: 'not_found', error: 'no such ferret' }, 404) : json(found);
  }
  if (path.endsWith('/agenda-mode')) return json({ enabled: false, restartRequired: false, note: '' });
  if (path === '/v1/agenda/asks') return json({ v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: AT });
  if (path.endsWith('/snapshot')) return json(consolePane);
  if (path === '/v1/projects') return json([projectRecord]);
  if (path === `/v1/projects/${PROJECT}`) return json(projectRecord);
  if (path === `/v1/projects/${PROJECT}/folder`) return json({ exists: true, path: FOLDER });
  if (path === `/v1/projects/${PROJECT}/files/status`) return json({ rebuilding: false, index });
  if (path === `/v1/projects/${PROJECT}/files`) {
    const q = (new URL(request.path, 'http://x').searchParams.get('q') ?? '').toLowerCase();
    const hits = FILES.filter(file => q === '' || file.toLowerCase().includes(q));
    return json({ files: hits.map(file => ({ path: file, name: file.split('/').at(-1) })), total: hits.length, rebuilding: false, index });
  }
  if (path === `/v1/projects/${PROJECT}/files/content`) {
    const file = new URL(request.path, 'http://x').searchParams.get('path') ?? '';
    (window as unknown as { __read: string[] }).__read.push(file);
    return json({ path: file, size: entryText.length, content: file === 'README.md' ? '# shop\n\nA small shop.\n' : entryText });
  }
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
