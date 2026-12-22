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
import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId, AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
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
  /** A transcript made on demand (a conversation too big for one bite of the reader), in place of `records`. */
  readonly big?: { readonly size: number; readonly read: (offset: number, length: number) => Promise<Uint8Array> };
}

/** The daemon as wired, with the ferrets of `specs` on the login `work`, budgeted at $10 soft and $20 hard a day. */
async function boot(specs: readonly Spec[]) {
  const fake = new FakeFerrets();
  const handles = new Map<FerretId, HarnessTranscriptBytes>();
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
    const bytes = new TextEncoder().encode(`${records.map(record => JSON.stringify(record)).join('\n')}\n`);
    return {
      format: spec.format,
      file: `invented-file-${spec.id}`,
      size: bytes.length,
      mtimeMs,
      ownerCreatedAt: stamp(0),
      read: async (offset, length) => bytes.slice(offset, offset + length),
      stat: async () => ({ size: bytes.length, mtimeMs }),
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
      createdAt: stamp(0),
      stateAt: stamp(50),
    });
  }
  const ferrets = Object.assign(fake, {
    harness: async (id: FerretId) => ({ transcriptBytes: async () => handles.get(id) }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const h = await testHost({
    plugins: [conversation, usage],
    clock: fixedClock(stamp(100)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
    config: { 'usage.yaml': { budgets: { work: { daily: { trigger: 10, hard: 20 } } }, timeZone: 'UTC' } },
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
    if (spec !== undefined) handles.set(ferretId(id), transcriptOf(spec, records, 2));
  };
  const reached = () =>
    h.published.filter(entry => entry.event === 'usage.budget-reached').map(entry => entry.payload as { body: string });
  return { h, fake, settle, standing, reached, rewrite };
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

/** Bytes of one line of the big conversation (real lines carry the text of a reply; the cap on request ids is by their number, so few). */
const BIG_LINE = 32 * 1_024;

/** One line of a Claude conversation with tiny usage: two lines per request (so a request is written twice). */
const cheapLine = (n: number): string => {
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
  return `${make('x'.repeat(Math.max(0, BIG_LINE - 1 - make('').length)))}\n`;
};

test('a ferret too big for one bite of the reader reads PARTIAL until it is read whole, and the first bite already counts', async () => {
  // Arrange: 34 MiB of 32 KiB lines, past the 32 MiB the reader takes at once; what lies past the first bite waits at a gate.
  const lines = (34 * 1_024 * 1_024) / BIG_LINE;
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
        size: lines * BIG_LINE,
        read: async (offset, length) => {
          if (offset >= 32 * 1_024 * 1_024) await gate;
          const first = Math.floor(offset / BIG_LINE);
          const last = Math.min(lines - 1, Math.floor((offset + length - 1) / BIG_LINE));
          const text = new TextEncoder().encode(
            Array.from({ length: last - first + 1 }, (_u, i) => cheapLine(first + i)).join(''),
          );
          return text.subarray(offset - first * BIG_LINE, offset - first * BIG_LINE + length);
        },
      },
    },
  ]);
  try {
    // Act: tick until the first bite is in.
    let seen = await w.standing();
    // Reading 32 MiB takes real time (parsing it), on a busy machine many seconds: wait for it, up to 90 s, and fail loudly.
    const giveUp = Date.now() + 90_000;
    while ((seen?.budget.requests ?? 0) === 0 && Date.now() < giveUp) {
      await w.h.runJob('usage-budget');
      seen = await w.standing();
      await new Promise<void>(resolve => setTimeout(resolve, 50));
    }

    // Assert: what was read counts, and the login says it is a floor: the reader said PARTIAL, and nothing turns that into whole.
    expect(seen?.budget.requests ?? 0).toBeGreaterThan(0);
    expect(seen?.budget.partial).toBe(true);
    expect(seen?.budget.daily?.spentUsd ?? 0).toBeGreaterThan(0);

    // Once the rest is read it is whole, and every request is counted.
    open();
    const whole = await w.settle(6_000);
    expect(whole?.budget.partial).not.toBe(true);
    expect(whole?.budget.requests).toBe(lines / 2);
  } finally {
    open();
    await w.h.stop();
  }
}, 180_000);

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
