/**
 * THROWAWAY (website pictures, ROUND 9 part 8: "Plans, tasks and decisions that outlive the chat"; never merged): THE REAL APP
 * (`App` over the real generated surfaces, every shipped plugin's own app half) over ONE FAKE MACHINE, for the website's story.
 * A copy of the round-8 window scene (`zz-p1w-scene.tsx` at cfb055d8): the same six DIFFERENT ferrets of TWO projects (login,
 * website) and the same chat rows. Added: what the Inbox, an open ask, a ferret's Tasks tab and a task's own page read.
 * No daemon, no network, nothing of any real machine. Nothing of the app is changed.
 *
 *   /d/ws/ferrets/kai/chat?e=<this entry>&style=paint&palette=watercolour&mode=<mode>   Kai's page (the list, the chat)
 *   /d/ws/agenda?e=…                    the Inbox, an OVERLAY screen (it stands over the page a person came from)
 *   /d/ws/agenda/kai/A41?e=…            Kai's open ask, over Kai's chat
 *   /d/ws/task/F34?e=…                  the page of a task whose plan was written before anybody builds
 *
 * `window.__fakeRequests` lists every path the page asked for that NO fake machine answered.
 * `window.__seen` lists every request (method, path, query) and who answered it: `mine`, `fake` or `none`.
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
import { FindPageSchema } from '../../../../plugins/board/contract/find.ts';
import { BoardProjectsResponseSchema } from '../../../../plugins/board/contract/wire.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const surfaces = generated.surfaces;

// ─── the list: six different ferrets of two projects (made up), as in round 8 ───────────────────────────────────────
const STORY_AT = Date.UTC(2026, 9, 29, 10, 0, 0); // Thursday Oct 29, 10:00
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

// ─── the asks: THREE need the owner (the Inbox's "Needs you 3" and the number on its icon), two are only to read ───────
// The row's age is drawn against the real clock, so `at` counts back from now (a fixed story date would read "58 days").
const REAL_NOW = Date.now();
const justAgo = (minutes: number): string => new Date(REAL_NOW - minutes * 60_000).toISOString();
type Kind = 'choice' | 'yesno' | 'reply' | 'notice';
interface Ask {
  readonly id: string;
  readonly ref: string;
  readonly type: Kind;
  readonly state: 'open';
  readonly title: string;
  readonly urgency: number;
  readonly waiting: 'owner';
  readonly about: { readonly kind: 'ferret'; readonly ref: string };
  readonly from: string;
  readonly raisedBy: 'agent';
  readonly raiser: string;
  readonly at: string;
  readonly summary?: string;
}
const ask = (n: number, type: Kind, from: string, title: string, minutes: number, summary?: string): Ask => ({
  id: `A${n}`,
  ref: `^A${n}`,
  type,
  state: 'open',
  title,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'ferret', ref: from },
  from,
  raisedBy: 'agent',
  raiser: from,
  at: justAgo(minutes),
  ...(summary === undefined ? {} : { summary }),
});
const ASKS: readonly Ask[] = [
  ask(41, 'choice', 'kai', 'Merge the login fix now, or after the reset email?', 6),
  ask(42, 'yesno', 'nova', 'Is one sign-in try every 2 seconds slow enough?', 18),
  ask(43, 'reply', 'juno', 'Which three things go first on the install page?', 41),
  ask(44, 'notice', 'rex', 'The reset-password email is built on its own branch.', 12),
  ask(45, 'notice', 'sage', 'The draft release notes are in the website folder.', 55),
];
const needsOwner = (row: Ask): boolean => row.type !== 'notice';
/** The whole of Kai's open ask, as `show` answers it: the ask, then its options. */
const KAI_ASK = {
  ...ASKS[0],
  why: 'The form fix is green on main. Rex is half way through the reset email, which touches the same file.',
  recommendation: 'Merge now: the fix is small and the email can follow on its own branch.',
  options: [
    { label: 'Merge now', description: 'The empty-email check ships today.' },
    { label: 'After the reset email', description: 'Both land together, about a day later.' },
  ],
  version: 1,
};

// ─── the tasks of the story (the login project), in the shape the board serves today: the nine fixed WORK lanes ─────────
const PROJECT = '7c1d4e6a-2b9f-4c3a-9d1e-5f6a7b8c9d0e';
const owner = (ferret: string) => ({ kind: 'ferret', name: ferret, ferret });
const PLAN = [
  '1. Add a register route beside the sign-in route.',
  '2. Keep only the public key on this machine.',
  '3. Offer the passkey beside the password box.',
  '4. Add a test that signs in with a passkey alone.',
].join('\n');
type Lane = 'new' | 'discovery' | 'spec' | 'ready' | 'doing' | 'built' | 'proving' | 'done' | 'parked';
const task = (
  id: string,
  lane: Lane,
  stage: string,
  kind: 'bug' | 'feature',
  title: string,
  askText: string,
  brief: string,
  assignee: string | null,
  minutes: number,
) => {
  const at = justAgo(minutes);
  return {
    format: 1,
    id,
    machineId: 'ws',
    projectId: PROJECT,
    laneId: lane,
    lane,
    work: { kind: 'make', stage },
    badges: [] as string[],
    kind,
    title,
    summary: '',
    ask: { text: askText, source: 'the owner, in chat' },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief,
    howToTest: '',
    owner: 'kai',
    assignee,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: at,
    createdBy: owner('kai'),
    history: [{ seq: 1, at, actor: owner('kai'), type: 'created', laneId: 'new' }],
    askedBy: 'person',
    visibility: 'public',
    visibilitySource: 'default',
    lastTouchedAt: at,
    touchedBy: 'kai',
    activity: 'active',
    rollup: { children: 0, byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 }, active: 0, lastTouchedAt: null },
    suggestedLane: null,
    openAsks: [],
    blockedBy: [],
    blocks: [],
    shippedIn: null,
    origin: 'human',
    humanParent: null,
  };
};
/** Five tasks of the login project, all Kai's, each in a different lane, so Kai's Tasks tab shows them in their places. */
const TASKS = [
  task('F31', 'doing', 'work', 'feature', 'Add a reset-password email', 'People cannot get back in. Send them a link that lasts 15 minutes.', '', 'rex', 240),
  task('F32', 'built', 'built', 'feature', 'Rate-limit the sign-in route', 'Five wrong passwords in a row should wait a minute.', '', 'nova', 150),
  task('B33', 'proving', 'built', 'bug', 'Block empty emails on login', 'The login form lets people submit an empty email. Can you fix it?', '', 'kai', 95),
  task('F34', 'spec', 'spec', 'feature', 'Sign in with a passkey', 'Plan the passkey sign-in first. Nobody builds before the plan stands.', PLAN, null, 30),
  task('B35', 'ready', 'spec', 'bug', 'Show one wrong-password error', 'Today the page shows two.', '', null, 480),
];
const taskOf = (id: string) => TASKS.find(one => one.id === id);
/** A row of a list (`find`) in the shape the repo's own fake machine serves for one: a task read has more fields than a row. */
const rowOf = (one: (typeof TASKS)[number]) => {
  const { howToTest: _a, visibility: _b, visibilitySource: _c, suggestedLane: _d, origin: _e, humanParent: _f, ...row } = one;
  return row;
};
const ROWS = TASKS.map(rowOf);

// ─── the conversation: the rows of round 8 (the same words), in the fake machine's own row shape ──────────────────────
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
const CLAUDE_ROWS = [
  text(1, 'user', 'The login form lets people submit an empty email. Can you fix it?', 1),
  text(2, 'assistant-text', "Found it: the check runs after the send. I'll move it before.", 2),
  call(3, 'Read', JSON.stringify({ file_path: 'src/login/form.ts' }), 3),
  result(4, 3, 'ok', 4),
  call(5, 'Edit', JSON.stringify({ file_path: 'src/login/form.ts', old_string: OLD, new_string: NEW }), 5),
  result(6, 5, 'The file src/login/form.ts has been updated.', 6),
  call(7, 'Bash', JSON.stringify({ command: 'bun test src/login' }), 7),
  result(8, 7, '14 pass\n0 fail', 8),
  text(9, 'assistant-text', 'Done. An empty email now shows the error and sends nothing. The login tests pass.', 9),
];

// ─── the fake machine ─────────────────────────────────────────────────────────────────────────────────────────────────
const unanswered: string[] = [];
const seen: string[] = [];
(window as unknown as { __fakeRequests: string[]; __seen: string[] }).__fakeRequests = unanswered;
(window as unknown as { __seen: string[] }).__seen = seen;
const issues: string[] = [];
(window as unknown as { __issues: string[] }).__issues = issues;

const mineRe = new RegExp(`^/v1/ferrets/(${[...byId.keys()].join('|')})$`, 'u');
const askPath = /^\/v1\/agenda\/asks(?:\/(A\d+)(?:\/(tabs|messages|versions))?)?$/u;
const taskPath = /^\/v1\/board\/tasks\/([BFIC]\d+)(\/history)?$/u;
const indexedAt = justAgo(0);

/** The ask rows a list query wants: the owner's open items, one ferret's, or the topics (none: a topic asks for nothing). */
const askRows = (query: URLSearchParams): readonly Ask[] => {
  // A list of the topics only (none here: a topic asks for nothing); the closed list (the Done filter) is empty too.
  const types = query.getAll('type').flatMap(one => one.split(','));
  if (types.includes('topic') && types.length === 1) return [];
  if ((query.get('state') ?? '').startsWith('answered')) return [];
  const scope = query.get('in') ?? '';
  if (scope === 'me') return ASKS.filter(needsOwner);
  if (scope.startsWith('ferret:')) return ASKS.filter(row => row.from === scope.slice('ferret:'.length));
  return ASKS;
};

const transport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  const query = new URLSearchParams((request.query ?? undefined) as Record<string, string> | string | undefined);
  const queryText = query.toString();
  const key = `${request.method} ${request.path}${queryText === '' ? '' : `?${queryText}`}`;
  let who = 'none';
  const answer = (body: unknown, status = 200): TransportAnswer => {
    who = 'mine';
    return json(body, status);
  };
  try {
    if (request.path === '/v1/plugins') return answer(inventoryOf(surfaces, {}));
    if (request.method === 'GET' && request.path === '/v1/ferrets') return answer(FERRETS);
    const mine = request.method === 'GET' ? mineRe.exec(request.path) : null;
    if (mine !== null) return answer(summaryOf(mine[1] ?? FERRETS[0].id));
    if (request.method === 'GET' && request.path === '/v1/agenda/asks')
      return answer({ v: 1, entity: 'ask', rows: query.has('cursor') ? [] : askRows(query), next: null, version: 1, indexedAt });
    const askHit = request.method === 'GET' ? askPath.exec(request.path) : null;
    if (askHit !== null) {
      const [, id = '', child = ''] = askHit;
      if (child === '') return answer(KAI_ASK.id === id ? KAI_ASK : (ASKS.find(row => row.id === id) ?? { ...ASKS[0], id }));
      return answer({ v: 1, entity: `ask-${child}`, rows: [], next: null, version: 1, indexedAt });
    }
    if (request.method === 'GET' && request.path === '/v1/board/find') {
      const page = query.has('since')
        ? { v: 1, tasks: [], gone: [], reset: false, version: 1 }
        : {
            v: 1,
            tasks: query.has('lane') ? ROWS.filter(one => one.laneId === query.get('lane')) : ROWS,
            next: null,
            version: 1,
            category: null,
          };
      if (!query.has('since')) {
        const check = FindPageSchema.safeParse(page);
        if (!check.success) issues.push(`FIND ${JSON.stringify(check.error.issues.slice(0, 4)).slice(0, 700)}`);
      }
      return answer(page);
    }
    if (request.method === 'GET' && request.path === '/v1/board/counts')
      return answer({
        counts: { closedHidden: 0, stale: 0, orphaned: 0, active: 1 },
        lanes: { [PROJECT]: { doing: 1, built: 1, proving: 1, spec: 1, ready: 1 } },
        version: 1,
        quarantined: [],
      });
    // The Loops half of a task's page (review rounds and watch): this task has no run and no watch.
    const rounds = request.method === 'GET' ? /^\/v1\/rounds\/(F\d+)\/detail$/u.exec(request.path) : null;
    if (rounds !== null)
      return answer({ task: rounds[1], run: null, round: null, verdicts: [], needs: [], verify: [], notes: [], rulings: 0, judge: null, headStatus: null, breaker: null, stepBack: null, watch: null });
    if (request.method === 'GET' && request.path === '/v1/board/ids') return answer({ ids: TASKS.map(one => one.id) });
    if (request.method === 'GET' && request.path === '/v1/board/projects') {
      const projects = { projects: [{ id: PROJECT, name: 'login', path: LOGIN }], current: null };
      const check = BoardProjectsResponseSchema.safeParse(projects);
      if (!check.success) issues.push(`PROJECTS ${JSON.stringify(check.error.issues.slice(0, 4)).slice(0, 700)}`);
      return answer(projects);
    }
    if (request.method === 'GET' && request.path === '/v1/board')
      return answer({ projectId: PROJECT, laneSet: null, cards: ROWS, counts: { closedHidden: 0, stale: 0, orphaned: 0, active: 1 }, nextCursor: null, quarantined: [] });
    const taskHit = request.method === 'GET' ? taskPath.exec(request.path) : null;
    if (taskHit !== null) {
      const found = taskOf(taskHit[1] ?? '');
      if (taskHit[2] !== undefined) return answer({ v: 1, rows: found?.history ?? [], next: null, version: 1 });
      if (found !== undefined) return answer({ card: found });
    }
    const fallback = answerFor(request);
    if (fallback !== undefined) {
      who = 'fake';
      return fallback;
    }
    unanswered.push(`${request.method} ${request.path}`);
    return answer({ code: 'not_found', error: 'the fake machine has no answer' }, 404);
  } finally {
    seen.push(`${who} ${key}`);
  }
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
