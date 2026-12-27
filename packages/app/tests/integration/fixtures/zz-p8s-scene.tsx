/**
 * THROWAWAY (website pictures, ROUND 8 part 1 scenes 2 to 4: the BIG WINDOW with the file diff, the voice box and the chart; never merged):
 * THE REAL APP (`App` over the real generated surfaces, every shipped plugin's own app half) over ONE FAKE MACHINE, for the website's
 * story. A copy of the round-7 window scene whose ferret list is the window helper's six different ferrets of two projects and whose
 * right side is one of three states:
 *
 *   /d/ws/ferrets/kai/chat?e=<this entry>&who=claude                 Kai's chat with the tokens chart (an answer holding a fy-render chart)
 *   …&talk=listen | talk=speak                                        the same chat: one short earlier turn; voice mode's state is put
 *                                                                     into the page's real voice-mode store BY THE TEST (no microphone, no stream)
 *   /d/ws/ferrets/kai?file=src%2Flogin%2Fform.ts&e=<this entry>&who=claude   the file view of src/login/form.ts as its own tab (the diff switch is pressed by the test)
 *
 *   ?theme=watercolour-<mode>&style=paint&palette=watercolour&mode=<mode>   open wearing Paint with Watercolour (as mobile-scene does)
 *
 * `window.__fakeRequests` lists every path the page asked for that the fake machine has no answer for.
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
import { answerFor } from './mobile-fake-daemon.ts';
import { conversationSync } from './conversation-sync.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const surfaces = generated.surfaces;

// ─── the list: FIVE different ferrets of TWO projects (made up), every one idle and interactive: five rows fill the 240 px drawer to
// its foot at this window (a sixth is cut), and the shape is the one the app's own list schema reads (run 1; the window helper's
// rows with a wait or an agent are not read by this page in run 2). The list shows a ferret's TASK TITLE, grouped by its folder.
const STORY_AT = Date.UTC(2026, 9, 29, 10, 0, 0);
const ago = (minutes: number): string => new Date(STORY_AT - minutes * 60_000).toISOString();
const LOGIN = '/work/login';
const WEBSITE = '/work/website';
const FIX = 'Fix the login form: an empty email can be sent';

/** id, name, harness, model, folder, title, state, minutes since its last change, what it is parked on (a wait it declared). */
type Row = readonly [
  string,
  string,
  'claude-code' | 'codex',
  string,
  string,
  string,
  'idle' | 'working',
  number,
  string?,
];
const FIVE: readonly Row[] = [
  ['kai', 'kai', 'claude-code', 'claude-opus-5-6', LOGIN, FIX, 'idle', 0],
  ['rex', 'rex', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Add a reset-password email', 'working', 3],
  ['nova', 'nova', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Rate-limit the sign-in route', 'idle', 12, 'CI'],
  ['juno', 'juno', 'claude-code', 'claude-opus-5-6', WEBSITE, 'Rewrite the install page', 'idle', 7],
  ['pip', 'pip', 'claude-code', 'claude-haiku-5-5', WEBSITE, 'Check the links in the guide', 'working', 25],
  ['sage', 'sage', 'claude-code', 'glm-5.4', WEBSITE, 'Draft the release notes', 'idle', 41],
];
const FERRETS = FIVE.map(([id, name, harness, model, folder, title, state, minutes, parked]) => ({
  id,
  name,
  role: 'lead',
  mode: id === 'pip' ? 'auto' : 'interactive',
  harness,
  runner: 'tmux',
  runtime: harness === 'codex' ? 'codex-work' : 'claude-personal',
  folder,
  state,
  createdAt: ago(340 + minutes),
  stateAt: ago(minutes),
  title,
  model,
  effort: 'high',
  ...(parked === undefined ? {} : { waiting: { since: ago(minutes), condition: parked } }),
}));
const byId = new Map(FERRETS.map(ferret => [ferret.id, ferret] as const));
const summaryOf = (id: string): Record<string, unknown> => ({
  ...(byId.get(id) ?? FERRETS[0]),
  quota:
    (byId.get(id) ?? FERRETS[0]).harness === 'codex'
      ? { fiveHourPercent: 21, weeklyPercent: 17, provider: 'openai' }
      : { fiveHourPercent: 12, weeklyPercent: 38, provider: 'claude' },
});

// ─── the conversation rows (the fake machine's own row shape) ───────────────────────────────────────────────────────────
const at = (second: number): string => new Date(STORY_AT + second * 1000).toISOString();
const text = (seq: number, kind: 'user' | 'assistant-text', words: string, second: number) => ({
  id: `story:${seq}`,
  version: { epoch: 1, seq },
  kind,
  text: words,
  at: at(second),
});
const REQUEST = 'The login form lets people submit an empty email. Can you fix it?';
const FIXED = 'Fixed. An empty email now shows the error and sends nothing.';
const FENCE = '`'.repeat(3);
// Million tokens per day, Mon Oct 26 to Thu Oct 29 (the same numbers as the round-6 chart): Rex 7.6, Nova 1.8, Kai 4.0.
const CHART = [
  'kind: bar',
  'title: Tokens used this week',
  'x: [Mon, Tue, Wed, Thu]',
  'y: { label: Million tokens, format: number }',
  'stacked: true',
  'series:',
  '  - name: Rex · build',
  '    data: [1.9, 2.1, 1.8, 1.8]',
  '  - name: Nova · review',
  '    data: [0.4, 0.5, 0.5, 0.4]',
  '  - name: Kai · lead',
  '    data: [0.6, 1.0, 1.2, 1.2]',
].join('\n');
const CHART_ROWS = [
  text(1, 'user', 'Where did the tokens go?', 1),
  text(
    2,
    'assistant-text',
    ['Rex built most of it:', '', FENCE + 'fy-render', 'type: chart', 'alt: Stacked bars of million tokens used per day by Rex, Nova and Kai', '---', CHART, FENCE].join('\n'),
    2,
  ),
];
const LISTEN_ROWS = [text(1, 'user', REQUEST, 1), text(2, 'assistant-text', FIXED, 2)];
const SPEAK_ROWS = [
  ...LISTEN_ROWS,
  text(3, 'user', 'And add a reset link?', 3),
  text(4, 'assistant-text', 'Yes. The reset link is in, under Forgot password.', 4),
];
const talk = params.get('talk') === 'speak' ? 'speak' : params.get('talk') === 'listen' ? 'listen' : '';
const ROWS = talk === 'speak' ? SPEAK_ROWS : talk === 'listen' || params.get('file') !== null ? LISTEN_ROWS : CHART_ROWS;

// ─── the file view: src/login/form.ts and its diff (the story's code, as the round-6 diff picture) ──────────────────────
const FILE = 'src/login/form.ts';
/** The file as it is now (17 lines): the NEW side. The check comes first, then the send. */
const FORM = [
  "import { post } from './api';",
  "import { fail } from './err';",
  '',
  "const email = read('#email');",
  '',
  '/** Send the login form. */',
  'function read(selector) {',
  '  return document.querySelector(selector).value;',
  '}',
  '',
  '// The send itself.',
  'function submit() {',
  "  const pass = read('#pass');",
  '  if (!email) return fail();',
  '  send(email, pass);',
  '}',
  '',
].join('\n');
/** A whole, honest hunk: lines 12, 13 and 16 stay; 14 and 15 change (2 out, 2 in). */
const DIFF = [
  `diff --git a/${FILE} b/${FILE}`,
  'index 4f2a1c9..b81d0e3 100644',
  `--- a/${FILE}`,
  `+++ b/${FILE}`,
  '@@ -12,5 +12,5 @@',
  ' function submit() {',
  "   const pass = read('#pass');",
  '-  send(email, pass);',
  '-  if (!email) fail();',
  '+  if (!email) return fail();',
  '+  send(email, pass);',
  ' }',
].join('\n');
const LISTINGS: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  '': [{ name: 'src', type: 'dir' }],
  src: [{ name: 'login', type: 'dir' }],
  'src/login': [
    { name: 'api.ts', type: 'file', size: 1180 },
    { name: 'err.ts', type: 'file', size: 640 },
    { name: 'form.ts', type: 'file', size: 330 },
  ],
};

const unanswered: string[] = [];
(window as unknown as { __fakeRequests: string[] }).__fakeRequests = unanswered;

const mineRe = new RegExp(`^/v1/ferrets/(${[...byId.keys()].join('|')})$`, 'u');
const plain = (body: string): TransportAnswer => ({ status: 200, headers: { "content-type": "text/plain; charset=utf-8" }, body });
const transport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
  // The story's ferrets stand in for the fake machine's own; every other answer is the repo's own fake machine's.
  if (request.method === 'GET' && request.path === '/v1/ferrets') return json(FERRETS);
  const mine = request.method === 'GET' ? mineRe.exec(request.path) : null;
  if (mine !== null) return json(summaryOf(mine[1] ?? FERRETS[0].id));
  // The file view of Kai's folder (Ferrets' file-browser routes).
  if (request.method === 'GET' && request.path === '/v1/ferrets/kai/fs') {
    const listed = request.query?.path ?? '';
    return json({ root: '/work/login', path: listed, entries: LISTINGS[listed] ?? [] });
  }
  if (request.method === 'GET' && request.path === '/v1/ferrets/kai/fs/file')
    return json({ path: request.query?.path ?? FILE, size: 330, content: FORM, version: 'b81d0e3' });
  if (request.method === 'GET' && request.path === '/v1/ferrets/kai/fs/changes')
    return json({ repo: true, branch: 'fix-empty-email', changes: [{ path: FILE, status: ' M', additions: 2, deletions: 2 }] });
  if (request.method === 'GET' && request.path === '/v1/ferrets/kai/fs/diff') return plain(DIFF);
  // R10: the Inbox number is THREE (owner rule): three open asks that need the owner, none answered.
  if (request.method === 'GET' && request.path === '/v1/agenda/asks') {
    const q = new URLSearchParams((request.query ?? undefined) as Record<string, string> | string | undefined);
    const at = new Date(Date.now() - 6 * 60_000).toISOString();
    const mk = (n: number, type: string, from: string, title: string) => ({ id: `A${n}`, ref: `^A${n}`, type, state: 'open', title, urgency: 1, waiting: 'owner', about: { kind: 'ferret', ref: from }, from, raisedBy: 'agent', raiser: from, at });
    const rows = (q.get('state') ?? '').startsWith('answered') ? [] : [mk(41, 'choice', 'rex', 'Merge the login fix now, or after the reset email?'), mk(42, 'yesno', 'nova', 'Is one sign-in try every 2 seconds slow enough?'), mk(43, 'reply', 'juno', 'Which three things go first on the install page?')];
    return json({ v: 1, entity: 'ask', rows: q.has('cursor') ? [] : rows, next: null, version: 1, indexedAt: at });
  }
  const answer = answerFor(request);
  if (answer !== undefined) return answer;
  unanswered.push(`${request.method} ${request.path}`);
  return json({ code: 'not_found', error: 'the fake machine has no answer' }, 404);
});
// The scene machine is simply up: its live feed answers at once (a machine with no feed for 5 s is "not answering", and the bar says so).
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
conversationSync(runtime, ROWS);

const storage = memoryStore();
startOnStudio(storage);
if (params.get('style') !== null)
  writeRecord(storage, THEME_PREFERENCES_KEY, {
    style: params.get('style'),
    palette: params.get('palette') ?? 'studio',
    mode: params.get('mode') ?? 'light',
    textScale: params.get('scale') === 'large' ? 'large' : 'default',
  });

const themes = new ThemePreferenceStore(storage);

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
