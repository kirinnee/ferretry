/**
 * THROWAWAY (website pictures, ROUND 9, PART 4: "Pair with a code. Guard what matters with your passkey."; never merged):
 * THE REAL APP (`App` over the real generated surfaces, every shipped plugin's own app half) over ONE FAKE MACHINE. A copy
 * of the round-8 window scene (`p8W/src/zz-p1w-scene.tsx`: six different ferrets of two projects) with four answers of the
 * story's own. No daemon, no network, nothing of any real machine. Nothing of the app is changed.
 *
 *   /d/ws/settings/access/devices?e=<this entry>&scene=pair      "Add a device" pressed: a FIXED FAKE code and its QR
 *   /d/ws/settings/access/devices?e=<this entry>&scene=passkey   the same press, refused by the machine: the passkey prompt
 *   /d/ws/settings/vault/secrets?e=<this entry>&scene=secret     Settings › Secrets: names only, never a value
 *   /d/ws/ferrets/rex/chat?e=<this entry>&scene=approve          Rex's chat with its ask (the machine's Agenda holds one)
 *   ?theme=watercolour-<mode>&style=paint&palette=watercolour&mode=<mode>   open wearing Paint with Watercolour
 *
 * The pairing code is the FIXED FAKE one every screenshot of the app uses (`docs/pairing.md`): never a live credential.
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
const SCENE = params.get('scene') ?? 'pair';

// ─── the list: six different ferrets of two projects (made up; the round-8 window's list, unchanged) ────────────────
const STORY_AT = Date.UTC(2026, 9, 29, 10, 0, 0);
const ago = (minutes: number): string => new Date(STORY_AT - minutes * 60_000).toISOString();
const LOGIN = '/work/login';
const WEBSITE = '/work/website';
const FIX = 'Fix the login form: an empty email can be sent';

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
  ['rex', 'rex', 'claude-code', 'claude-opus-5-6', LOGIN, 'Add a reset-password email', 'idle', 3],
  ['nova', 'nova', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Rate-limit the sign-in route', 'idle', 12, 'CI'],
  ['juno', 'juno', 'claude-code', 'claude-opus-5-6', WEBSITE, 'Rewrite the install page', 'idle', 7],
  // An AGENT (mode `auto`): counted under Agents, a row of its own (no parent).
  ['pip', 'pip', 'claude-code', 'claude-haiku-5-5', WEBSITE, 'Check the links in the guide', 'working', 25],
  ['sage', 'sage', 'claude-code', 'glm-5.4', WEBSITE, 'Draft the release notes', 'idle', 41],
];
/** Only with `?rows=full` (a spare twin): six more, older, so the column is filled to its foot (the round-8 window's spare list). */
const MORE: readonly Row[] = [
  ['wren', 'wren', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Keep me signed in on a reload', 'idle', 55],
  ['ollie', 'ollie', 'claude-code', 'claude-haiku-5-5', LOGIN, 'Test the sign-up flow on a phone', 'working', 70],
  ['dana', 'dana', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Move the session cookie to HttpOnly', 'idle', 95, 'review'],
  ['felix', 'felix', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Show one error for a wrong password', 'idle', 130],
  ['iris', 'iris', 'claude-code', 'claude-sonnet-5-5', WEBSITE, 'Add screenshots to the setup page', 'working', 80],
  ['tess', 'tess', 'claude-code', 'claude-haiku-5-5', WEBSITE, 'Fix the spelling in the FAQ', 'idle', 110],
];
const FERRETS = [...SIX, ...(params.get('rows') === 'full' ? MORE : [])].map(([id, name, harness, model, folder, title, state, minutes, parked]) => ({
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

// ─── PART 4, scene "pair": THE FIXED FAKE CODE (never a live credential) and a made-up link; the QR is the app's own drawing ─
const DAEMON = 'fy_daemon_k7q2m9x4n8v1b6c5z0wd2f8a3e6r9t1y5u7i2o4p6m1';
const CODE = '2345-6789';
const DAEMON_URL = 'https://workshop.example';
const minted = (): Record<string, unknown> => ({
  pairingId: 'fy_pair_q2m9x4n8v1b6c5z0wd2f8a',
  code: CODE,
  ttlSeconds: 120,
  daemonId: DAEMON,
  daemonName: 'workshop-host',
  grants: 'full',
  form: 'phone',
  daemonUrl: DAEMON_URL,
  // The link's fragment is the app's own format (`formatPairingFragment`): the schema checks it against the code and the address.
  pairUrl: `https://ferretry.example/pair#v1;url=${encodeURIComponent(DAEMON_URL)};code=${CODE};fp=${DAEMON}`,
  reach: 'any-device',
  expiresAt: new Date(Date.now() + 119_000).toISOString(),
});

// ─── scene "secret": the store's inventory, NAMES ONLY (the app never returns a value) ────────────────────────────────
const SECRETS_VIEW = {
  v: 1,
  health: 'ready',
  secrets: [
    { name: 'WORKSHOP_NPM_PUBLISH_TOKEN', createdAt: ago(21 * 1440), updatedAt: ago(4 * 1440) },
    { name: 'LIGHTHOUSE_STRIPE_TEST_KEY', createdAt: ago(30 * 1440), updatedAt: ago(9 * 1440) },
    { name: 'GITHUB_MCP_TOKEN', createdAt: ago(12 * 1440), updatedAt: ago(12 * 1440) },
    { name: 'TRANSIENT_DEMO_KEY', createdAt: ago(2 * 1440), updatedAt: ago(2 * 1440) },
  ],
  references: [
    { name: 'WORKSHOP_NPM_PUBLISH_TOKEN', origin: 'config/components/npm → token', resolved: true },
    { name: 'LIGHTHOUSE_STRIPE_TEST_KEY', origin: 'config/components/stripe → apiKey', resolved: true },
    { name: 'GITHUB_MCP_TOKEN', origin: 'config/components/mcp/github → token', resolved: true },
  ],
};

// ─── scene "approve": ONE ask the machine's Agenda holds, Rex's: a big step that waits for the owner's OK ──────────────
const ASK = {
  // An ask id is `A` and a number (the contract: AgendaIdSchema); the fake machine's own asks run A1 to A30.
  id: 'A31',
  source: 'agent-raised',
  sourceRef: null,
  sourceSeq: 1,
  subject: 'Delete the old tokens table and write it again?',
  why: 'It has no expiry column, so a reset link works forever. The 14 old rows are dropped.',
  waitingSince: ago(9),
  howToResolve: 'Answer it.',
  raisedBy: 'agent',
  raisedBySession: 'rex',
  raisedByName: 'rex',
  // The ask the app draws as an APPROVAL ("Needs your OK", Approve and Deny): the stem's "Big steps wait for your OK".
  ask: { kind: 'permission' },
};
/** Three open questions in the Agenda's row shape: the count the Inbox icon shows (a small, made-up number). In the approve scene one is Rex's own; in the other scenes they belong to three other ferrets of the two projects, ferrets that are not in the window's list of six, so that list stays as the round-8 window's (login 3, website 3). Their ages count from the real clock, as the app counts them. */
const realAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const askRow = (id: string, title: string, ferret: string, minutes: number) => ({
  id,
  ref: `^${id}`,
  type: 'choice',
  state: 'open',
  title,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'ferret', ref: ferret },
  from: ferret,
  raisedBy: 'agent',
  at: realAgo(minutes),
});
const OTHER_ASKS = [
  askRow('A32', 'Keep me signed in on a reload: may I drop the old cookie?', 'wren', 26),
  askRow('A33', 'Which screenshots go on the setup page?', 'iris', 41),
];
const ASKS = SCENE === 'approve' ? [askRow('A31', ASK.subject, 'rex', 9), ...OTHER_ASKS] : [askRow('A31', 'Test the sign-up flow on a phone: which browser?', 'ollie', 9), ...OTHER_ASKS];

// ─── the paired devices of Settings › Devices: made-up devices with the story's own dates (Thursday Oct 29) ──────────
const CAPS = ['fleet', 'terminal', 'browser', 'filesystem', 'warden', 'pairing', 'secrets', 'sharing', 'voice', 'device'] as const;
const grantsOf = (narrow: (capability: string) => { use: boolean; configure: boolean }): Record<string, unknown> =>
  Object.fromEntries(CAPS.map(capability => [capability, narrow(capability)]));
const FULL_GRANTS = grantsOf(() => ({ use: true, configure: true }));
const PAIRED_DEVICES = {
  devices: [
    { id: 'fy_device_id_l3j7v9c1h5g2y8s4r6t1uw', name: 'Mika’s laptop', platform: 'browser', createdAt: '2026-10-05T09:00:00.000Z', lastSeenAt: '2026-10-29T09:00:00.000Z', idleExpiresAt: '2026-11-28T00:00:00.000Z', pairedOver: 'direct', grants: FULL_GRANTS },
    { id: 'fy_device_id_p4w8n2q6z1x9r5t7m3b0dk', name: 'Kai’s phone', platform: 'browser', createdAt: '2026-10-02T09:00:00.000Z', lastSeenAt: '2026-10-29T10:00:00.000Z', idleExpiresAt: '2026-11-29T00:00:00.000Z', pairedOver: 'relay', grants: FULL_GRANTS },
  ],
  hostLocal: false,
  thisDeviceId: 'fy_device_id_l3j7v9c1h5g2y8s4r6t1uw',
  mayWiden: FULL_GRANTS,
};

// ─── the conversation of scene "approve": Rex's rows, in the fake machine's own row shape ─────────────────────────────
const at = (second: number): string => new Date(STORY_AT + second * 1000).toISOString();
const text = (seq: number, kind: 'user' | 'assistant-text', words: string, second: number) => ({
  id: `story:${seq}`,
  version: { epoch: 1, seq },
  kind,
  text: words,
  at: at(second),
});
const REX_ROWS = [
  text(1, 'user', 'Add a reset-password email. Send it from the address the app already uses for sign-in.', 1),
  text(2, 'assistant-text', 'Found where sign-in hands its mail. The reset email needs a template and a table for its tokens.', 2),
  text(3, 'assistant-text', 'The tokens table has no expiry column, so I can add one, or write the table again without the old rows.', 3),
];
const CLAUDE_ROWS = [
  text(1, 'user', FIX, 1),
  text(2, 'assistant-text', 'Found it: the check runs after the send. I will move it before.', 2),
];

const unanswered: string[] = [];
(window as unknown as { __fakeRequests: string[] }).__fakeRequests = unanswered;

const mineRe = new RegExp(`^/v1/ferrets/(${[...byId.keys()].join('|')})$`, 'u');
const transport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
  // The story's ferrets stand in for the fake machine's; every other answer is the repo's own fake machine's.
  if (request.method === 'GET' && request.path === '/v1/ferrets') return json(FERRETS);
  const mine = request.method === 'GET' ? mineRe.exec(request.path) : null;
  if (mine !== null) return json(summaryOf(mine[1] ?? FERRETS[0].id));
  // The story's four answers. The Agenda is the story's own in every scene, so no ferret of the repo's fake machine waits on the owner.
  if (request.method === 'GET' && request.path === '/v1/agenda/open')
    return json({ sessions: SCENE === 'approve' ? [{ sessionId: 'rex', items: [ASK] }] : [] });
  if (request.method === 'GET' && request.path === '/v1/agenda/asks') {
    // One ferret's own list (its chat's agenda line) is only that ferret's asks, as the daemon filters them.
    const scope = request.query?.in;
    const ferret = typeof scope === 'string' && scope.startsWith('ferret:') ? scope.slice('ferret:'.length) : null;
    const rows = ferret === null ? ASKS : ASKS.filter(row => row.about.ref === ferret);
    return json({ v: 1, entity: 'ask', rows: request.query?.cursor === undefined ? rows : [], next: null, version: 1, indexedAt: realAgo(1) });
  }
  if (request.method === 'GET' && request.path === '/v1/pair/devices') return json(PAIRED_DEVICES);
  // Rex works in agenda mode, so its chat draws the agenda line over the composer (the app's own rule for where an ask shows in a chat).
  if (request.method === 'GET' && /^\/v1\/ferrets\/[a-z]+\/agenda-mode$/u.test(request.path))
    return json({
      enabled: SCENE === 'approve',
      restartRequired: false,
      note: SCENE === 'approve' ? 'This ferret keeps an agenda.' : 'This ferret keeps no agenda.',
    });
  if (request.method === 'POST' && request.path === '/v1/pair/code')
    return SCENE === 'passkey'
      ? json({ code: 'grant_step_up_required', error: 'Confirm it is you before a device is added.', demand: { capability: 'pairing', axis: 'use', act: 'add-device' } }, 403)
      : json(minted());
  if (request.method === 'GET' && request.path === '/v1/secrets' && SCENE === 'secret') return json(SECRETS_VIEW);
  const answer = answerFor(request);
  if (answer !== undefined) return answer;
  unanswered.push(`${request.method} ${request.path}`);
  return json({ code: 'not_found', error: 'the fake machine has no answer' }, 404);
});
// The scene machine is simply up: its live feed answers at once.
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
conversationSync(runtime, SCENE === 'approve' ? REX_ROWS : CLAUDE_ROWS);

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
