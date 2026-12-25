/**
 * SCRATCH (throwaway, never for the product): invented ferrets, chats, asks, sends, registry rows and usage rows for the
 * landing-page pictures. Every name, folder, number and word here is made up; nothing comes from a real machine.
 */
const NOW = Math.floor(Date.now() / 60_000) * 60_000;
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const ferret = (id: string, title: string, state: string, minutes: number, folder: string, extra = {}) => ({
  id,
  name: id,
  role: 'lead',
  mode: 'interactive',
  harness: 'claude-code',
  runner: 'tmux',
  runtime: 'claude-personal',
  folder,
  state,
  createdAt: ago(minutes + 300),
  stateAt: ago(minutes),
  title,
  model: 'claude-opus-5-5',
  effort: 'high',
  ...extra,
});

export const FERRETS = [
  ferret('mika', 'Add rate limiting to the orders endpoint', 'working', 1, '/work/harbor-api'),
  ferret('juno', 'Move the session store to Redis', 'working', 4, '/work/harbor-api'),
  ferret('theo', 'Review: webhook retry backoff', 'idle', 6, '/work/harbor-api'),
  ferret('nova', 'Fix the flaky invoice export test', 'working', 2, '/work/harbor-web'),
  ferret('kai', 'Draft the 0.9 release notes', 'idle', 38, '/work/harbor-docs'),
  ferret('piper', 'Archive the old audit logs', 'stopped', 1_900, '/work/harbor-api', { mode: 'auto' }),
];

export const summaryOf = (id: string) => ({
  ...(FERRETS.find(entry => entry.id === id) ?? FERRETS[0]),
  quota: { fiveHourPercent: 12, weeklyPercent: 38, provider: 'claude' },
});

/** One open ask on the owner: theo is waiting for a decision. */
export const ASKS = [
  {
    id: 'A1',
    ref: '^A1',
    type: 'choice',
    state: 'open',
    title: 'Retry webhooks 3 times or 5 times before giving up?',
    urgency: 1,
    waiting: 'owner',
    about: { kind: 'ferret', ref: 'theo' },
    from: 'theo',
    raisedBy: 'agent',
    at: ago(6),
  },
];

/** One ask as its own page shows it (the chat's agenda line and the ask sheet read this). */
export const ASK_FULL = {
  ...ASKS[0],
  why: 'Three attempts keep customers quiet when an endpoint is down for good. Five give a flaky endpoint more chances to catch up.',
  recommendation: 'Three attempts, and log every give-up so the quiet ones can still be seen.',
  options: [
    { label: '3 attempts', description: 'Fewer retries sent to a customer' },
    { label: '5 attempts', description: 'Gentler on an endpoint that is briefly down' },
  ],
  version: 1,
};

const peerBanner = (kind: string, name: string, session: string, body: string): string =>
  `[${kind} from ferret ${name} (session ${session}) — not from the owner] To reply: fy send ${name} "<reply>"\n${body}`;

let seq = 0;
const row = (kind: string, text: string, minutes: number, extra: Record<string, unknown> = {}) => {
  seq += 1;
  return { id: `r${seq}`, version: { epoch: 1, seq }, kind, text, at: ago(minutes), ...extra };
};
const call = (id: string, name: string, input: unknown, result: string, minutes: number) => [
  row('tool-call', JSON.stringify(input), minutes, { tool: { name, id } }),
  row('tool-result', result, minutes, { tool: { name, id } }),
];

const MIKA_WORKING = [
  row('user', 'Add a rate limit to POST /orders: 60 requests a minute per API key. Return 429 with a Retry-After header.', 22),
  row(
    'assistant-text',
    'On it. I will look at how the orders router is wired, then add a small token-bucket limiter as middleware.',
    21,
  ),
  ...call('c1', 'Bash', { command: 'rg -n "router.post" packages/orders/src' }, 'packages/orders/src/routes.ts:18:  router.post("/orders", createOrder);', 20),
  ...call('c2', 'Edit', { file_path: 'packages/orders/src/rate-limit.ts' }, 'Created packages/orders/src/rate-limit.ts (41 lines)', 12),
  row(
    'assistant-text',
    'The limiter is in and mounted on POST /orders. It keeps one bucket per API key and answers 429 with Retry-After when a bucket is empty. I wrote tests for the limit, the refill and two keys not sharing a bucket. I will run them now.',
    3,
  ),
];

/** The same job, finished: what mika's chat shows after it reported the task done. */
const MIKA_DONE = [
  row('user', 'Add a rate limit to POST /orders: 60 requests a minute per API key. Return 429 with a Retry-After header.', 34),
  row(
    'assistant-text',
    'On it. I will look at how the orders router is wired, then add a small token-bucket limiter as middleware.',
    33,
  ),
  ...call('c1', 'Bash', { command: 'rg -n "router.post" packages/orders/src' }, 'packages/orders/src/routes.ts:18:  router.post("/orders", createOrder);', 32),
  ...call('c2', 'Edit', { file_path: 'packages/orders/src/rate-limit.ts' }, 'Created packages/orders/src/rate-limit.ts (41 lines)', 24),
  ...call('c3', 'Bash', { command: 'bun test packages/orders' }, '14 new tests passed, 212 in the full suite, 0 failed (6.8 s)', 12),
  row(
    'assistant-text',
    'Rate limiting added, tests pass. POST /orders now takes 60 requests a minute per API key and answers 429 with a Retry-After header. The limit is set in one place, so you can change the number without touching the handler.',
    9,
  ),
];

const buildRows = (): readonly object[] => MIKA_WORKING;

export type RowsByFerret = Record<string, readonly object[]>;

/** Every ferret's chat. `done` swaps mika's chat for the finished job. */
export const rowsByFerret = (done: boolean): RowsByFerret => ({
  mika: done ? MIKA_DONE : buildRows(),
  theo: [
    row('user', 'Can you review the webhook retry change on the branch? I mostly care about backoff and not hammering customers.', 50),
    row('assistant-text', 'Reading the diff now.', 49),
    ...call('c3', 'Bash', { command: 'git diff main -- packages/webhooks/src/retry.ts' }, '+  const delay = Math.min(base * 2 ** attempt, cap);', 47),
    row(
      'assistant-text',
      'The backoff itself is sound: exponential, capped at 15 minutes, with jitter. One decision is yours: how many attempts before we give up. Three keeps customers quiet; five is gentler on a flaky endpoint. I put the question on your agenda.',
      6,
    ),
  ],
  kai: [
    row('user', 'Draft the 0.9 release notes from the merged pull requests. Keep it short and plain.', 70),
    row(
      'assistant-text',
      'Draft is in docs/releases/0.9.md. One thing I cannot confirm from the pull requests alone: whether the new rate limit ships in 0.9. I will ask the ferret that built it.',
      46,
    ),
    ...call(
      'c9',
      'Bash',
      { command: 'fy send mika "Is the POST /orders rate limit shipping in 0.9? I want it in the upgrade note."' },
      'delivered to mika',
      45,
    ),
    row(
      'user',
      peerBanner(
        'reply',
        'mika',
        'mxmika01-7c2e9a40',
        'Yes. It is merged and on by default: 60 requests a minute per API key, and a 429 with a Retry-After header when a key goes over. Clients that retry on 429 need no change.',
      ),
      9,
    ),
    row(
      'assistant-text',
      'Thanks, Mika. I added an upgrade note: the limit is on by default, what a 429 looks like, and that retrying clients need no change. The release notes are ready for you to read.',
      7,
    ),
  ],
  nova: [
    row('user', 'The invoice export test fails about one run in five. Find out why.', 30),
    row('assistant-text', 'Running it in a loop to catch the failure.', 28),
    ...call('c5', 'Bash', { command: 'bun test invoice-export --rerun-each 20' }, 'failed on run 7 of 20: expected 3 rows, got 2', 19),
    row('assistant-text', 'Caught it. The test reads the export folder while the previous run is still writing into it. I will give each run its own folder.', 5),
  ],
  juno: [
    row('user', 'Move the session store from memory to Redis. Keep the old store behind a flag until we trust it.', 60),
    row('assistant-text', 'Plan: add a store interface, a Redis implementation, then flip the default behind SESSION_STORE=redis.', 55),
    ...call('c7', 'Edit', { file_path: 'packages/sessions/src/store/redis.ts' }, 'Created packages/sessions/src/store/redis.ts (88 lines)', 21),
    row('assistant-text', 'The Redis store is written. Next I am running the session suite against it with the flag on.', 4),
  ],
});

const send = (id: string, minutes: number, message: string, fate: string, path: string) => ({
  v: 1,
  sendId: id,
  acceptedAt: ago(minutes),
  acceptedTurn: 1,
  message,
  attachmentIds: [],
  fate,
  path,
  senderKind: 'human',
  ...(fate === 'delivered' ? { fateAt: ago(minutes - 0.5) } : {}),
});
const queued = (id: string, minutes: number, text: string, state: string) => ({
  v: 1,
  id,
  sender: 'human',
  text,
  attachmentIds: [],
  lane: 'owner',
  enqueuedAt: ago(minutes),
  state,
  stateAt: ago(minutes - 0.3),
  revision: 1,
});

/** Three messages the owner typed while mika works: one delivered, two waiting for their turn. */
export const SENDS_BY_FERRET: RowsByFerret = {
  mika: [
    send('s1', 5, 'Use a token bucket, not a fixed window.', 'delivered', 'native-inline'),
    send('s2', 2, 'Also add a note about the new limit to the API docs.', 'queued', 'direct'),
    send('s3', 1.5, 'Run the full suite once the limiter tests pass.', 'queued', 'direct'),
  ],
};
export const QUEUE_BY_FERRET: RowsByFerret = {
  mika: [
    queued('s1', 5, 'Use a token bucket, not a fixed window.', 'read'),
    queued('s2', 2, 'Also add a note about the new limit to the API docs.', 'queued'),
    queued('s3', 1.5, 'Run the full suite once the limiter tests pass.', 'queued'),
  ],
};

const fid = (n: number): string => `fit_${String(n).padStart(22, 'A')}`;
const mine = { id: 'mine', name: 'Harbor team', type: 'yours' } as const;
const pub = { id: 'mcp', name: 'MCP Registry', type: 'public' } as const;
const fi = (
  n: number,
  kind: string,
  name: string,
  summary: string,
  version: string,
  list: typeof mine | typeof pub,
  extra: Record<string, unknown> = {},
) => ({
  id: fid(n),
  kind,
  name,
  summary,
  version,
  list,
  signed: list.type !== 'public',
  installed: false,
  update: false,
  screens: false,
  ...extra,
});
/** The Harbor team list: five rows, every one from the team's own registry. Two are downloaded, one has an update. */
export const FIND_ITEMS = [
  fi(1, 'skill', 'pr-babysitter', 'Keep a pull request green until it merges: fix CI, answer review threads.', '1.4.0', mine, {
    installed: true,
  }),
  fi(2, 'skill', 'release-notes', 'Draft release notes from merged pull requests, short and plain.', '0.9.2', mine, {
    installed: true,
    update: true,
  }),
  fi(3, 'tool', 'ripgrep', 'Fast code search, installed per project.', '14.1', mine, { installed: true }),
  fi(4, 'skill', 'db-migrations', 'Write and check a safe database migration before it ships.', '1.1.0', mine),
  fi(5, 'plugin', 'incident-timeline', 'A page that builds an incident timeline from ferret transcripts.', '0.3.0', mine),
];
/** A second, public list: it is named by the chips, and shows only when a person picks it. */
export const FIND_ITEMS_PUBLIC = [
  fi(6, 'mcp', 'postgres-readonly', 'Let a ferret read a Postgres database. Writes are refused.', '2.1.0', pub),
  fi(7, 'mcp', 'issue-tracker', 'Search and comment on issues from the tracker your team uses.', '1.0.3', pub, {
    screens: true,
  }),
];
export const FIND_LISTS = [
  { id: 'mine', name: 'Harbor team', type: 'yours', state: 'ready' },
  { id: 'mcp', name: 'MCP Registry', type: 'public', state: 'ready' },
];

// ─── insights: the sessions the usage pages read, as raw rows, against the real clock ────────────────────────────
const REAL_NOW = Date.now();
const utcDay = (daysAgo: number): string => new Date(REAL_NOW - daysAgo * 86_400_000).toISOString().slice(0, 10);
/** The ISO week a UTC day falls in, spelled the way the daemon names a week bucket ("2026-W46"). */
const isoWeek = (day: string): string => {
  const date = new Date(`${day}T00:00:00Z`);
  const weekday = (date.getUTCDay() + 6) % 7;
  const thursday = new Date(date);
  thursday.setUTCDate(date.getUTCDate() + 3 - weekday);
  const week = Math.floor((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 604_800_000) + 1;
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
};
const FOLDERS: Readonly<Record<string, string>> = {
  mika: '/work/harbor-api',
  juno: '/work/harbor-api',
  theo: '/work/harbor-api',
  nova: '/work/harbor-web',
  kai: '/work/harbor-docs',
  piper: '/work/harbor-api',
};
const PURPOSES: Readonly<Record<string, string>> = {
  mika: 'implementation',
  juno: 'implementation',
  theo: 'review',
  nova: 'implementation',
  kai: 'comms',
  piper: 'planning',
};
const session = (
  daysAgo: number,
  hoursAgo: number,
  agent: string,
  label: string,
  costMicros: number | null,
  tokens: number,
  turns: number,
  activeMinutes: number,
  over = {},
) => {
  const day = utcDay(daysAgo);
  const model = 'model' in over && typeof over.model === 'string' ? over.model : 'claude-sonnet-5-5';
  return {
    id: `${day}-${agent}-${hoursAgo}`,
    agent,
    model,
    contextWindow: 200_000,
    harness: 'claude-code',
    mode: 'interactive',
    status: 'completed',
    label,
    cwd: FOLDERS[agent] ?? '/work/harbor-api',
    parent: null,
    tree: null,
    purpose: PURPOSES[agent] ?? null,
    day,
    week: isoWeek(day),
    createdAt: new Date(REAL_NOW - daysAgo * 86_400_000 - hoursAgo * 3_600_000).toISOString(),
    pricingModel: model,
    equivalentApiCostUsdMicros: costMicros,
    equivalentApiCostCurrentUsdMicros: costMicros,
    tokens,
    inputTokens: Math.round(tokens * 0.82),
    outputTokens: Math.round(tokens * 0.11),
    cachedInputTokens: Math.round(tokens * 0.45),
    cacheWriteInputTokens: Math.round(tokens * 0.03),
    cacheWrite5mInputTokens: Math.round(tokens * 0.02),
    cacheWrite1hInputTokens: Math.round(tokens * 0.01),
    reasoningTokens: null,
    turns,
    durationMs: activeMinutes * 96_000,
    activeDurationMs: activeMinutes * 60_000,
    machine: 'ws',
    timeToFirstOutputMs: 1_400,
    contextEndPercent: 42,
    stalled: false,
    failed: false,
    completed: true,
    ...over,
  };
};
export const INSIGHT_ROWS = [
  session(0, 9, 'mika', 'Add rate limiting to the orders endpoint', 412_000, 214_000, 18, 96),
  session(0, 4, 'kai', 'Draft the 0.9 release notes', 205_000, 121_000, 9, 40),
  session(1, 8, 'nova', 'Fix the flaky invoice export test', 38_000, 22_500, 14, 25, { model: 'claude-haiku-5-5' }),
  session(1, 6, 'mika', 'Add rate limiting to the orders endpoint', 566_000, 268_000, 22, 130),
  session(1, 2, 'piper', 'Archive the old audit logs', 2_940_000, 1_240_000, 61, 480, {
    model: 'claude-opus-5-5',
    mode: 'auto',
    reasoningTokens: 214_000,
    contextEndPercent: 78,
  }),
  session(2, 9, 'mika', 'Add rate limiting to the orders endpoint', 173_000, 98_000, 11, 55),
  session(2, 5, 'kai', 'Bump the release notes template', 21_000, 15_800, 6, 12, { model: 'claude-haiku-5-5' }),
  session(3, 7, 'theo', 'Review: webhook retry backoff', 703_000, 402_000, 34, 210),
  session(3, 3, 'mika', 'Try the webhook retry reproduction', 96_000, 54_000, 7, 30, {
    stalled: true,
    completed: false,
    status: 'stopped',
  }),
  session(4, 8, 'kai', 'Chase the flaky signing test', 331_000, 187_000, 17, 88),
  session(4, 2, 'piper', 'Archive the old audit logs', 1_510_000, 640_000, 33, 300, {
    model: 'claude-opus-5-5',
    mode: 'auto',
    reasoningTokens: 96_000,
  }),
  session(5, 6, 'mika', 'Reproduce the invoice export crash', 96_000, 54_000, 7, 30, {
    failed: true,
    completed: false,
    status: 'stopped',
  }),
  session(5, 3, 'nova', 'Invoice export: add the CSV case', 44_000, 26_500, 9, 18, { model: 'claude-haiku-5-5' }),
  session(6, 9, 'mika', 'Move the orders router behind routes', 1_820_000, 890_000, 41, 260, {
    model: 'claude-opus-5-5',
    reasoningTokens: 118_000,
    contextEndPercent: 71,
  }),
  session(6, 4, 'kai', 'Draft the 0.9 release notes', 254_000, 130_000, 12, 60),
  session(7, 10, 'piper', 'Archive the old audit logs', 3_610_000, 1_310_000, 57, 510, {
    model: 'claude-opus-5-5',
    mode: 'auto',
    reasoningTokens: 260_000,
    contextEndPercent: 88,
  }),
  session(7, 6, 'nova', 'Fix the flaky invoice export test', 12_000, 9_400, 4, 8, { model: 'claude-haiku-5-5' }),
  session(8, 8, 'mika', 'Draft the rate limit question', null, 76_000, 8, 35, {
    costGap: 'unknown_pricing_model',
    purpose: null,
  }),
  session(8, 5, 'kai', 'Tag the 0.8.3 patch release', 189_000, 102_000, 10, 47),
  session(9, 7, 'theo', 'Review: webhook retry backoff', 51_000, 29_000, 11, 21, { model: 'claude-haiku-5-5' }),
  session(9, 4, 'mika', 'Add rate limiting to the orders endpoint', 298_000, 165_000, 15, 74),
  session(10, 6, 'kai', 'Tidy the changelog drawer', 8_500, 6_900, 3, 6, {
    model: 'claude-haiku-5-5',
    purpose: 'other',
  }),
  session(11, 9, 'piper', 'Archive the old audit logs', 1_270_000, 560_000, 29, 240, {
    model: 'claude-opus-5-5',
    mode: 'auto',
    reasoningTokens: 141_000,
  }),
  session(11, 5, 'juno', 'Move the session store to Redis', 344_000, 190_000, 16, 80),
  session(11, 2, 'kai', 'Draft the 0.9 release notes', 262_000, 144_000, 13, 63, {
    cwd: '/work/harbor-docs/releases/notes-0.9',
  }),
];
export const INSIGHT_INDEX = {
  schemaVersion: 6,
  sessions: 63,
  tokenSessions: 59,
  transcriptSources: 71,
  indexedTranscriptSources: 69,
  pendingTranscriptSources: 0,
  sourceErrors: 0,
  refreshing: false,
  lastTokenRefreshAt: new Date(REAL_NOW - 21 * 60_000).toISOString(),
};

// ─── the dev server's log, as the terminal shows it (ANSI colours, as a real server writes them) ──────────────────
const paint = (code: number, text: string): string => `\u001b[${code}m${text}\u001b[0m`;
const dim = (text: string): string => paint(90, text);
const green = (text: string): string => paint(32, text);
const yellow = (text: string): string => paint(33, text);
const cyan = (text: string): string => paint(36, text);

/** One request line of the harbor-api dev server. `clock` is a made-up time of day. */
export const requestLine = (clock: string, method: string, path: string, status: string, note = ''): string => {
  const colour = status === '429' ? yellow : green;
  return `${dim(`[${clock}]`)} ${cyan(method.padEnd(4))} ${path.padEnd(16)} ${colour(status)}${note === '' ? '' : `   ${dim(note)}`}`;
};
/** The whole log for a terminal `cols` columns wide: short lines on a phone, the fuller ones on a desk. */
export const devServerLog = (cols: number): string => {
  const narrow = cols < 70;
  const head = narrow
    ? ['$ bun run dev', green('harbor-api ready on :4000'), '']
    : ['$ bun run dev', `${green('✓ harbor-api ready on :4000')}`, ''];
  const line = (clock: string, method: string, path: string, status: string, note = ''): string =>
    narrow ? requestLine(clock.slice(3), method, path, status) : requestLine(clock, method, path, status, note);
  return [
    ...head,
    line('08:41:02', 'POST', '/orders', '201'),
    line('08:41:02', 'POST', '/orders', '201'),
    line('08:41:03', 'POST', '/orders', '429', 'retry-after: 12'),
    line('08:41:03', 'POST', '/orders', '429', 'retry-after: 12'),
    line('08:41:15', 'POST', '/orders', '201'),
    line('08:41:15', 'GET', '/orders/9f2c', '200'),
    line('08:41:16', 'GET', '/orders/9f2c', '200'),
    line('08:41:31', 'POST', '/orders', '429', 'retry-after: 9'),
    '',
  ].join('\r\n');
};
