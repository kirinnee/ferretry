/**
 * THROWAWAY (website pictures, ROUND 9 part 7: "Skills, MCP servers and tools, in one link"; never merged): THE REAL APP
 * (`App` over the real generated surfaces, every shipped plugin's own app half) over ONE FAKE MACHINE, for the website's story.
 * A copy of the round-8 window scene (`zz-p1w-scene.tsx`): the same list of SIX DIFFERENT ferrets of TWO projects; Thursday Oct 29.
 * No daemon, no network, nothing of any real machine. Nothing of the app is changed.
 *
 *   /d/ws/sharing/registries?e=<this entry>                     Sharing › My registries: the real page. The test clicks the way a person does:
 *                                                              the registry, an item's Share…, Send a copy, Confirm and make link
 *   …&review=mcp | review=skill                               the REAL install review sheet (`PublicReview`, a link a teammate opened) is
 *                                                              MOUNTED BY THIS SCENE over the real window (its machine answers come from the
 *                                                              registry's own unit-test client); the app's own way there (a second browser
 *                                                              opening the link from the encrypted store) is not driven by the test
 *   ?theme=watercolour-<mode>&style=paint&palette=watercolour&mode=<mode>   open wearing Paint with Watercolour
 *
 * `window.__fakeRequests` lists every path the page asked for that the fake machine has no answer for;
 * `window.__seenRequests` lists every path the page asked for.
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
import { startOnStudio } from '../../support/browser/studio-start.ts';
import { PublicReview } from '../../../../plugins/registry/app/features/registries/public-install-sheet.tsx';
import { daemonConnection } from '../../../../plugins/registry/app/lib/machine.ts';
import {
  OwnedRegistryListSchema,
  OwnedRegistryLinkSchema,
  RegistryInstallPreviewSchema,
  registryLinkUrl,
} from '../../../../plugins/registry/contract/wire/index.ts';
import { fakeClient } from '../../../../plugins/registry/tests/unit/app/support/registry-client.ts';
import { downloadPreview } from '../../../../plugins/registry/tests/unit/app/support/download-links.ts';
import { installPreview } from '../../../../plugins/registry/tests/unit/app/support/registry-views.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const surfaces = generated.surfaces;

// ─── the list: six different ferrets of two projects (made up), as the round-8 window scene ───────────────────────
// The list shows a ferret's TASK TITLE, grouped by the folder's own name; a 240 px drawer cuts a title after about 22 letters,
// so every title differs inside those letters. The groups stand busiest first, then by name.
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
  quota:
    (byId.get(id) ?? FERRETS[0]).harness === 'codex'
      ? { fiveHourPercent: 21, weeklyPercent: 17, provider: 'openai' }
      : { fiveHourPercent: 12, weeklyPercent: 38, provider: 'claude' },
});

// ─── the catalog (made up): one registry of Kai's laptop, with a skill, an MCP server and a tool ──────────────────
// Made-up ids in the real formats (a daemon id is base64url; its first 10 signs the link).
const PUBLISHER = `fy_daemon_${'K4pX9mQ2rT6wLn3vB7yC5dH8sJ2fG1eZ4aU0cPbD3iE'}`;
const DIGEST = `sha256:${'9f3c7a1e5b2d8046'.repeat(4)}`;
const REGISTRY = `cat_${'t'.repeat(22)}`;
const SKILL_ID = `itm_${'m'.repeat(22)}`;
const MCP_ID = `itm_${'n'.repeat(22)}`;
const TOOL_ID = `itm_${'x'.repeat(22)}`;
const LINK_ID = `lnk_${'k'.repeat(22)}`;
/** Thursday Oct 29 2026, the story's day. The test holds the page's clock at 10:00 that morning. */
const at = (hour: number, day = 29): string => `2026-10-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const PUBLISHED = at(10, 17);

// Short on purpose: on a phone BOTH files must stand whole in 420 css px.
const SKILL_MD = [
  '# Meeting notes',
  '',
  'Turn a call into short notes.',
  '',
  '1. List who was there.',
  '2. Write each decision.',
  '3. List next steps.',
].join('\n');
const TRIM_SH = ['#!/usr/bin/env sh', 'sed "s/ um / /g" "$1"'].join('\n');
const FILES = [
  { label: 'Skill file SKILL.md', text: SKILL_MD, document: true },
  { label: 'Skill file trim.sh', text: TRIM_SH, document: true },
];
const RUNS = [
  { label: 'Starts', text: 'npx -y @nova-team/notes-mcp@3.0.1 --read-only', document: false },
  { label: 'Network host', text: 'notes.nova-team.example', document: false },
  { label: 'Variable NOTES_REGION', text: 'west', document: false },
];

const version = (itemVersion: number) => [
  { version: 1, digest: DIGEST, size: 900, publishedAt: at(10, 10) },
  { version: itemVersion, digest: DIGEST, size: 1200, publishedAt: PUBLISHED },
];
const registry = {
  id: REGISTRY,
  name: 'Team skills',
  description: 'Skills, MCP servers and tools for the login work',
  publisherName: 'kai-laptop',
  role: 'collection',
  visibility: 'members',
  revision: 4,
  issuedAt: PUBLISHED,
  createdAt: at(10, 10),
  items: [
    {
      itemId: SKILL_ID,
      kind: 'skill',
      name: 'meeting-notes',
      summary: 'Turn a call transcript into short notes',
      source: { kind: 'skill', path: '/home/kai/.claude/skills/meeting-notes/SKILL.md' },
      current: 3,
      versions: version(3),
    },
    {
      itemId: MCP_ID,
      kind: 'mcp',
      name: 'meeting-notes',
      summary: 'Search and add to the team notes',
      source: { kind: 'mcp', id: 'meeting-notes', name: 'meeting-notes' },
      current: 2,
      versions: version(2),
    },
  ],
};
/** The list as the machine would answer it. Parsed here, so a shape this base does not read costs the MCP row (or the list), never the page. */
const registryList = (items: readonly unknown[]): unknown => ({ publisher: PUBLISHER, defaultRegistryId: REGISTRY, registries: [{ ...registry, items }] });
const REGISTRIES: unknown = (() => {
  const [skill, mcp] = registry.items;
  if (skill === undefined) return { publisher: PUBLISHER, registries: [] };
  try {
    return OwnedRegistryListSchema.parse(registryList(mcp === undefined ? [skill] : [skill, mcp]));
  } catch {
    try {
      return OwnedRegistryListSchema.parse(registryList([skill]));
    } catch {
      return { publisher: PUBLISHER, registries: [] };
    }
  }
})();

/** Every fixture is parsed inside this guard: a shape this base does not read is NAMED on the page (`window.__shapeErrors`), never a blank page. */
const shapeErrors: string[] = [];
(window as unknown as { __shapeErrors: string[] }).__shapeErrors = shapeErrors;
function guarded<T>(name: string, make: () => T): T | null {
  try {
    return make();
  } catch (error) {
    shapeErrors.push(`${name}: ${String(error).slice(0, 900)}`);
    return null;
  }
}
const LINK_PREVIEW = guarded("link preview", () =>
  downloadPreview({
  itemId: SKILL_ID,
  version: 3,
  newItem: false,
  name: 'meeting-notes',
  itemKind: 'skill',
  summary: 'Turn a call transcript into short notes',
  review: FILES,
    digest: DIGEST,
    envelopeBytes: 18_400,
  }),
);
const link = guarded("link", () =>
  OwnedRegistryLinkSchema.parse({
  linkId: LINK_ID,
  itemId: SKILL_ID,
  name: 'meeting-notes',
  itemKind: 'skill',
  version: 3,
  kind: 'one-time',
  state: 'live',
  createdAt: at(10),
  servedSince: at(10),
    expiresAt: at(11),
    opens: 0,
  }),
);
const MADE = guarded("made link", () => ({
  link: link ?? undefined,
  url: registryLinkUrl("https://app.example.test", {
    bundleId: "5Rw8Kd2Nq7Xz4Jm6Pb3Tva",
    key: "T6wLn3vB7yC5dH8sJ2fG1eZ4aU0cPbD3iEK4pX9mQ2r",
    publisher: PUBLISHER,
  }),
}));
const LINK_LIST = { publisher: PUBLISHER, links: link === null ? [] : [link], max: 50 as const };

/** The install review a teammate reads: the SAME skill and the SAME MCP server, from a link Kai's laptop signed. */
const linkProvenance = (kind: 'skill' | 'mcp', name: string, itemId: string, itemVersion: number) => ({
  source: 'link' as const,
  publisher: PUBLISHER,
  publisherName: 'kai-laptop',
  linkId: LINK_ID,
  itemId,
  kind,
  name,
  version: itemVersion,
  digest: DIGEST,
});
const BASE_PREVIEW = guarded("base preview", () => installPreview());
/** The repo's own parsed preview, with the story's fields over it: every field this base needs is carried, none is guessed. */
const reviewOf = (name: string, change: Record<string, unknown>): unknown =>
  guarded(name, () => (BASE_PREVIEW === null ? null : RegistryInstallPreviewSchema.parse({ ...BASE_PREVIEW, ...change })));
const MCP_REVIEW = reviewOf("mcp review", {
  previewId: `cip_${'p'.repeat(22)}`,
  expiresAt: '2026-10-29T10:10:00.000Z',
  provenance: linkProvenance('mcp', 'meeting-notes', MCP_ID, 2),
  publisher: { daemonId: PUBLISHER, name: 'kai-laptop', firstSeen: false },
  target: { scope: 'machine' },
  destination: 'the MCP setup meeting-notes on this machine',
  review: RUNS,
  secrets: [{ placeholder: 'NOTES_TOKEN' }],
  warnings: [],
  publishedAt: PUBLISHED,
  mcpUse: { everywhere: true, profiles: [] },
});
const SKILL_REVIEW = reviewOf("skill review", {
  previewId: `cip_${'q'.repeat(22)}`,
  expiresAt: '2026-10-29T10:10:00.000Z',
  provenance: linkProvenance('skill', 'meeting-notes', SKILL_ID, 3),
  publisher: { daemonId: PUBLISHER, name: 'kai-laptop', firstSeen: false },
  target: { scope: 'project', projectRoot: '/work/login', harness: 'claude' },
  destination: 'login › .claude/skills/meeting-notes',
  review: FILES,
  secrets: [],
  warnings: [],
  publishedAt: PUBLISHED,
});
const the = (name: string, value: unknown): unknown => {
  if (value === null) throw new Error(`the ${name} fixture did not parse`);
  return value;
};

// ─── the machine ─────────────────────────────────────────────────────────────────────────────────────────────────
const unanswered: string[] = [];
const seen: string[] = [];
const renumbered: string[] = [];
(window as unknown as { __fakeRequests: string[]; __seenRequests: string[]; __renumbered: string[] }).__fakeRequests = unanswered;
(window as unknown as { __seenRequests: string[] }).__seenRequests = seen;
(window as unknown as { __renumbered: string[] }).__renumbered = renumbered;

/** The repo's fake machine grants no `sharing` to this device; the story's machine does (a made-up grant, the same shape as its others). */
const SHARING_GRANT = {
  capability: 'sharing',
  use: true,
  configure: true,
  granted: { use: true, configure: true },
  useRefusal: 'granted',
  configureRefusal: 'granted',
  mayGrant: false,
  origin: 'default',
};
const grantsAnswer = answerFor({ method: 'GET', path: '/v1/grants' } as TransportRequest);
const grantsBody = grantsAnswer?.body;
const GRANTS =
  typeof grantsBody === 'object' && grantsBody !== null && Array.isArray((grantsBody as { capabilities?: unknown[] }).capabilities)
    ? { ...(grantsBody as Record<string, unknown>), capabilities: [...(grantsBody as { capabilities: unknown[] }).capabilities, SHARING_GRANT] }
    : undefined;
const mineRe = new RegExp(`^/v1/ferrets/(${[...byId.keys()].join('|')})$`, 'u');
/**
 * THE INBOX NUMBER IS THREE. The repo's own fake machine answers the ask list with THIRTY invented rows ("Invented question number N?"), so the
 * Inbox badge reads 30. The story's machine holds three: the same answer with its rows cut to the first three (the owner's word of 26 Dec).
 */
const threeAsks = (request: TransportRequest): TransportAnswer | undefined => {
  const body = answerFor(request)?.body;
  if (typeof body !== 'object' || body === null || !Array.isArray((body as { rows?: unknown[] }).rows)) return undefined;
  const rows = (body as { rows: unknown[] }).rows;
  if (rows.length > 3) renumbered.push(`${request.path}: ${rows.length} rows answered as 3`);
  return json({ ...(body as Record<string, unknown>), rows: rows.slice(0, 3) });
};
const transport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  seen.push(`${request.method} ${request.path}`);
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
  // The story's ferrets stand in for the fake machine's; every other answer is the repo's own fake machine's.
  if (request.method === 'GET' && request.path === '/v1/ferrets') return json(FERRETS);
  const mine = request.method === 'GET' ? mineRe.exec(request.path) : null;
  if (mine !== null) return json(summaryOf(mine[1] ?? FERRETS[0].id));
  // The catalog: this machine's registry and its links (the registry plugin's own routes).
  if (request.method === 'GET' && request.path === '/v1/grants' && GRANTS !== undefined) return json(GRANTS);
  if (request.method === 'GET' && request.path === '/v1/registries') return json(REGISTRIES);
  if (request.method === 'GET' && request.path === '/v1/registry-links/store') return json({ available: true, sentence: 'Ready' });
  if (request.method === 'GET' && request.path === '/v1/registry-links') return json(LINK_LIST);
  if (request.method === 'POST' && request.path === '/v1/registry-links/preview') return json(the("link preview", LINK_PREVIEW));
  if (request.method === 'POST' && request.path === '/v1/registry-links') return json(the("made link", MADE));
  if (request.method === 'GET' && request.path === '/v1/agenda/asks') {
    const three = threeAsks(request);
    if (three !== undefined) return three;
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

// ─── the install review, MOUNTED over the real window by this scene (the app's real sheet, the registry's own test client) ──
const review = params.get('review');
const reviewClient = fakeClient({
  'POST /v1/registry-installs/machine/link-preview': () => the("MCP review", MCP_REVIEW),
  'POST /v1/registry-installs/project/link-preview': () => the("skill review", SKILL_REVIEW),
  'GET /v1/secrets': () => ({
    v: 1,
    health: 'ready',
    // NAMES only, as the store lists them: a value is never in an answer.
    secrets: [
      { name: 'NOTES_TOKEN', createdAt: at(10, 1), updatedAt: at(10, 20) },
      { name: 'DEPLOY_KEY', createdAt: at(10, 1), updatedAt: at(10, 1) },
    ],
    references: [],
  }),
});
const reviewSheet =
  review === 'mcp' || review === 'skill' ? (
    <PublicReview
      connection={daemonConnection({ daemonId: 'ws', daemonName: 'workshop-host' })}
      createClient={reviewClient.factory}
      locator={{ openedId: review === 'mcp' ? `cip_${'p'.repeat(22)}` : `cip_${'q'.repeat(22)}`, expiresAt: '2026-10-29T10:10:00.000Z' }}
      target={review === 'mcp' ? { scope: 'machine' } : { scope: 'project', projectRoot: '/work/login', harness: 'claude' }}
      name={review === 'mcp' ? 'meeting-notes' : 'meeting-notes'}
      isMcp={review === 'mcp'}
      queryOmitted={false}
      branchNote={undefined}
      onClose={() => undefined}
    />
  ) : null;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <>
      <App
        runtime={runtime}
        themes={themes}
        layouts={new DeviceLayoutStore(storage)}
        browser={window}
        scroll={new ScrollMemory(null)}
      />
      {reviewSheet}
    </>,
  );
