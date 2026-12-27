/**
 * THROWAWAY (website pictures, ROUND 9 PART 3: "See what your agent sees. Take over when it needs you."; never merged): THE REAL
 * APP (`App` over the real generated surfaces, every shipped plugin's own app half) over ONE FAKE MACHINE. A copy of the round-8
 * window scene (`zz-p1w-scene.tsx`): the same six different ferrets of two projects (login, website), Thursday Oct 29. Nothing of
 * the app is changed: the frame, the drawer, the tab row, the Console, the Browser tab, the settings page are the app's own.
 *
 * What the fake machine answers for this part (all made up):
 *   the inbox          three asks, not the repo fake machine's thirty (the owner's word: a small number)
 *   the Console        `GET /v1/ferrets/kai/snapshot`: a text capture of Kai's pane (Claude Code after the login fix)
 *   the Browser tab    `GET /v1/ferrets/kai/browser`: one page of Kai's, running; `GET …/surfaces/browser/control`: who holds it;
 *                      the display stream `GET …/browser/stream` is a RECORDED socket: the test pushes the picture's bytes
 *                      through `window.__p3.push()`, as the daemon would send them (FYBC chunks of an FYBF envelope)
 *
 *   /d/ws/ferrets/kai/chat?e=<this entry>&tab=console          Kai's page with its Console tab open
 *   /d/ws/ferrets/kai/chat?e=<this entry>&stuck=ask             Kai's browser page is HANDED TO YOU (an ask): chip "Your turn"
 *   /d/ws/ferrets/kai/chat?e=<this entry>&stuck=typing          Kai is typing in the page: chip "Ferret"
 *   ?theme=watercolour-<mode>&style=paint&palette=watercolour&mode=<mode>   open wearing Paint with Watercolour (as mobile-scene does)
 *
 * `window.__fakeRequests` lists every path the page asked for that the fake machine has no answer for.
 * `window.__p3` is the fake machine's own stream end: `{ streams, resize, push, actions }`.
 */
import { createRoot } from 'react-dom/client';
import type { SocketListeners, TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import { type DaemonlessPorts, registeredConnect, registeredDaemonless, registeredPasskey } from '../../../src/connect/provides.ts';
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

// ─── the app's own connect parts, built first as main.tsx builds them: the slow-link indicator is drawn by them (the repo's own
// link-drawer scene does the same). Nothing is dialled: the machine below is a fake one, so no carrier is ever measured. ───────────
const refuseDial = async (): Promise<never> => {
  throw new Error('this scene dials nothing');
};
const connectPorts = {
  crypto: new WebCryptoRelayCrypto(),
  subtle: window.crypto.subtle,
  indexedDB: null,
  openSocket: () => {
    throw new Error('this scene opens no socket');
  },
  now: () => Date.now(),
  after: (delayMs, run) => void window.setTimeout(run, delayMs),
  daemons: new DaemonList({ storage: memoryStore(), now: () => 1 }),
  pairDirect: refuseDial,
  pair: refuseDial,
};
const connectParts = registeredConnect(surfaces, connectPorts);
for (const failure of connectParts.failures)
  console.warn(`${failure.plugin} could not set up its connect part: ${failure.reason}`);

// ─── a MEASURED way (STAND-IN DATA for what the router would answer after a walk; every value is made up). In this scene nothing is
// ever carried (the machine is a fake one), so the real Connection page would say "Not measured yet" (its own words). With ?measured=no it
// still does; by default the router's reading is a hosted relay that carries, so the panel shows what it says when a way IS connected. ───
const RELAY_CHOICE = {
  ok: true,
  method: { kind: 'relay', relayUrl: 'wss://relay.example/ws', operator: 'hosted' },
  reason:
    'The machine’s own address did not answer from this device, and WebRTC did not connect, so the hosted relay is carrying this session.',
  passedOver: [
    { method: { kind: 'direct', daemonUrl: 'https://workshop-host.example' }, detail: 'the address did not answer' },
    { method: { kind: 'webrtc' }, detail: 'ICE did not connect within 8 s' },
    { method: { kind: 'tunnel', tunnelUrl: 'https://workshop-host-7f3a.example' }, detail: 'this machine has no tunnel', untried: true },
  ],
};
if (params.get('measured') !== 'no') {
  try {
    const { connectFor } = await import('../../../../plugins/connections/app/index.ts');
    const router = connectFor(connectPorts).router as unknown as { choice: (daemonId: string) => unknown };
    router.choice = () => RELAY_CHOICE;
  } catch (error) {
    console.warn(`the router's reading was not replaced: ${String(error)}`);
  }
}

// ─── the list: six different ferrets of two projects (made up; the round-8 list, unchanged) ────────────────────────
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
const SIX: readonly Row[] = [
  ['kai', 'kai', 'claude-code', 'claude-opus-5-6', LOGIN, FIX, 'idle', 0],
  ['rex', 'rex', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Add a reset-password email', 'working', 3],
  ['nova', 'nova', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Rate-limit the sign-in route', 'idle', 12, 'CI'],
  ['juno', 'juno', 'claude-code', 'claude-opus-5-6', WEBSITE, 'Rewrite the install page', 'idle', 7],
  // An AGENT (mode `auto`): counted under Agents, a row of its own (no parent).
  ['pip', 'pip', 'claude-code', 'claude-haiku-5-5', WEBSITE, 'Check the links in the guide', 'working', 25],
  ['sage', 'sage', 'claude-code', 'glm-5.4', WEBSITE, 'Draft the release notes', 'idle', 41],
];
const FERRETS = SIX.map(([id, name, harness, model, folder, title, state, minutes, parked]) => ({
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
  // A declared wait carries its `since` (the contract's wait is a strict object): without it the WHOLE list is unreadable.
  ...(parked === undefined ? {} : { waiting: { since: ago(minutes), condition: parked } }),
}));
const byId = new Map(FERRETS.map(ferret => [ferret.id, ferret] as const));
const summaryOf = (id: string): Record<string, unknown> => ({
  ...(byId.get(id) ?? FERRETS[0]),
  quota: { fiveHourPercent: 12, weeklyPercent: 38, provider: 'claude' },
});

// ─── the inbox: THREE asks (made up), not thirty ───────────────────────────────────────────────────────────────────
const ask = (n: number, title: string, from: string, minutes: number) => ({
  id: `A${n}`,
  ref: `^A${n}`,
  type: 'choice',
  state: 'open',
  title,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'ferret', ref: from },
  from,
  raisedBy: 'agent',
  at: ago(minutes),
});
const ASK_ROWS = [
  ask(1, 'Which sentence should an empty email show?', 'zoe', 3),
  ask(2, 'Is 20 sign-in tries a minute the right limit?', 'zoe', 12),
  ask(3, 'May I reuse the screenshots of the old install page?', 'zoe', 7),
];
const asksAnswer = (): TransportAnswer =>
  json({ v: 1, entity: 'ask', rows: ASK_ROWS, next: null, version: 1, indexedAt: ago(1) });

// ─── the conversation: the rows of round 8 (p8W), the same words ─────────────────────────────────────────────────
const at = (second: number): string => new Date(STORY_AT + second * 1000).toISOString();
const text = (seq: number, kind: 'user' | 'assistant-text', words: string, second: number) => ({
  id: `story:${seq}`,
  version: { epoch: 1, seq },
  kind,
  text: words,
  at: at(second),
});
const call = (seq: number, name: string, input: string, second: number) => ({
  id: `story:${seq}`,
  version: { epoch: 1, seq },
  kind: 'tool-call',
  text: input,
  at: at(second),
  tool: { name, id: `call:${seq}` },
});
const result = (seq: number, id: number, words: string, second: number) => ({
  id: `story:${seq}`,
  version: { epoch: 1, seq },
  kind: 'tool-result',
  text: words,
  at: at(second),
  tool: { name: '', id: `call:${id}` },
});
const OLD = 'send(email, pass);\nif (!email) fail();';
const NEW = 'if (!email) return fail();\nsend(email, pass);';
const REQUEST = 'The login form lets people submit an empty email. Can you fix it?';
const FOUND = "Found it: the check runs after the send. I'll move it before.";
const DONE = 'Done. An empty email now shows the error and sends nothing. The login tests pass.';
const CLAUDE_ROWS = [
  text(1, 'user', REQUEST, 1),
  text(2, 'assistant-text', FOUND, 2),
  call(3, 'Read', JSON.stringify({ file_path: 'src/login/form.ts' }), 3),
  result(4, 3, 'ok', 4),
  call(5, 'Edit', JSON.stringify({ file_path: 'src/login/form.ts', old_string: OLD, new_string: NEW }), 5),
  result(6, 5, 'The file src/login/form.ts has been updated.', 6),
  call(7, 'Bash', JSON.stringify({ command: 'bun test src/login' }), 7),
  result(8, 7, '14 pass\n0 fail', 8),
  text(9, 'assistant-text', DONE, 9),
];

// ─── PART 3 a: the Console — a text capture of Kai's pane (Claude Code after the login fix), made up ────────────────
// The real sign before a tool's result (U+23BF) is in no font of the shooting server (round 8 measured it), so the result
// rows are indented and carry no sign. The suggestion in the input box is SGR 2 (dim), as the real pane draws it.
const W = 68;
const rule = (left: string, right: string): string => left + '─'.repeat(W - 2) + right;
const inside = (words: string): string => `│ ${words.padEnd(W - 4)} │`;
const DIM = '\u001b[2m';
const PLAIN = '\u001b[22m';
const GREEN = '\u001b[32m';
const RESET = '\u001b[0m';
const PROMPT = 'kai@workshop-host:~/work/login$';
const CONSOLE_CAPTURE = [
  `${PROMPT} git diff --stat`,
  ' src/login/form.ts | 4 ++--',
  ' 1 file changed, 2 insertions(+), 2 deletions(-)',
  `${PROMPT} bun test src/login`,
  'bun test v1.4.4',
  '',
  'src/login/form.test.ts:',
  `${GREEN}✓${RESET} blocks an empty email`,
  `${GREEN}✓${RESET} sends a filled form`,
  '',
  '',
  ' 14 pass   0 fail',
  'Ran 14 tests across 3 files. [212.00ms]',
  `${PROMPT} `,
].join('\n');

// ─── PART 3 b: the Browser tab — one page of Kai's, and who holds it ──────────────────────────────────────────────
const since = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const until = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();
const PAGE_ID = 'hb-7f3a';
const ASK_MESSAGE = 'This page wants a human check I cannot pass. Can you take it from here?';
/** `ask`: Kai handed the page to you. `typing`: Kai is typing in it. */
const stuck = params.get('stuck') === 'typing' ? 'typing' : 'ask';
const page = () => ({
  id: PAGE_ID,
  url: 'https://app.harborbooks.example/sign-in',
  title: 'Sign in · Harbor Books',
  ownerSessionId: 'kai',
  ownerName: 'Kai',
});
/** What the app last asked the page to be laid out as (its `resize` action): the picture is drawn to exactly this. */
const p3: {
  streams: { path: string; listeners: SocketListeners }[];
  resize: { width: number; height: number; scale?: number } | null;
  actions: string[];
  push: (chunksBase64: string[]) => number;
} = {
  streams: [],
  resize: null,
  actions: [],
  push: chunksBase64 => {
    const stream = p3.streams.at(-1);
    if (stream === undefined) return 0;
    // The daemon's first record names this screen; then the picture's bytes, as the daemon sends them.
    stream.listeners.onOpen?.();
    stream.listeners.onFrame(JSON.stringify({ viewer: 'site-p3' }));
    for (const one of chunksBase64)
      stream.listeners.onFrame(Uint8Array.from(atob(one), character => character.charCodeAt(0)));
    return chunksBase64.length;
  },
};
(window as unknown as { __p3: typeof p3 }).__p3 = p3;
const browserStatus = (): Record<string, unknown> => ({
  sessionId: 'kai',
  state: 'running',
  url: page().url,
  title: page().title,
  pages: [{ ...page(), challenge: { provider: 'other' } }],
  activePageId: PAGE_ID,
  pageState: 'ready',
  canGoBack: false,
  canGoForward: false,
  viewport: { width: 1280, height: 800, ...(p3.resize ?? {}) },
  viewers: 1,
  persistentProfile: true,
  idleTimeoutSeconds: 900,
  startedAt: since(6),
  lastActor: { kind: 'agent', at: since(1), action: 'type' },
  capacity: { running: 1, maximum: 3 },
});
/** What an action answers about the page it acted on (a strict shape: no key beyond these). */
const pageResult = (): Record<string, unknown> => ({
  url: page().url,
  title: page().title,
  pages: [page()],
  activePageId: PAGE_ID,
  actedPageId: PAGE_ID,
  pageState: 'ready',
  canGoBack: false,
  canGoForward: false,
});
const controlView = (): Record<string, unknown> => ({
  sessionId: 'kai',
  takeovers: [],
  handed: [],
  opened: [{ surface: 'browser', id: PAGE_ID, agentSessionId: 'kai', agentName: 'Kai', at: since(5) }],
  driving:
    stuck === 'typing'
      ? [{ surface: 'browser', id: PAGE_ID, agentSessionId: 'kai', agentName: 'Kai', since: since(2), until: until(5) }]
      : [],
  asked:
    stuck === 'ask'
      ? [{ surface: 'browser', id: PAGE_ID, agentSessionId: 'kai', agentName: 'Kai', message: ASK_MESSAGE, at: since(1) }]
      : [],
});

const unanswered: string[] = [];
(window as unknown as { __fakeRequests: string[] }).__fakeRequests = unanswered;

const mineRe = new RegExp(`^/v1/ferrets/(${[...byId.keys()].join('|')})$`, 'u');
const controlRe = /^\/v1\/ferrets\/kai\/surfaces\/browser\/control$/u;
const transport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
  // The story's ferrets stand in for the fake machine's; every other answer is the repo's own fake machine's.
  if (request.method === 'GET' && request.path === '/v1/ferrets') return json(FERRETS);
  const mine = request.method === 'GET' ? mineRe.exec(request.path) : null;
  if (mine !== null) return json(summaryOf(mine[1] ?? FERRETS[0].id));
  if (request.method === 'GET' && request.path === '/v1/agenda/asks') return asksAnswer();
  if (request.method === 'GET' && request.path === '/v1/ferrets/kai/snapshot') return json(CONSOLE_CAPTURE);
  if (request.method === 'GET' && request.path === '/v1/ferrets/kai/browser') return json(browserStatus());
  // The login window of the machine's own browser is closed: no banner (the fake machine would otherwise draw an "unknown" one).
  if (request.method === 'GET' && request.path === '/v1/browser/login') return json({ state: 'closed', profilePrimed: true });
  if (controlRe.test(request.path)) {
    if (request.method === 'GET') return json(controlView());
    const body = request.body as { action?: string } | undefined;
    p3.actions.push(`control ${String(body?.action)}`);
    return json(controlView());
  }
  if (request.method === 'POST' && request.path === '/v1/ferrets/kai/browser') {
    const body = request.body as { action?: string; width?: number; height?: number; scale?: number } | undefined;
    p3.actions.push(String(body?.action));
    if (body?.action === 'resize')
      p3.resize = {
        width: Number(body.width ?? 1280),
        height: Number(body.height ?? 800),
        ...(body.scale === undefined ? {} : { scale: Number(body.scale) }),
      };
    return json({ status: browserStatus(), result: pageResult() });
  }
  const answer = answerFor(request);
  if (answer !== undefined) return answer;
  unanswered.push(`${request.method} ${request.path}`);
  return json({ code: 'not_found', error: 'the fake machine has no answer' }, 404);
});
// The scene machine is simply up: its live feed answers at once (a machine with no feed for 5 s is "not answering", and the bar says so).
transport.autoOpenFeed = true;
// The display stream is the fake machine's own RECORDED socket: nothing is dialled; the test sends the picture through `__p3.push`.
const recordedSocket = transport.socket.bind(transport);
transport.socket = (path: string, listeners: SocketListeners) => {
  if (!path.includes('/browser/stream')) return recordedSocket(path, listeners);
  p3.streams.push({ path, listeners });
  return { send: () => {}, close: () => {} };
};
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
conversationSync(runtime, CLAUDE_ROWS);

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
