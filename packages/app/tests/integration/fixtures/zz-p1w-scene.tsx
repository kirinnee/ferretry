/**
 * THROWAWAY (website pictures, ROUND 8: the big window, again; never merged): THE REAL APP (`App` over the real generated
 * surfaces, every shipped plugin's own app half) over ONE FAKE MACHINE, for the website's story. A copy of the round-7 scene
 * (itself a copy of `mobile-scene.tsx` at cfb055d8) whose ferret list is SIX DIFFERENT ferrets of TWO projects (the owner's
 * words of 26 Dec: no title twice, nothing empty below): Kai (Claude Code) or Mika (Codex) on the login form, Rex, Nova,
 * Juno, Pip (an agent on Haiku) and Sage; Thursday Oct 29. No daemon, no network, nothing of any real machine. Nothing of the
 * app is changed: the frame, the drawer with the ferret list, the chat, the message box are the app's own.
 *
 *   /d/ws/ferrets/kai/chat?e=<this entry>&who=claude   Kai's chat (Claude Code, claude-opus-5-6): the first row is Kai's
 *   /d/ws/ferrets/mika/chat?e=<this entry>&who=codex   Mika's chat (Codex, gpt-6.2-sol): the SAME list, the first row is Mika's
 *   ?theme=watercolour-<mode>&style=paint&palette=watercolour&mode=<mode>   open wearing Paint with Watercolour (as mobile-scene does)
 *   ?rows=full                                           a SPARE list: the six and six more (login 7, website 5), to see the column filled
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

// ─── the list: six different ferrets of two projects (made up) ─────────────────────────────────────────────────────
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
  ['{fix}', '{fix}', 'claude-code', 'claude-opus-5-6', LOGIN, FIX, 'idle', 0],
  ['rex', 'rex', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Add a reset-password email', 'working', 3],
  ['nova', 'nova', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Rate-limit the sign-in route', 'idle', 12, 'CI'],
  ['juno', 'juno', 'claude-code', 'claude-opus-5-6', WEBSITE, 'Rewrite the install page', 'idle', 7],
  // An AGENT (mode `auto`): counted under Agents, a row of its own (no parent).
  ['pip', 'pip', 'claude-code', 'claude-haiku-5-5', WEBSITE, 'Check the links in the guide', 'working', 25],
  ['sage', 'sage', 'claude-code', 'glm-5.4', WEBSITE, 'Draft the release notes', 'idle', 41],
];
/** Only with `?rows=full` (a spare): six more, older, so the column is filled to its foot. */
const MORE: readonly Row[] = [
  ['wren', 'wren', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Keep me signed in on a reload', 'idle', 55],
  ['ollie', 'ollie', 'claude-code', 'claude-haiku-5-5', LOGIN, 'Test the sign-up flow on a phone', 'working', 70],
  ['dana', 'dana', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Move the session cookie to HttpOnly', 'idle', 95, 'review'],
  ['felix', 'felix', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Show one error for a wrong password', 'idle', 130],
  ['iris', 'iris', 'claude-code', 'claude-sonnet-5-5', WEBSITE, 'Add screenshots to the setup page', 'working', 80],
  ['tess', 'tess', 'claude-code', 'claude-haiku-5-5', WEBSITE, 'Fix the spelling in the FAQ', 'idle', 110],
];

// The first row is the story's fix, told once by Claude Code (Kai) and once by Codex (Mika): the SAME list, another ferret on it.
const codex = params.get('who') === 'codex';
const fix = codex
  ? { id: 'mika', name: 'mika', harness: 'codex' as const, model: 'gpt-6.2-sol' }
  : { id: 'kai', name: 'kai', harness: 'claude-code' as const, model: 'claude-opus-5-6' };
const rowsOf = (row: Row): Row => (row[0] === '{fix}' ? [fix.id, fix.name, fix.harness, fix.model, ...row.slice(4)] : row);
const ROWS = [...SIX, ...(params.get('rows') === 'full' ? MORE : [])].map(rowsOf);
const FERRETS = ROWS.map(([id, name, harness, model, folder, title, state, minutes, parked]) => ({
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

// ─── the conversation: the rows of round 6 part 1 (p1a), the same words, in the fake machine's own row shape ──────────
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
const PATCH = [
  '*** Begin Patch',
  '*** Update File: src/login/form.ts',
  '@@',
  '-  send(email, pass);',
  '-  if (!email) fail();',
  '+  if (!email) return fail();',
  '+  send(email, pass);',
  '*** End Patch',
].join('\n');
const REQUEST = 'The login form lets people submit an empty email. Can you fix it?';
const FOUND = "Found it: the check runs after the send. I'll move it before.";
const DONE = 'Done. An empty email now shows the error and sends nothing. The login tests pass.';

/** Claude Code's tools: Read, Edit, Bash. */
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
/** Codex's tools: exec, apply_patch. */
const CODEX_ROWS = [
  text(1, 'user', REQUEST, 1),
  text(2, 'assistant-text', FOUND, 2),
  call(3, 'exec', 'cmd: "cat src/login/form.ts"', 3),
  result(4, 3, 'ok', 4),
  call(5, 'apply_patch', PATCH, 5),
  result(6, 5, 'Success. Updated the following files:\nM src/login/form.ts', 6),
  call(7, 'exec', 'cmd: "bun test src/login"', 7),
  result(8, 7, '14 pass\n0 fail', 8),
  text(9, 'assistant-text', DONE, 9),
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
conversationSync(runtime, codex ? CODEX_ROWS : CLAUDE_ROWS);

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
