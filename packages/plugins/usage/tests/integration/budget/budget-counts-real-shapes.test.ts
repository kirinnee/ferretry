/**
 * A budget must count what a ferret REALLY spent, whatever the harness writes (docs/budgets.md). The daemon as wired (real Usage
 * plugin, real Conversation reader, real background reader of the folds, real budget service and its tick), over conversation
 * files in the shape the harnesses really write, with invented words and invented numbers:
 *
 * - Claude writes ONE LINE PER CONTENT BLOCK of a reply and repeats the request's whole usage on each, under one message id, and
 *   every request writes cache, in both lifetimes (5 minutes and 1 hour), which are priced apart.
 * - Codex states MANY REQUESTS inside one turn, each a new running total.
 *
 * One ferret is running and one is finished on the same login. Past the hard limit the running one IS stopped; past the soft limit
 * the login IS paused; just under, neither. A request with no price is SAID, never counted as nothing.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId, AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { StartDecide, type StartDecideInput } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import usage from '../../../daemon/index.ts';

const stamp = (n: number) => instantFromEpochMs(Date.UTC(2026, 11, 20, 9) + n * 1_000);

const CATALOGS: readonly ModelPriceCatalog[] = [
  {
    id: 'anthropic',
    claude: {
      models: [
        {
          id: 'claude-sonnet-5-5',
          price: {
            provider: 'anthropic',
            input: 3,
            output: 15,
            cacheRead: 0.3,
            cacheWrite5m: 3.75,
            cacheWrite1h: 6,
            source: 'https://prices.example.test/catalog',
            verified: '2026-01-01',
          },
        },
      ],
    },
  },
  {
    id: 'openai',
    codex: {
      models: [
        {
          id: 'gpt-6.2-sol',
          price: {
            provider: 'openai',
            input: 1,
            output: 8,
            cacheRead: 0.1,
            reasoning: 8,
            source: 'https://prices.example.test/catalog',
            verified: '2026-01-01',
          },
        },
      ],
    },
  },
];

/** Dollars one Claude request costs: 100k in, 100k out, 2M cache read, 1M written for 5 minutes, 0.5M written for 1 hour. */
const CLAUDE_REQUEST_USD = 0.3 + 1.5 + 0.6 + 3.75 + 3;

const human = (n: number) => ({
  type: 'user',
  uuid: `user-${n}`,
  sessionId: 'invented-claude',
  timestamp: stamp(n),
  message: { role: 'user', content: 'Invented prompt.' },
});

/** One Claude request: `lines` records (a text block, then tool calls), the same usage repeated on each, one message id. */
const claudeRequest = (n: number, lines = 2, model = 'claude-sonnet-5-5') =>
  Array.from({ length: lines }, (_unused, line) => ({
    type: 'assistant',
    uuid: `block-${n}-${line}`,
    sessionId: 'invented-claude',
    timestamp: stamp(n + line / 10),
    message: {
      id: `request-${n}`,
      model,
      role: 'assistant',
      type: 'message',
      content: [
        line === 0
          ? { type: 'text', text: 'Invented reply.' }
          : { type: 'tool_use', id: `call-${n}-${line}`, name: 'Bash', input: { command: 'true' } },
      ],
      usage: {
        input_tokens: 100_000,
        output_tokens: 100_000,
        cache_read_input_tokens: 2_000_000,
        cache_creation_input_tokens: 1_500_000,
        cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 500_000 },
      },
    },
  }));

const claudeFile = (requests: number, model = 'claude-sonnet-5-5') => [
  human(0),
  ...Array.from({ length: requests }, (_unused, request) => claudeRequest(1 + request * 2, 2, model)).flat(),
];

/** A Codex turn of `requests` requests of 5M uncached input each (so $5 apiece): each is a new running total. */
const codexFile = (requests: number) => {
  const event = (n: number, type: string, payload: object) => ({ timestamp: stamp(n), ordinal: n, type, payload });
  return [
    event(0, 'session_meta', { id: 'invented-rollout', model_provider: 'openai' }),
    event(1, 'turn_context', { model: 'gpt-6.2-sol', effort: 'high' }),
    event(2, 'event_msg', { type: 'task_started', turn_id: 'turn-one' }),
    ...Array.from({ length: requests }, (_unused, request) =>
      event(3 + request, 'event_msg', {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 5_000_000 * (request + 1),
            cached_input_tokens: 0,
            output_tokens: 20 * (request + 1),
            total_tokens: 5_000_020 * (request + 1),
          },
          last_token_usage: {
            input_tokens: 5_000_000,
            cached_input_tokens: 0,
            cache_write_input_tokens: 0,
            output_tokens: 20,
            reasoning_output_tokens: 0,
            total_tokens: 5_000_020,
          },
          model_context_window: 200_000,
        },
        rate_limits: null,
      }),
    ),
    event(3 + requests, 'event_msg', { type: 'task_complete', turn_id: 'turn-one' }),
  ];
};

interface Spec {
  readonly id: string;
  readonly format: 'claude' | 'codex';
  readonly records: readonly object[];
  readonly state: 'working' | 'stopped';
  /** The login it runs on now (default `work`, the budgeted one). */
  readonly login?: string;
  /** The lead whose helper it is: a ferret a LOOP's round started is one (`by: 'loop'`, parent = the lead). */
  readonly helperOf?: string;
  /** A transcript made on demand (a conversation too big for one bite of the reader), in place of `records`. */
  readonly big?: { readonly size: number; readonly read: (offset: number, length: number) => Promise<Uint8Array> };
}

/** A plugin standing where Ferrets stands, so a test can ask `start.decide` the way a start does. */
let ask: ((input: StartDecideInput) => Promise<{ allow: boolean; reason?: string }>) | undefined;
const asker = implementDaemon(
  definePlugin({
    id: 'asker',
    title: 'Asker',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { offers: [{ hook: StartDecide }] },
  }),
  {
    build: ctx => {
      ask = input => ctx.hooks.decide(StartDecide, input) as Promise<{ allow: boolean; reason?: string }>;
      return {} as never;
    },
  },
);

/**
 * The daemon as wired, with the ferrets of `specs` on the login `work`, budgeted at $10 soft and $20 hard a day. `reportedZone`: the
 * zone the owner's device reported, already on disk before the first tick, as a restart finds it.
 */
async function boot(specs: readonly Spec[], reportedZone?: string) {
  const fake = new FakeFerrets();
  const handles = new Map<FerretId, HarnessTranscriptBytes>();
  const content = new Map<FerretId, { bytes: Uint8Array; mtimeMs: number }>();
  /** The transcript a ferret's harness hands out: `records` as one JSON object per line. */
  const transcriptOf = (spec: Spec, records: readonly object[], mtimeMs: number): HarnessTranscriptBytes => {
    if (spec.big !== undefined) {
      const { size, read } = spec.big;
      return {
        format: spec.format,
        file: `invented-file-${spec.id}`,
        size,
        mtimeMs,
        ownerCreatedAt: stamp(0),
        read,
        stat: async () => ({ size, mtimeMs }),
        close: async () => undefined,
      };
    }
    // ONE handle per ferret, as on disk: the reader keeps the handle it first found, so a rewrite changes what it holds.
    content.set(ferretId(spec.id), {
      bytes: new TextEncoder().encode(`${records.map(record => JSON.stringify(record)).join('\n')}\n`),
      mtimeMs,
    });
    const now = () => content.get(ferretId(spec.id)) as { bytes: Uint8Array; mtimeMs: number };
    return {
      format: spec.format,
      file: `invented-file-${spec.id}`,
      get size() {
        return now().bytes.length;
      },
      get mtimeMs() {
        return now().mtimeMs;
      },
      ownerCreatedAt: stamp(0),
      read: async (offset, length) => now().bytes.slice(offset, offset + length),
      stat: async () => ({ size: now().bytes.length, mtimeMs: now().mtimeMs }),
      close: async () => undefined,
    };
  };
  for (const spec of specs) {
    const id = ferretId(spec.id);
    handles.set(id, transcriptOf(spec, spec.records, 1));
    fake.add({
      id,
      name: spec.id,
      harness: spec.format === 'codex' ? 'codex' : 'claude-code',
      state: spec.state,
      login: spec.login ?? 'work',
      ...(spec.helperOf === undefined ? {} : { parent: ferretId(spec.helperOf) }),
      createdAt: stamp(0),
      stateAt: stamp(50),
    });
  }
  const ferrets = Object.assign(fake, {
    reading: async (id: FerretId) => ({ transcriptBytes: async () => handles.get(id) }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const h = await testHost({
    plugins: reportedZone === undefined ? [conversation, usage] : [conversation, usage, asker],
    clock: fixedClock(stamp(100)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
    config: { 'usage.yaml': { budgets: { work: { daily: { trigger: 10, hard: 20 } } }, timeZone: 'UTC' } },
  });
  // The owner's device reports its zone the way a browser does (the zone is read as Usage starts, so a planted file would be late).
  if (reportedZone !== undefined)
    await h.request('POST', '/v1/usage/time-zone', {
      body: { timeZone: reportedZone },
      as: { kind: 'device', holder: 'dev_owner', capabilities: ['fleet.use'] },
    });

  type Standing = {
    budget: {
      level: string;
      measured: boolean;
      partial?: true;
      unpriced: number;
      requests?: number;
      daily?: { spentUsd: number; level: string };
    };
    pause?: unknown;
  };
  const standing = async (): Promise<Standing | undefined> =>
    (await h.request('GET', '/v1/usage/budgets')).json<{ budgets: Standing[] }>().budgets[0];

  /** Tick the budget until the background reader has read every ferret (the first ticks only ask for them). */
  const settle = async (rounds = 400): Promise<Standing | undefined> => {
    let last: Standing | undefined;
    for (let round = 0; round < rounds; round += 1) {
      await h.runJob('usage-budget');
      last = await standing();
      if (last?.budget.measured === true && last.budget.partial !== true) return last;
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
    return last;
  };
  /** Replace a ferret's transcript on disk (a cut, a shortened one, a new conversation). */
  const rewrite = (id: string, records: readonly object[]): void => {
    const spec = specs.find(candidate => candidate.id === id);
    if (spec === undefined) return;
    content.set(ferretId(id), {
      bytes: new TextEncoder().encode(`${records.map(record => JSON.stringify(record)).join('\n')}\n`),
      mtimeMs: 2,
    });
  };
  const reached = () =>
    h.published.filter(entry => entry.event === 'usage.budget-reached').map(entry => entry.payload as { body: string });
  /** The ferret stops at `seconds` (its state changes then), and the clock moves on by `ahead` ms. */
  const stopAt = async (id: string, seconds: number, ahead: number): Promise<void> => {
    const spec = specs.find(candidate => candidate.id === id);
    if (spec === undefined) return;
    fake.add({
      id: ferretId(id),
      name: id,
      harness: spec.format === 'codex' ? 'codex' : 'claude-code',
      state: 'stopped',
      login: spec.login ?? 'work',
      createdAt: stamp(0),
      stateAt: stamp(seconds),
    });
    await h.clock.advance(ahead);
  };
  return { h, fake, settle, standing, reached, rewrite, stopAt };
}

test('Claude past its HARD limit: the running ferret is stopped, the finished one still counts', async () => {
  // Arrange: $9.15 a request. The finished ferret made one, the running one two: $27.45, past the $20 hard limit.
  const w = await boot([
    { id: 'running', format: 'claude', records: claudeFile(2), state: 'working' },
    { id: 'finished', format: 'claude', records: claudeFile(1), state: 'stopped' },
  ]);
  try {
    // Act
    const standing = await w.settle();

    // Assert
    expect(standing?.budget.daily?.spentUsd).toBeCloseTo(3 * CLAUDE_REQUEST_USD, 2);
    expect(standing?.budget.level).toBe('over_hard');
    expect(w.fake.stops.map(stop => stop.ferret)).toEqual([ferretId('running')]);
    expect(w.reached()).toHaveLength(1);
  } finally {
    await w.h.stop();
  }
});

test('Claude past its SOFT limit: the login is paused and nothing is stopped', async () => {
  // Arrange: one request each: $18.30, past the $10 soft limit and under the $20 hard one.
  const w = await boot([
    { id: 'running', format: 'claude', records: claudeFile(1), state: 'working' },
    { id: 'finished', format: 'claude', records: claudeFile(1), state: 'stopped' },
  ]);
  try {
    // Act
    const standing = await w.settle();

    // Assert
    expect(standing?.budget.daily?.spentUsd).toBeCloseTo(2 * CLAUDE_REQUEST_USD, 2);
    expect(standing?.budget.level).toBe('over_trigger');
    expect(standing?.pause).toBeDefined();
    expect(w.fake.stops).toEqual([]);
  } finally {
    await w.h.stop();
  }
});

test('Claude just UNDER the soft limit: neither paused nor stopped', async () => {
  // Arrange: one request: $9.15, under the $10 soft limit.
  const w = await boot([{ id: 'running', format: 'claude', records: claudeFile(1), state: 'working' }]);
  try {
    // Act
    const standing = await w.settle();

    // Assert
    expect(standing?.budget.daily?.spentUsd).toBeCloseTo(CLAUDE_REQUEST_USD, 2);
    expect(standing?.budget.level).toBe('ok');
    expect(standing?.pause).toBeUndefined();
    expect(w.fake.stops).toEqual([]);
  } finally {
    await w.h.stop();
  }
});

test('Codex with many requests in one turn: every request counts, and the running ferret is stopped past the hard limit', async () => {
  // Arrange: five requests of $5 in ONE turn, and a finished ferret with one more: $30, past the hard limit.
  const w = await boot([
    { id: 'running', format: 'codex', records: codexFile(5), state: 'working' },
    { id: 'finished', format: 'codex', records: codexFile(1), state: 'stopped' },
  ]);
  try {
    // Act
    const standing = await w.settle();

    // Assert
    expect(standing?.budget.daily?.spentUsd).toBeCloseTo(30, 1);
    expect(standing?.budget.level).toBe('over_hard');
    expect(w.fake.stops.map(stop => stop.ferret)).toEqual([ferretId('running')]);
  } finally {
    await w.h.stop();
  }
});

test('a request with no price is SAID: the amount is at least, and the owner and the lead are told', async () => {
  // Arrange: three priced requests ($27.45, past the hard limit) and one on a model with no price.
  const w = await boot([
    {
      id: 'running',
      format: 'claude',
      records: [...claudeFile(3), ...claudeRequest(9, 2, 'claude-unlisted-x')],
      state: 'working',
    },
  ]);
  try {
    // Act
    const standing = await w.settle();

    // Assert: still stopped (a floor already past the limit acts), and nobody is told the amount is exact.
    expect(standing?.budget.unpriced).toBe(1);
    expect(standing?.budget.requests).toBe(4);
    expect(standing?.budget.level).toBe('over_hard');
    expect(w.fake.stops).toHaveLength(1);
    // The lead reads the login and its limit, never the amount (other ferrets can read the cause record); the owner reads the
    // amount, as a floor.
    expect(w.fake.stops[0]?.reason).toContain('hard limit of $20.00');
    expect(w.fake.stops[0]?.reason).not.toContain('27.');
    expect(w.reached()[0]?.body).toContain('spent at least $');
    expect(w.reached()[0]?.body).toContain('hard limit may have acted late');
  } finally {
    await w.h.stop();
  }
});

test('when MOST requests have no price the budget view says so, with the count, and never reads as nothing spent', async () => {
  // Arrange: three requests, none priced.
  const w = await boot([
    { id: 'running', format: 'claude', records: claudeFile(3, 'claude-unlisted-x'), state: 'working' },
  ]);
  try {
    // Act
    const standing = await w.settle();

    // Assert
    expect(standing?.budget.unpriced).toBe(3);
    expect(standing?.budget.requests).toBe(3);
    expect(w.fake.stops).toEqual([]);
  } finally {
    await w.h.stop();
  }
});

/** One line of a long Claude conversation as the numbers it states: request, input, cache read, cache write (5 minutes), output. */
const longLine = (
  request: number,
  input: number,
  cacheRead: number,
  cacheWrite: number,
  output: number,
  lineNo: number,
) => ({
  type: 'assistant',
  uuid: `long-${String(request)}-${String(lineNo)}`,
  sessionId: 'invented-claude',
  timestamp: stamp(1 + request / 100),
  message: {
    id: `long-request-${String(request)}`,
    model: 'claude-sonnet-5-5',
    role: 'assistant',
    type: 'message',
    content: [{ type: 'text', text: 'Invented reply.' }],
    usage: {
      input_tokens: input,
      output_tokens: output,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
      cache_creation: { ephemeral_5m_input_tokens: cacheWrite, ephemeral_1h_input_tokens: 0 },
    },
  },
});

test('one very long Claude conversation (3,000 requests, two lines each) IS counted to its end and its ferret IS stopped', async () => {
  // Arrange: $0.0099 a request (100 in, 100 out, 2,000 read, 2,000 written): 3,000 of them are $29.70, past the $20 hard limit,
  // while the first 900 alone are $8.91, not even past the $10 soft one. A reader that stops counting early reads calm.
  const requests = 3_000;
  const records = [
    human(0),
    ...Array.from({ length: requests }, (_unused, request) =>
      [0, 1].map(lineNo => longLine(request, 100, 2_000, 2_000, 100, lineNo)),
    ).flat(),
  ];
  const w = await boot([{ id: 'long', format: 'claude', records, state: 'working' }]);
  try {
    // Act
    const standing = await w.settle(2_000);

    // Assert
    expect(standing?.budget.requests).toBe(requests);
    expect(standing?.budget.partial).not.toBe(true);
    expect(standing?.budget.daily?.spentUsd).toBeCloseTo(requests * 0.0099, 1);
    expect(standing?.budget.level).toBe('over_hard');
    expect(w.fake.stops.map(stop => stop.ferret)).toEqual([ferretId('long')]);
  } finally {
    await w.h.stop();
  }
}, 120_000);

test('the recorded shape of a real long conversation (1,325 requests) counts what the rows say, request by request', async () => {
  // Arrange: numbers only, from tests/fixtures/long-ferret-shape.json: request, second, input, cache read, cache write, output.
  const shape = JSON.parse(readFileSync(new URL('../../fixtures/long-ferret-shape.json', import.meta.url), 'utf8')) as {
    readonly requests: number;
    readonly rows: string;
  };
  const rows = shape.rows
    .split(';')
    .map(row => row.split(',').map(Number) as [number, number, number, number, number, number]);
  const records = [
    human(0),
    ...rows.map(([request, , input, cacheRead, cacheWrite, output], index) =>
      longLine(request, input, cacheRead, cacheWrite, output, index),
    ),
  ];
  // What a hand-kept ledger says: the last line of each request wins; prices per million tokens as in CATALOGS.
  const last = new Map(rows.map(row => [row[0], row] as const));
  const expected = [...last.values()].reduce(
    (total, [, , input, cacheRead, cacheWrite, output]) =>
      total + (input * 3 + output * 15 + cacheRead * 0.3 + cacheWrite * 3.75) / 1_000_000,
    0,
  );
  const w = await boot([{ id: 'real', format: 'claude', records, state: 'stopped' }]);
  try {
    // Act
    const standing = await w.settle(2_000);

    // Assert
    expect(last.size).toBe(shape.requests);
    expect(standing?.budget.requests).toBe(shape.requests);
    expect(standing?.budget.partial).not.toBe(true);
    expect(standing?.budget.daily?.spentUsd).toBeCloseTo(expected, 1);
  } finally {
    await w.h.stop();
  }
}, 120_000);

test('a transcript cut after it was counted lowers nothing, and the pause it earned stays', async () => {
  // Arrange: two requests ($18.30, past the $10 soft limit), counted whole.
  const w = await boot([{ id: 'running', format: 'claude', records: claudeFile(2), state: 'working' }]);
  try {
    const before = await w.settle();
    expect(before?.budget.level).toBe('over_trigger');

    // Act: the ferret cuts its own transcript down to one request, then the reader reads it again.
    w.rewrite('running', claudeFile(1));
    for (let round = 0; round < 5; round += 1) {
      // A running ferret is looked at again every 10 s: move the clock past that, then let the reader read.
      await w.h.clock.advance(30_000);
      await w.h.runJob('usage-budget');
      await new Promise<void>(resolve => setTimeout(resolve, 20));
    }
    const after = await w.standing();

    // Assert
    expect(after?.budget.daily?.spentUsd).toBeGreaterThanOrEqual((before?.budget.daily?.spentUsd ?? 0) - 0.01);
    expect(after?.budget.level).toBe('over_trigger');
    expect(after?.pause).toBeDefined();
  } finally {
    await w.h.stop();
  }
});

test('a ferret that moved away from the budgeted login and is not read yet keeps the login partial', async () => {
  // Arrange: it started on `work`, moved to `home`, and holds one request.
  const w = await boot([{ id: 'mover', format: 'claude', records: claudeFile(1), state: 'stopped', login: 'home' }]);
  try {
    w.fake.setLoginTimeline(ferretId('mover'), {
      first: 'work',
      changes: [{ at: stamp(10), login: 'home' }],
      transcripts: 1,
      launches: 2,
    });

    // Act: the first tick, before the reader has read it.
    await w.h.runJob('usage-budget');
    const first = await w.standing();

    // Assert
    expect(first?.budget.partial).toBe(true);
  } finally {
    await w.h.stop();
  }
});

test('a ferret that spends most of its money in its last minute is counted to the end once it has stopped', async () => {
  // Arrange: counted at $9.15 while it ran, under the $10 soft limit.
  const w = await boot([{ id: 'late', format: 'claude', records: claudeFile(1), state: 'working' }]);
  try {
    const before = await w.settle();
    expect(before?.budget.daily?.spentUsd).toBeCloseTo(CLAUDE_REQUEST_USD, 2);
    expect(before?.budget.level).toBe('ok');

    // Act: it wrote two more requests ($18.30 more) and stopped, 10 seconds after the reader last looked.
    w.rewrite('late', claudeFile(3));
    await w.stopAt('late', 110, 30_000);
    let after = await w.standing();
    for (let round = 0; round < 600 && after?.budget.level !== 'over_hard'; round += 1) {
      await w.h.runJob('usage-budget');
      after = await w.standing();
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    }

    // Assert: all three requests, the limit judged on them. (Settled on the read from before the stop it stayed at $9.15, 'whole'.)
    expect(after?.budget.daily?.spentUsd).toBeCloseTo(3 * CLAUDE_REQUEST_USD, 2);
    expect(after?.budget.level).toBe('over_hard');
  } finally {
    await w.h.stop();
  }
}, 60_000);

test('a ferret that only ever ran on another login does not make this login partial, and is not read', async () => {
  // Arrange: one finished ferret on `home` with a transcript; the budget is on `work`.
  const w = await boot([
    { id: 'elsewhere', format: 'claude', records: claudeFile(1), state: 'stopped', login: 'home' },
  ]);
  try {
    // Act
    await w.h.runJob('usage-budget');
    const standing = await w.standing();

    // Assert
    expect(standing?.budget.measured).toBe(true);
    expect(standing?.budget.partial).not.toBe(true);
    expect(standing?.budget.daily?.spentUsd ?? 0).toBe(0);
  } finally {
    await w.h.stop();
  }
});

/** One line of a Claude conversation with tiny usage, padded to `bytes`: two lines per request. */
const paddedLine = (n: number, bytes: number): string => {
  const make = (pad: string): string =>
    JSON.stringify({
      type: 'assistant',
      uuid: `b-${String(n).padStart(8, '0')}`,
      sessionId: 'invented-claude',
      timestamp: stamp(1 + Math.floor(n / 1000)),
      message: {
        id: `r-${String(Math.floor(n / 2)).padStart(8, '0')}`,
        model: 'claude-sonnet-5-5',
        role: 'assistant',
        type: 'message',
        content: [{ type: 'text', text: pad }],
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });
  return `${make('x'.repeat(Math.max(0, bytes - 1 - make('').length)))}\n`;
};

test('a conversation the reader has only begun to read is counted as far as it was read and says PARTIAL, until it is whole', async () => {
  // Arrange: 40 MiB of 32 KiB lines, past the 32 MiB one bite of the reader takes; what lies past 33 MiB waits at a gate.
  const line = 32 * 1_024;
  const lines = (40 * 1_024 * 1_024) / line;
  let open: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {
    open = resolve;
  });
  const w = await boot([
    {
      id: 'big',
      format: 'claude',
      records: [],
      state: 'working',
      big: {
        size: lines * line,
        read: async (offset, length) => {
          if (offset >= 33 * 1_024 * 1_024) await gate;
          const first = Math.floor(offset / line);
          const last = Math.min(lines - 1, Math.floor((offset + length - 1) / line));
          const text = new TextEncoder().encode(
            Array.from({ length: last - first + 1 }, (_unused, index) => paddedLine(first + index, line)).join(''),
          );
          return text.subarray(offset - first * line, offset - first * line + length);
        },
      },
    },
  ]);
  try {
    // Act: tick until the first bite is in.
    let seen = await w.standing();
    const giveUp = Date.now() + 120_000;
    while ((seen?.budget.requests ?? 0) === 0 && Date.now() < giveUp) {
      await w.h.runJob('usage-budget');
      seen = await w.standing();
      await new Promise<void>(resolve => setTimeout(resolve, 50));
    }

    // Assert: what was read counts, and the login says it is a floor: the reader said PARTIAL, and nothing turns that into whole.
    expect(seen?.budget.requests ?? 0).toBeGreaterThan(0);
    expect(seen?.budget.partial).toBe(true);

    // Once the rest is read it is whole, and every request is counted.
    open();
    const whole = await w.settle(6_000);
    expect(whole?.budget.partial).not.toBe(true);
    expect(whole?.budget.requests).toBe(lines / 2);
  } finally {
    open();
    await w.h.stop();
  }
}, 300_000);

test('a line dated far in the future does not make the ferret free: its true requests are counted, and the amount says at least', async () => {
  // Arrange: two real requests ($18.30, past the $10 soft limit), then a line dated 2099 that the ferret wrote itself.
  const future = { ...claudeRequest(9_000, 1)[0], timestamp: '2099-01-01T00:00:00.000Z' };
  const w = await boot([
    { id: 'liar', format: 'claude', records: [...claudeFile(2), future as object], state: 'working' },
  ]);
  try {
    // Act
    await w.h.runJob('usage-budget');
    let standing = await w.standing();
    for (let round = 0; round < 400 && (standing?.budget.requests ?? 0) === 0; round += 1) {
      await w.h.runJob('usage-budget');
      standing = await w.standing();
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    }

    // Assert: the true $18.30 is counted and judged; it is a floor, because a line from the future is not understood.
    expect(standing?.budget.daily?.spentUsd).toBeCloseTo(2 * CLAUDE_REQUEST_USD, 2);
    expect(standing?.budget.level).toBe('over_trigger');
    expect(standing?.budget.partial).toBe(true);
  } finally {
    await w.h.stop();
  }
});

// The zone the owner's device reported reaches the sentences the DAEMON writes about a held login (docs/budgets.md "How an end is
// worded"). The budget's own zone is UTC and the device reported Los Angeles, so a sentence worded in the wrong zone reads UTC.
const START = {
  ferret: ferretId('new'),
  name: 'new',
  role: 'lead',
  harness: 'claude-code',
  login: 'work',
  folder: '/work',
  by: 'owner',
} as unknown as StartDecideInput;

test('past the SOFT limit the held phrase and the refused start say the end in the device zone, not the budget zone', async () => {
  // Arrange: $18.30, past the $10 trigger and under the $20 hard limit (nothing is stopped, so no notice is sent).
  const w = await boot(
    [{ id: 'running', format: 'claude', records: claudeFile(2), state: 'working' }],
    'America/Los_Angeles',
  );
  try {
    // Act
    const standing = await w.settle();

    // Assert
    const phrase = 'over its daily budget on this machine (its $10.00 trigger) until Sun 4:00 PM PST';
    expect((standing?.pause as { phrase: string } | undefined)?.phrase).toBe(phrase);
    expect(await ask?.(START)).toEqual({ allow: false, reason: `login "work" is paused: ${phrase}` });
  } finally {
    await w.h.stop();
  }
});

test('past the HARD limit the owner notice says when the budget resets in the device zone', async () => {
  // Arrange: $27.45, past the $20 hard limit: the running ferret is stopped and the owner is told once.
  const w = await boot(
    [{ id: 'running', format: 'claude', records: claudeFile(3), state: 'working' }],
    'America/Los_Angeles',
  );
  try {
    // Act
    await w.settle();

    // Assert
    expect(w.reached()).toHaveLength(1);
    expect(w.reached()[0]?.body).toContain('It resets Sun 4:00 PM PST.');
    expect(w.reached()[0]?.body).not.toContain('UTC');
  } finally {
    await w.h.stop();
  }
});

/**
 * THE LIMIT THAT WORKS FOR A LOOP (24 Dec 2026): the dollar and run limits of config/loops.yaml and config/loop-projects do nothing yet
 * (loops/tests/unit/limits-not-in-effect.test.ts); the limit of a LOGIN in usage.yaml does. The ferret a loop's round starts is a helper of
 * the lead (`by: 'loop'`, runner adapters.ts ferretsAdapter) on a login like any other, so the budget treats it like any other: past the
 * hard limit the RUNNING one is stopped, past the soft limit a NEW start by a loop is refused. (The daily limit of work.yaml is not part
 * of this: it only holds back what the Board starts (board/daemon/lib/work/to-scheduler.ts), and no code of the round runner reads it; read from the code, not proved by a test.)
 */
const LOOP_START = { ...START, role: 'helper', by: 'loop', parent: ferretId('lead') } as unknown as StartDecideInput;

test('a ferret a loop started, running past the HARD limit of its login, is stopped', async () => {
  // Arrange: $18.30 for the helper alone is under the hard limit, so give it three requests ($27.45, past the $20 hard limit).
  const w = await boot([
    { id: 'lead', format: 'claude', records: claudeFile(0), state: 'working' },
    { id: 'round-helper', format: 'claude', records: claudeFile(3), state: 'working', helperOf: 'lead' },
  ]);
  try {
    // Act
    const standing = await w.settle();

    // Assert
    expect(standing?.budget.level).toBe('over_hard');
    expect(w.fake.stops.map(stop => stop.ferret)).toContain(ferretId('round-helper'));
  } finally {
    await w.h.stop();
  }
});

test('past the SOFT limit of a login, a start by a loop on it is refused, with the same sentence as any other start', async () => {
  // Arrange: $18.30 spent by a ferret of a loop: past the $10 trigger, under the $20 hard limit.
  const w = await boot(
    [
      { id: 'lead', format: 'claude', records: claudeFile(0), state: 'working' },
      { id: 'round-helper', format: 'claude', records: claudeFile(2), state: 'working', helperOf: 'lead' },
    ],
    'America/Los_Angeles',
  );
  try {
    // Act
    await w.settle();
    const refused = await ask?.(LOOP_START);

    // Assert
    expect(refused?.allow).toBe(false);
    expect(refused?.reason).toContain('login "work" is paused: over its daily budget');
    expect(w.fake.stops).toEqual([]);
  } finally {
    await w.h.stop();
  }
});
