/** SCRATCH: invented ferrets, chats, asks and sends for the landing-page pictures. Nothing here is real. */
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

/** A permission prompt, as the pane drew it. */
export const PERMISSION = {
  id: '3f9a1c2d7b8e4a60',
  harness: 'claude',
  tool: 'Bash',
  action: 'run',
  what: 'bun test packages/orders/rate-limit.test.ts',
  detail: 'Run the new rate-limit tests',
  question: 'Do you want to proceed?',
  options: [
    { number: 1, label: 'Yes', kind: 'allow' },
    { number: 2, label: 'Yes, and don’t ask again for bun test commands in harbor-api', kind: 'allow-always' },
    { number: 3, label: 'No, and tell Claude what to do differently', kind: 'deny' },
  ],
  selected: 1,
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

export const ROWS_BY_FERRET: Record<string, readonly object[]> = {
  mika: [
    row(
      'user',
      'Add a rate limit to POST /orders: 60 requests a minute per API key. Return 429 with a Retry-After header.',
      22,
    ),
    row(
      'assistant-text',
      'On it. I will look at how the orders router is wired, then add a small token-bucket limiter as middleware.',
      21,
    ),
    ...call(
      'c1',
      'Bash',
      { command: 'rg -n "router.post" packages/orders/src' },
      'packages/orders/src/routes.ts:18:  router.post("/orders", createOrder);',
      20,
    ),
    ...call(
      'c2',
      'Edit',
      { file_path: 'packages/orders/src/rate-limit.ts' },
      'Created packages/orders/src/rate-limit.ts (41 lines)',
      12,
    ),
    row(
      'assistant-text',
      'The limiter is in and mounted on POST /orders. It keeps one bucket per API key and answers 429 with Retry-After when a bucket is empty. I wrote tests for the limit, the refill and two keys not sharing a bucket.\n\n```ts\nexport const limit = (key: string) => {\n  const bucket = buckets.get(key) ?? fresh(60);\n  return bucket.take() ? "ok" : "retry-after";\n};\n```\n\nI will run them now.',
      3,
    ),
  ],
  theo: [
    row(
      'user',
      'Can you review the webhook retry change on the branch? I mostly care about backoff and not hammering customers.',
      50,
    ),
    row('assistant-text', 'Reading the diff now.', 49),
    ...call(
      'c3',
      'Bash',
      { command: 'git diff main -- packages/webhooks/src/retry.ts' },
      '+  const delay = Math.min(base * 2 ** attempt, cap);',
      47,
    ),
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
      'sent to mika',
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
  ],
  juno: [
    row('user', 'Move the session store from memory to Redis. Keep the old store behind a flag until we trust it.', 60),
    row(
      'assistant-text',
      'Plan: add a store interface, a Redis implementation, then flip the default behind SESSION_STORE=redis.',
      55,
    ),
  ],
};

const send = (id: string, minutes: number, message: string, fate: string, path: string) => ({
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
/** Three messages the owner typed while mika works: read, being typed in, and still waiting its turn. */
export const SENDS_BY_FERRET: Record<string, readonly object[]> = {
  mika: [
    send('s1', 5, 'Use a token bucket, not a fixed window.', 'delivered', 'native-inline'),
    send('s2', 2, 'Also add a note about the new limit to the API docs.', 'queued', 'direct'),
    send('s4', 1.5, 'Run the full suite once the limiter tests pass.', 'queued', 'direct'),
    send('s3', 1, 'And keep the limit configurable per key.', 'accepted', 'direct'),
  ],
};
export const QUEUE_BY_FERRET: Record<string, readonly object[]> = {
  mika: [
    queued('s1', 5, 'Use a token bucket, not a fixed window.', 'read'),
    queued('s2', 2, 'Also add a note about the new limit to the API docs.', 'queued'),
    queued('s4', 1.5, 'Run the full suite once the limiter tests pass.', 'queued'),
    queued('s3', 1, 'And keep the limit configurable per key.', 'typing'),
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
export const FIND_ITEMS = [
  fi(
    1,
    'skill',
    'pr-babysitter',
    'Keep a pull request green until it merges: fix CI, answer review threads.',
    '1.4.0',
    mine,
    { installed: true },
  ),
  fi(2, 'skill', 'release-notes', 'Draft release notes from merged pull requests, short and plain.', '0.9.2', mine, {
    installed: true,
    update: true,
  }),
  fi(3, 'mcp', 'postgres-readonly', 'Let a ferret read a Postgres database. Writes are refused.', '2.1.0', pub),
  fi(4, 'mcp', 'issue-tracker', 'Search and comment on issues from the tracker your team uses.', '1.0.3', pub, {
    screens: true,
  }),
  fi(5, 'tool', 'ripgrep', 'Fast code search, installed per project.', '14.1', mine, { installed: true }),
  fi(6, 'skill', 'db-migrations', 'Write and check a safe database migration before it ships.', '1.1.0', mine),
  fi(
    7,
    'plugin',
    'incident-timeline',
    'A page that builds an incident timeline from ferret transcripts.',
    '0.3.0',
    mine,
  ),
  fi(8, 'mcp', 'browser-tools', 'Take screenshots and read page text with a headless browser.', '3.0.1', pub),
];
