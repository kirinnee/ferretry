/**
 * THROWAWAY (website pictures, ROUND 9 part 5 "Every minute, every token, every dollar."; never merged): THE REAL APP (`App` over the
 * real generated surfaces, every shipped plugin's own app half) over ONE FAKE MACHINE, for the website's story. A copy of the round-8
 * window scene (`zz-p1w-scene.tsx`, itself a copy of `mobile-scene.tsx` at cfb055d8): the same six ferrets of two projects (login,
 * website), older ones of the same two projects under them so the list is filled, and the story's own answers for Insights (what is
 * left, the sessions of 14 days, what commands cost), the running ferrets and one ferret's Time. Thursday Oct 29. No daemon, no
 * network, nothing of any real machine. Nothing of the app is changed.
 *
 *   /d/ws/insights?e=<this entry>                       Insights: What is left, the figures, By model, Commands
 *   /d/ws/ferrets/kai/chat?e=<this entry>               Kai's chat; its Time panel opens from "+" as a person opens it
 *   ?theme=watercolour-<mode>&style=paint&palette=watercolour&mode=<mode>   open wearing Paint with Watercolour
 *   ?rows=<n>                                            how many ferrets the list holds (the story's six first, then older ones:
 *                                                        n = 7 is login 4 / website 3, n = 8 is 4 / 4, and so on to 14)
 *
 * THE CLOCK: the test fixes the page's clock at 15:12 UTC on the story's day, so `Date.now()` here is that minute: every "in 41 min",
 * every reset and every day of the Insights rows is Thursday Oct 29 or before.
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

// ─── the list: the story's six ferrets of two projects, older ones of the same two under them (made up) ──────────────
// The list shows a ferret's TASK TITLE, grouped by the folder's own name; a 240 px drawer cuts a title after about 22 letters,
// so every title differs inside those letters. The groups stand busiest first, then by name; inside a group the newest change
// is first. The list box of a 620 px window holds two headings and fourteen rows, so six rows left more than half of it empty.
const STORY_AT = Date.UTC(2026, 9, 29, 10, 0, 0);
const ago = (minutes: number): string => new Date(STORY_AT - minutes * 60_000).toISOString();
const LOGIN = '/work/login';
const WEBSITE = '/work/website';
const FIX = 'Fix the login form: an empty email can be sent';

/** id, harness, model, folder, title, state, minutes since its last change, what it is parked on (a wait it declared). */
type Row = readonly [
  string,
  'claude-code' | 'codex',
  string,
  string,
  string,
  'idle' | 'working',
  number,
  string?,
];
/** The story's six (round 8), then the older ones, a login one and a website one by turns, so every count keeps "login" first. */
const ALL: readonly Row[] = [
  ['kai', 'claude-code', 'claude-opus-5-6', LOGIN, FIX, 'idle', 0],
  ['rex', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Add a reset-password email', 'working', 3],
  ['nova', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Rate-limit the sign-in route', 'idle', 12, 'CI'],
  ['juno', 'claude-code', 'claude-opus-5-6', WEBSITE, 'Rewrite the install page', 'idle', 7],
  // An AGENT (mode `auto`): counted under Agents, a row of its own (no parent).
  ['pip', 'claude-code', 'claude-haiku-5-5', WEBSITE, 'Check the links in the guide', 'working', 25],
  ['sage', 'claude-code', 'glm-5.4', WEBSITE, 'Draft the release notes', 'idle', 41],
  ['wren', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Keep me signed in on a reload', 'idle', 55],
  ['iris', 'claude-code', 'claude-sonnet-5-5', WEBSITE, 'Add screenshots to the setup page', 'working', 80],
  ['ollie', 'claude-code', 'claude-haiku-5-5', LOGIN, 'Test the sign-up flow on a phone', 'working', 70],
  ['tess', 'claude-code', 'claude-haiku-5-5', WEBSITE, 'Fix the spelling in the FAQ', 'idle', 110],
  ['dana', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Move the session cookie to HttpOnly', 'idle', 95],
  ['robin', 'claude-code', 'claude-opus-5-6', WEBSITE, 'Check the menu on a small screen', 'idle', 150],
  ['felix', 'claude-code', 'claude-sonnet-5-5', LOGIN, 'Show one error for a wrong password', 'idle', 130],
  ['lena', 'claude-code', 'glm-5.4', WEBSITE, 'Write the changelog for November', 'idle', 190],
];
const ROWS_N = Math.max(6, Math.min(ALL.length, Number(params.get('rows') ?? ALL.length) || ALL.length));
const ROWS = ALL.slice(0, ROWS_N);
const FERRETS = ROWS.map(([id, harness, model, folder, title, state, minutes, parked]) => ({
  id,
  name: id,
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

// ─── the conversation: the rows of round 8 (Kai's fix of the login form), in the fake machine's own row shape ─────────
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
const KAI_ROWS = [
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

// ─── the Inbox: three asks wait on the owner (the small number on the Inbox icon) ───────────────────────────────────
const nowIso = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const askRow = (n: number, title: string, minutes: number) => ({
  id: `A${String(n)}`,
  ref: `^A${String(n)}`,
  type: 'choice',
  state: 'open',
  title,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'ferret', ref: 'zoe' },
  from: 'zoe',
  raisedBy: 'agent',
  at: nowIso(minutes),
});
const ASKS = [
  askRow(1, 'Patch the guard, or rewrite the reader?', 14),
  askRow(2, 'Ship the relay fix today?', 50),
  askRow(3, 'Spend limit reached: pause, switch or warn?', 190),
];

// ─── the machine's logins: what is left of each plan (made up) ─────────────────────────────────────────────────────
const MIN = 60_000;
const inMinutes = (minutes: number): string => new Date(Date.now() + minutes * MIN).toISOString();
const loginStatus = (planType?: string): Record<string, unknown> => ({
  word: 'ready',
  label: 'Ready',
  reason: 'access_current',
  explanation: 'The access token is current.',
  lastCheckInconclusive: false,
  lastCheckedAt: nowIso(3),
  ...(planType === undefined ? {} : { planType }),
});
const signedIn = (
  id: string,
  harness: 'claude-code' | 'codex',
  label: string,
  usedBy: readonly string[],
  five: number,
  fiveInMin: number,
  week: number,
  weekReset: string,
  planType?: string,
): Record<string, unknown> => ({
  id,
  harness,
  harnesses: [harness],
  store: 'host',
  email: `${id}@example.invalid`,
  label,
  needsLabel: false,
  sharedWithTerminal: true,
  status: loginStatus(planType),
  usage: {
    fiveHour: { usedPercent: five, resetsAt: inMinutes(fiveInMin) },
    weekly: { usedPercent: week, resetsAt: weekReset },
    at: nowIso(3),
    source: harness === 'codex' ? 'codex-rollout' : 'claude-statusline',
  },
  usedBy,
  signIn: { available: false, reason: 'already signed in' },
  checkNow: { available: true },
  signOut: { available: true, sentence: 'Sign out of this login?', runtimesAffected: usedBy.length, signsOutTerminal: true },
});
/** A key login on a plan that measures a week (GLM's coding plan): its quota is read from the provider. */
const glm = (): Record<string, unknown> => ({
  id: 'glm-team',
  harness: 'claude-code',
  harnesses: ['claude-code'],
  store: 'environment',
  label: 'GLM (team)',
  needsLabel: false,
  sharedWithTerminal: false,
  environment: {
    preset: { id: 'zai-coding-plan', label: 'GLM Coding Plan', docs: 'https://docs.z.ai/devpack/overview' },
    variables: [
      { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://api.z.ai/api/anthropic' },
      { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['ZAI_API_KEY'], set: true },
    ],
    quotaSource: 'zai-coding-plan',
    missingSecrets: [],
    test: { available: true, spends: 'nothing', note: 'Reads how much of the plan is left.' },
  },
  status: loginStatus(),
  usage: {
    fiveHour: { usedPercent: 44, resetsAt: inMinutes(75) },
    weekly: { usedPercent: 51, resetsAt: '2026-11-02T02:00:00.000Z' },
    at: nowIso(6),
    source: 'provider-quota',
  },
  usedBy: ['glm-team'],
  signIn: { available: false, reason: 'already signed in' },
  checkNow: { available: true },
  signOut: { available: false, sentence: 'Sign out of this login?', runtimesAffected: 0, signsOutTerminal: false },
});
const STORY_LOGINS = {
  format: 1,
  machine: 'workshop-host',
  logins: [
    // Thursday Oct 29 15:12 UTC: the week refills on Sunday, Saturday and Monday.
    signedIn('personal', 'claude-code', 'Claude (personal)', ['claude-personal', 'claude-side'], 12, 41, 38, '2026-11-01T09:00:00.000Z'),
    signedIn('codex-work', 'codex', 'Codex (work)', ['codex-work'], 21, 20, 17, '2026-10-31T20:00:00.000Z', 'Plus'),
    glm(),
  ],
};

// ─── Insights: two weeks of made-up sessions, five models on offer today, every figure invented ─────────────────────
const MODEL: Readonly<Record<string, { readonly login: string; readonly price: number; readonly size: number }>> = {
  'claude-opus-5-6': { login: 'personal', price: 6.4, size: 0.6 },
  'claude-sonnet-5-5': { login: 'personal', price: 1.9, size: 1.0 },
  'claude-haiku-5-5': { login: 'personal', price: 0.5, size: 2.2 },
  'gpt-6.2-sol': { login: 'codex-work', price: 3.1, size: 1.2 },
  'glm-5.4': { login: 'glm-team', price: 0.9, size: 1.6 },
};
const MODELS = Object.keys(MODEL);
const TITLES: Readonly<Record<string, readonly string[]>> = {
  '/work/login': [
    'Fix the login form',
    'Add a reset-password email',
    'Rate-limit the sign-in route',
    'Keep me signed in on a reload',
    'Test the sign-up flow on a phone',
    'Move the session cookie to HttpOnly',
    'Show one error for a wrong password',
  ],
  '/work/website': [
    'Rewrite the install page',
    'Check the links in the guide',
    'Draft the release notes',
    'Add screenshots to the setup page',
    'Fix the spelling in the FAQ',
    'Check the menu on a small screen',
    'Write the changelog for November',
  ],
};
/** The ISO week a UTC day falls in, spelled the way the daemon names a week bucket ("2026-W44"). */
const isoWeek = (day: string): string => {
  const date = new Date(`${day}T00:00:00Z`);
  const weekday = (date.getUTCDay() + 6) % 7;
  const thursday = new Date(date);
  thursday.setUTCDate(date.getUTCDate() + 3 - weekday);
  const week = Math.floor((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 604_800_000) + 1;
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
};
const session = (index: number): Record<string, unknown> => {
  const model = MODELS[index % MODELS.length] as string;
  const { login, price, size } = MODEL[model] as (typeof MODEL)[string];
  const side = index % 2 === 0 ? '/work/login' : '/work/website';
  const titles = TITLES[side] as readonly string[];
  // 28 sessions over 14 days, 16 to 29 October: two a day, one of each project.
  const day = `2026-10-${String(16 + Math.floor(index / 2)).padStart(2, '0')}`;
  // A cheap model reads more, a dear one reads less: every model has its own size of session.
  const tokens = Math.round((700_000 + (index % 7) * 210_000) * size);
  const input = Math.round(tokens * 0.82);
  const output = Math.round(tokens * 0.11);
  // No pattern from day to day: an even spread over six tenths to one and a half of the model's typical session.
  const cost = Math.round(price * (0.6 + ((index * 5) % 9) / 8) * 1_000_000);
  return {
    id: `s-${String(index)}`,
    agent: login,
    model,
    contextWindow: 200_000,
    harness: model.startsWith('gpt') ? 'codex' : 'claude-code',
    mode: 'interactive',
    status: 'completed',
    label: titles[Math.floor(index / 2) % titles.length],
    cwd: side,
    parent: null,
    tree: null,
    purpose: 'implementation',
    day,
    week: isoWeek(day),
    createdAt: `${day}T${index % 4 < 2 ? '09' : '12'}:20:00.000Z`,
    pricingModel: model,
    equivalentApiCostUsdMicros: cost,
    equivalentApiCostUsdCurrentUsdMicros: cost,
    tokens,
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: Math.round(tokens * 0.45),
    cacheWriteInputTokens: Math.round(tokens * 0.03),
    cacheWrite5mInputTokens: Math.round(tokens * 0.02),
    cacheWrite1hInputTokens: Math.round(tokens * 0.01),
    reasoningTokens: null,
    turns: 18 + (index % 6) * 7,
    durationMs: (35 + (index % 5) * 20) * 60_000,
    activeDurationMs: (9 + (index % 4) * 4) * 60_000,
    machine: 'ws',
    timeToFirstOutputMs: 2_100 + (index % 3) * 800,
    contextEndPercent: 38 + (index % 7) * 8,
    stalled: false,
    failed: false,
    completed: true,
  };
};
const SESSIONS = Array.from({ length: 28 }, (_, index) => session(index));
const INSIGHT_INDEX = {
  schemaVersion: 6,
  sessions: 63,
  tokenSessions: 59,
  transcriptSources: 71,
  indexedTranscriptSources: 69,
  pendingTranscriptSources: 0,
  sourceErrors: 0,
  refreshing: false,
  lastTokenRefreshAt: nowIso(21),
};
/** One raw insights answer, narrowed by the `{day="..."}` matcher the page sends (a month glob or one day). */
const DAY_MATCHER = /\{day="([^"]*)"\}/u;
const insightsAnswer = (request: TransportRequest): unknown => {
  const glob = DAY_MATCHER.exec(request.query?.q ?? '')?.[1] ?? null;
  const rows =
    glob === null
      ? SESSIONS
      : SESSIONS.filter(row => {
          const day = String(row.day);
          return glob.endsWith('*') ? day.startsWith(glob.slice(0, -1)) : day === glob;
        });
  return {
    kind: 'raw',
    query: request.query?.q ?? '{}',
    parsed: {
      groupBy: [],
      matchers: glob === null ? [] : [{ label: 'day', op: '=', value: glob, wildcard: glob.endsWith('*') }],
    },
    scope: { allSessions: true, indexed: SESSIONS.length, matched: rows.length },
    index: INSIGHT_INDEX,
    limit: 500,
    truncated: false,
    results: rows,
  };
};

// ─── what ran, what failed: tests, builds, type checks and git over the period ──────────────────────────────────────
const group = (
  name: string,
  runs: number,
  failed: number,
  totalMinutes: number,
  slowestSeconds: number,
  outputTokens: number,
  usdFirst: number,
  usdCarried: number,
) => ({
  group: name,
  runs,
  failed,
  totalMs: Math.round(totalMinutes * 60_000),
  slowestMs: Math.round(slowestSeconds * 1000),
  endUnknown: 0,
  outputTokens: { tokens: outputTokens, estimated: true },
  usdFirst,
  usdCarried,
  unpricedRequests: 0,
});
const COMMANDS = {
  rows: [
    group('test', 41, 3, 72, 270, 214_000, 900_000, 2_300_000),
    group('build', 12, 0, 9, 80, 96_000, 500_000, 1_100_000),
    group('typecheck', 14, 1, 6, 64, 41_000, 200_000, 410_000),
    group('git', 88, 0, 3, 9, 31_400, 300_000, 900_000),
  ],
  inputUsdMicros: 41_800_000,
  otherInputUsdMicros: 2_100_000,
  partial: null,
};

// ─── the ferrets running now and what they cost so far ─────────────────────────────────────────────────────────────
const figure = (usdMicros: number, calls: number) => ({ usdMicros, calls, unpricedCalls: 0 });
const windows = (usdMicros: number, calls: number) => ({
  '1h': figure(Math.round(usdMicros * 0.4), Math.round(calls * 0.4)),
  '24h': figure(usdMicros, calls),
  '7d': figure(Math.round(usdMicros * 2.6), Math.round(calls * 2.6)),
});
const costSession = (id: string, state: 'working' | 'idle', usdMicros: number, calls: number) => {
  const total = { usdMicros, calls, unpricedCalls: 0 };
  return {
    id,
    name: id,
    lead: id,
    login: id === 'mika' ? 'codex-work' : 'personal',
    state,
    status: 'read',
    windows: windows(usdMicros, calls),
    total,
  };
};
const LIVE_COST = {
  v: 1,
  computedAt: nowIso(0),
  estimate: true,
  note:
    'An API-equivalent estimate: each call’s tokens at list prices, not a bill. A call with no price is counted apart and its cost is left out.',
  windows: windows(3_100_000, 140),
  sessions: [
    // Only the story's own six, so the line is true of the list at every row count: Rex and Pip work, the others wait.
    costSession('rex', 'working', 840_000, 31),
    costSession('pip', 'working', 210_000, 44),
    costSession('kai', 'idle', 1_260_000, 18),
    costSession('nova', 'idle', 240_000, 9),
    costSession('juno', 'idle', 310_000, 11),
    costSession('sage', 'idle', 120_000, 6),
  ],
  leads: [],
  logins: [],
  models: [],
  coverage: { sessions: 6, read: 6, partial: 0, pending: 0, unreadable: 0, omitted: 0, notAsked: 0 },
};

// ─── Time: one ferret's afternoon (Kai, 14:05 to 15:10 on the story's day): a flaky test, a wait for the person, two CI watches
// Every minute is one span; the totals are their exact sum.
const T_START = Date.UTC(2026, 9, 29, 14, 5, 0);
const minMs = (minutes: number): number => Math.round(minutes * 60_000);
interface Part {
  readonly kind: string;
  readonly waiting: boolean;
  readonly turn?: number;
  readonly tool?: string;
  readonly target?: string;
  readonly command?: string;
  readonly failed?: true;
  readonly minutes: number;
  readonly offset?: number;
}
const M = (turn: number, minutes: number): Part => ({ kind: 'model', waiting: false, turn, minutes });
const C = (turn: number, tool: string, target: string, minutes: number, offset?: number): Part => ({
  kind: 'command',
  waiting: false,
  tool,
  target,
  turn,
  minutes,
  ...(offset === undefined ? {} : { offset }),
});
const B = (turn: number, target: string, command: string, minutes: number, offset?: number, failed = false): Part => ({
  kind: 'build',
  waiting: false,
  tool: 'Bash',
  target,
  command,
  turn,
  minutes,
  ...(offset === undefined ? {} : { offset }),
  ...(failed ? { failed: true as const } : {}),
});
const CI = (turn: number, minutes: number): Part => ({
  kind: 'ci',
  waiting: true,
  tool: 'Bash',
  target: 'gh',
  command: 'ci',
  turn,
  minutes,
});
const YOU: Part = { kind: 'you', waiting: true, minutes: 12 };
const PARTS: readonly Part[] = [
  M(1, 3.2),
  C(1, 'Read', 'form.ts', 0.4, 4_000),
  C(1, 'Grep', 'rg', 0.3),
  M(1, 2.6),
  C(2, 'Read', 'quota.ts', 0.5, 11_000),
  C(2, 'Edit', 'quota.ts', 0.3, 14_000),
  B(2, 'bun', 'test', 3.4, 18_000),
  M(3, 2.1),
  C(3, 'Edit', 'quota.ts', 0.4, 26_000),
  B(3, 'bun', 'test', 3.1, 29_000, true),
  M(4, 4.5),
  YOU,
  M(5, 1.3),
  C(5, 'Edit', 'quota.ts', 0.5, 61_000),
  B(5, 'bun', 'test', 2.8, 64_000),
  B(5, 'tsc', 'typecheck', 1.4),
  M(6, 2.2),
  C(6, 'Bash', 'git', 0.3, 80_000),
  CI(6, 9),
  M(7, 1.6),
  C(7, 'Read', 'review.md', 0.4, 120_000),
  C(7, 'Edit', 'quota.ts', 0.5, 124_000),
  B(7, 'bun', 'test', 2.6, 127_000),
  C(7, 'Bash', 'git', 0.4, 131_000),
  CI(7, 8),
  M(8, 0.9),
];
let cursor = 0;
const main = PARTS.map(({ minutes, ...part }) => {
  const span = { ...part, from: cursor, to: cursor + minMs(minutes) };
  cursor = span.to;
  return span;
});
const wallMs = cursor;
const sumBy = <T extends { readonly ms: number }>(rows: readonly T[]): number => rows.reduce((sum, row) => sum + row.ms, 0);
const byKey = new Map<string, Record<string, unknown> & { ms: number; count: number }>();
for (const span of main) {
  const key = [span.kind, String(span.waiting), span.command ?? '', span.tool ?? '', span.target ?? ''].join('|');
  const cell = byKey.get(key) ?? {
    kind: span.kind,
    waiting: span.waiting,
    ms: 0,
    count: 0,
    ...(span.command === undefined ? {} : { command: span.command }),
    ...(span.tool === undefined ? {} : { tool: span.tool }),
    ...(span.target === undefined ? {} : { target: span.target }),
  };
  cell.ms += span.to - span.from;
  cell.count += 1;
  byKey.set(key, cell);
}
const totalsOf = new Map<string, { kind: string; waiting: boolean; ms: number }>();
for (const span of main) {
  const key = `${span.kind}:${String(span.waiting)}`;
  const row = totalsOf.get(key) ?? { kind: span.kind, waiting: span.waiting, ms: 0 };
  row.ms += span.to - span.from;
  totalsOf.set(key, row);
}
/** A model minute costs 13 cents at API rates; the four parts add up to each turn's cost. */
const PER_MINUTE_MICROS = 130_000;
const turnsOf = [...new Set(main.filter(span => span.turn !== undefined).map(span => span.turn as number))]
  .sort((a, b) => a - b)
  .map(turn => {
    const own = main.filter(span => span.turn === turn);
    const modelMinutes = own.filter(span => span.kind === 'model').reduce((sum, span) => sum + span.to - span.from, 0) / 60_000;
    const usd = Math.round(modelMinutes * PER_MINUTE_MICROS);
    const cached = Math.round(usd * 0.55);
    const rebuilt = Math.round(usd * 0.05);
    const fresh = Math.round(usd * 0.2);
    const output = usd - cached - rebuilt - fresh;
    return {
      n: turn,
      from: Math.min(...own.map(span => span.from)),
      to: Math.max(...own.map(span => span.to)),
      calls: own.length,
      model: 'claude-opus-5-6',
      usdMicros: usd,
      parts: { cached, rebuilt, fresh, output },
    };
  });
const add = (parts: readonly { readonly cached: number; readonly rebuilt: number; readonly fresh: number; readonly output: number }[]) => ({
  cached: sumBy(parts.map(part => ({ ms: part.cached }))),
  rebuilt: sumBy(parts.map(part => ({ ms: part.rebuilt }))),
  fresh: sumBy(parts.map(part => ({ ms: part.fresh }))),
  output: sumBy(parts.map(part => ({ ms: part.output }))),
});
const timeAnalysis = (): Record<string, unknown> => ({
  v: 1,
  ferret: 'kai',
  computedAt: new Date(T_START + wallMs + 60_000).toISOString(),
  status: 'read',
  cut: [],
  startedAt: new Date(T_START).toISOString(),
  wallMs,
  live: false,
  helpers: 0,
  window: { from: 0, to: wallMs },
  totals: [...totalsOf.values()]
    .sort((a, b) => b.ms - a.ms)
    .map(({ kind, waiting, ms }) => ({ kind, waiting, ms })),
  breakdown: [...byKey.values()]
    .sort((a, b) => b.ms - a.ms)
    .map(({ kind, waiting, command, tool, target, ms, count }) => ({
      kind,
      waiting,
      ...(command === undefined ? {} : { command }),
      ...(tool === undefined ? {} : { tool }),
      ...(target === undefined ? {} : { target }),
      ms,
      count,
    })),
  main,
  beside: [],
  besideTotal: 0,
  // The same spans say what waited longest, as the daemon's own answer does.
  longestWaits: main
    .filter(span => span.waiting)
    .sort((a, b) => b.to - b.from - (a.to - a.from))
    .slice(0, 10),
  turns: turnsOf,
  turnsTotal: turnsOf.length,
  cost: { usdMicros: sumBy(turnsOf.map(turn => ({ ms: turn.usdMicros }))), parts: add(turnsOf.map(turn => turn.parts)), unpricedCalls: 0 },
});

// ─── the fake machine ────────────────────────────────────────────────────────────────────────────────────────────────
const unanswered: string[] = [];
(window as unknown as { __fakeRequests: string[] }).__fakeRequests = unanswered;

const mineRe = new RegExp(`^/v1/ferrets/(${[...byId.keys()].join('|')})$`, 'u');
const timeRe = /^\/v1\/ferrets\/([^/]+)\/time$/u;
const story: Readonly<Record<string, unknown | ((request: TransportRequest) => unknown)>> = {
  '/v1/agenda/asks': (request: TransportRequest) => ({
    v: 1,
    entity: 'ask',
    rows: request.query?.cursor === undefined ? ASKS : [],
    next: null,
    version: 1,
    indexedAt: nowIso(1),
  }),
  '/v1/usage/insights': insightsAnswer,
  '/v1/usage/insights/commands': (request: TransportRequest) => ({
    v: 1,
    from: request.query?.from ?? '',
    to: request.query?.to ?? '',
    cost: COMMANDS,
    sessions: { counted: 28, notCounted: 0 },
  }),
  '/v1/usage/cost': LIVE_COST,
  '/v1/logins': STORY_LOGINS,
};
const transport = new FakeTransport((request: TransportRequest): TransportAnswer | Promise<TransportAnswer> => {
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
  if (request.method === 'GET' && request.path === '/v1/ferrets') return json(FERRETS);
  const mine = request.method === 'GET' ? mineRe.exec(request.path) : null;
  if (mine !== null) return json(summaryOf(mine[1] ?? FERRETS[0].id));
  const own = request.method === 'GET' ? story[request.path] : undefined;
  if (own !== undefined) return json(typeof own === 'function' ? own(request) : own);
  const time = request.method === 'GET' ? timeRe.exec(request.path) : null;
  if (time !== null && time[1] === 'kai') return json(timeAnalysis());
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
conversationSync(runtime, KAI_ROWS);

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
