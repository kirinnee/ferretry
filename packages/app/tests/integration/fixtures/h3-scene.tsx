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

const kaiSummary = { ...summary, id: 'kai', name: 'kai', title: 'Second chat' };
const PROJECT = '11111111-1111-4111-8111-111111111111';
const REPO = { provider: 'github', owner: 'octo', name: 'demo' } as const;
const PR_URL = 'https://github.com/octo/demo/pull/7';
const pullRow = (number: number, title: string, ci: string) => ({
  repo: REPO, number, title, author: { login: 'anna' }, state: 'open', draft: false, review: 'none', ci,
  headSha: 'a'.repeat(40), headRef: `branch-${number}`, baseRef: 'main', createdAt: '2026-02-01T10:00:00Z',
  updatedAt: '2026-02-03T11:56:00Z', url: `https://github.com/octo/demo/pull/${number}`, mine: false, requestedMe: false, comments: 0,
});
const watch = {
  projects: [
    {
      project: PROJECT, watch: true, watchedBy: 'you',
      notify: { ciFailed: true, reviewRequested: true, changesRequested: true, approved: true, ciPassed: false, comment: false, closed: false },
      repos: [{ repo: REPO, account: 'github-1', login: 'anna', checkedAt: '2026-02-03T11:59:00Z',
        pulls: [pullRow(7, 'Keep the old route for one release', 'failing'), pullRow(8, 'Add the export button', 'passing')] }],
      needsAccount: [],
    },
  ],
};
const body7 = ['Keep the old route for one release.', '', 'Second paragraph of the description with more words to select.'].join('\n');
const { mine: _m, requestedMe: _r, comments: _c, ...pageBase } = pullRow(7, 'Keep the old route for one release', 'failing');
const page7 = {
  kind: 'page',
  pull: { ...pageBase, body: body7, requestedReviewers: [], commits: 2, changedFiles: 1, additions: 3, deletions: 1 },
  comments: [{ id: '1', author: { login: 'bob' }, body: 'Can we keep it idempotent?', createdAt: '2026-02-02T09:00:00Z', url: `${PR_URL}#c1` }],
  reviews: [],
  checks: { state: 'failing', total: 2, passed: 1, failed: 1, running: 0, queued: 0, items: [{ name: 'build', status: 'passed' }, { name: 'unit tests', status: 'failed' }] },
  truncated: false, fromCache: false,
};
const forZoe = {
  outcome: 'pull', project: PROJECT, repo: REPO, branch: 'branch-7', number: 7, url: PR_URL, state: 'open', review: 'none', ci: 'failing',
  headSha: 'a'.repeat(40), checks: { total: 2, passed: 1, failed: 1, running: 0, queued: 0 }, failedJobs: [{ id: '11', name: 'unit tests' }], fetchedAt: AT,
};
const forKai = { outcome: 'pull', ...forZoe, number: 8, url: 'https://github.com/octo/demo/pull/8', branch: 'branch-8', ci: 'passing', failedJobs: [], checks: { total: 2, passed: 2, failed: 0, running: 0, queued: 0 } };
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
  if (path === '/v1/ferrets/zoe') return json(summary);
  if (path === '/v1/ferrets/kai') return json(kaiSummary);
  if (path === '/v1/ferrets') return json([summary, kaiSummary]);
  if (path === '/v1/pulls/for-ferret/zoe') return json(forZoe);
  if (path === '/v1/pulls/for-ferret/kai') return json(forKai);
  if (path === '/v1/pulls/watch') return json(watch);
  if (path === '/v1/projects') return json([{ id: PROJECT, name: 'shop', repos: [REPO] }]);
  if (path === `/v1/pulls/${PROJECT}/octo~demo/7`) return json(page7);
  if (path === `/v1/pulls/${PROJECT}/octo~demo/7/files`) return json({ files: [{ path: 'src/a.ts', status: 'modified', additions: 3, deletions: 1, patch: '@@ -1,5 +1,7 @@\n keep one\n-old line\n+new line a\n+new line b\n keep two\n+added at the end of a long line that needs the box to scroll sideways when it is narrow, not the panel\n keep three', url: 'https://github.com/octo/demo/blob/x/src/a.ts' }], truncated: false, unreadable: 0, fromCache: false });
  if (path === `/v1/pulls/${PROJECT}/octo~demo/8`) return json({ ...page7, pull: { ...page7.pull, number: 8, title: 'Add the export button' } });
  if (path === `/v1/pulls/${PROJECT}/octo~demo/7/poster`) return json({ id: 'github-4242', login: 'octo-fake' });
  if ((path === `/v1/pulls/${PROJECT}/octo~demo/7/comment` || path === `/v1/pulls/${PROJECT}/octo~demo/7/review`) && request.method === 'POST')
    return new Promise<TransportAnswer>(resolve => {
      (window as unknown as { __gates: ((a: TransportAnswer) => void)[] }).__gates.push(resolve);
    });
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
