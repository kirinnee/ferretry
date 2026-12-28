/**
 * THE DAY'S SPEND LIMIT over what ended Claude ferrets REALLY spent: the real Usage and Conversation halves read a made-up
 * transcript, Board asks them its one question (`UsageSpend`), and its scheduler decides over the answer. A request that Claude Code
 * writes as several lines counts once, and a cache write costs what its lifetime costs, so a task is neither held back by money
 * nobody spent nor let through past the limit. Made-up ferrets and prices only.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { AccountingTranscriptBytes, FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { FakeMailbox } from '../../../../core/mailbox/contract/testing/index.ts';
import { FakeVault } from '../../../../core/vault/contract/testing/index.ts';
import { fakeLogins, sampleLogin } from '../../../logins/contract/testing/index.ts';
import { UsageSpend } from '../../daemon/adapters/usage-spend.ts';
import { plan } from '../../daemon/lib/work/index.ts';
import { cap, card, input, NOW } from '../unit/work/support.ts';

const { daemonImplementations } = await realDaemonRegistry();
const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const START = Date.UTC(2026, 11, 20, 9);
const at = (seconds: number) => instantFromEpochMs(START + seconds * 1_000);
const MODEL = 'claude-sonnet-5-5';
const PRICES = [
  {
    id: 'anthropic',
    claude: {
      models: [
        {
          id: MODEL,
          price: {
            provider: 'anthropic' as const,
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
];

/** One request of 1,200 input and 400 output tokens ($0.0096), written as `lines` lines, `written` tokens into the 5-minute cache. */
const transcript = (lines: number, written: number, model = MODEL, more: readonly object[] = []): Uint8Array =>
  new TextEncoder().encode(
    `${[
      {
        type: 'user',
        uuid: 'u-0',
        sessionId: 's',
        timestamp: at(0),
        message: { role: 'user', content: 'Invented brief.' },
      },
      ...Array.from({ length: lines }, (_, line) => ({
        type: 'assistant',
        uuid: `a-${String(line)}`,
        sessionId: 's',
        timestamp: at(2 + line),
        message: {
          id: 'one-request',
          model,
          role: 'assistant',
          type: 'message',
          content: [{ type: 'text', text: 'Invented reply.' }],
          usage: {
            input_tokens: 1_200,
            output_tokens: 400,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: written,
            cache_creation: { ephemeral_5m_input_tokens: written, ephemeral_1h_input_tokens: 0 },
          },
        },
      })),
      ...more,
    ]
      .map(record => JSON.stringify(record))
      .join('\n')}\n`,
  );

/** What the last reading could not say (`SpentToday.doubt`). */
let doubt: Awaited<ReturnType<UsageSpend['spent']>>['doubt'];

/** What Board reads as spent today, on the machine and in the project, after one ferret with this transcript ended (and after `then`). */
const spentAfter = async (bytes: Uint8Array, then?: (host: Awaited<ReturnType<typeof testHost>>) => Promise<void>) => {
  const ferrets = Object.assign(new FakeFerrets(), {
    reading: async (_id: FerretId) =>
      ({
        transcriptBytes: async (): Promise<AccountingTranscriptBytes> => ({
          format: 'claude',
          file: 'invented-file',
          size: bytes.length,
          mtimeMs: 1,
          ownerCreatedAt: at(0),
          spendFromOffset: 0,
          read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
          stat: async () => ({ size: bytes.length, mtimeMs: 1 }),
          close: async () => undefined,
        }),
      }) as never,
  });
  ferrets.add({ id: ferretId('ended'), harness: 'claude-code', state: 'stopped', login: 'work', createdAt: at(0) });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(PRICES);
  const host = await testHost({
    plugins: [real('conversation'), real('usage')],
    clock: fixedClock(at(600)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
  });
  try {
    await host.runJob('usage-ingest');
    await then?.(host);
    const spend = new UsageSpend({
      usage: host.provided(UsagePort),
      folderOf: async () => '/work/project',
      zone: 'UTC',
    });
    const spent = await spend.spent({ machine: true, projects: ['p' as never] });
    expect(spent.unread).toEqual({ machine: false, projects: new Set() });
    doubt = spent.doubt;
    return { machine: spent.machineMicros ?? 0, project: spent.byProjectMicros.get('p') ?? 0 };
  } finally {
    await host.stop();
  }
};

/** Whether the next task (it costs $0.001) starts today, with `spent` already spent and `limit` allowed, all in micros. */
const starts = (spent: number, limit: number): boolean =>
  plan(
    input([card('next', { costMicros: 1_000 })], {
      machine: cap(9, { usdPerDayMicros: limit, spentMicrosToday: spent }),
    }),
    NOW,
  ).assign.length === 1;

describe('the day limit after a Claude ferret ended', () => {
  test('one request, one line: $0.0096 is spent, so a task starts under $0.012 and waits under $0.010', async () => {
    const spent = await spentAfter(transcript(1, 0));
    expect(spent).toEqual({ machine: 9_600, project: 9_600 });
    expect([starts(spent.machine, 12_000), starts(spent.machine, 10_000)]).toEqual([true, false]);
  });

  test('one request written as two lines is spent ONCE: the task is not held back by money nobody spent', async () => {
    const spent = await spentAfter(transcript(2, 0));
    expect(spent).toEqual({ machine: 9_600, project: 9_600 });
    expect(starts(spent.machine, 12_000)).toBe(true);
  });

  test('a model with no price is not free: Board hears which ferret nobody can price, on the machine and in the project', async () => {
    expect(await spentAfter(transcript(1, 0, 'invented-model'))).toEqual({ machine: 0, project: 0 });
    // A price is all it lacks: the owner then hears where to set one. The row below sets it, and it is so.
    const unknown = {
      ...{ noPrice: 1, named: [{ ferret: 'ended', model: 'invented-model' }], uncertain: 0 },
      onlyPricesMissing: true as const,
    };
    expect(doubt).toEqual({ machine: unknown, projects: new Map([['p', unknown]]) });
    await spentAfter(transcript(1, 0));
    expect(doubt).toBeUndefined();
  });

  test('the owner sets the missing price: seconds later Board has no ferret to ask about, though none has ended since', async () => {
    const spent = await spentAfter(transcript(1, 0, 'invented-model'), async host => {
      const seen = (await host.request('GET', '/v1/usage/pricing')).json<{ catalogFingerprint: string }>();
      const none = {
        cacheWrite: null,
        cacheWrite5m: null,
        cacheWrite1h: null,
        reasoning: null,
        image: null,
        tool: null,
      };
      const rate = {
        ...{
          pricingKey: 'invented:own',
          modelId: 'invented-model',
          aliases: [],
          provider: 'anthropic',
          currency: 'USD',
        },
        rates: { input: 3_000_000, output: 15_000_000, cachedInput: 300_000, ...none },
        ...{ source: { kind: 'manual' }, validFrom: '2026-01-01T00:00:00.000Z', validThrough: null },
        ...{ verifiedAt: '2026-01-01T00:00:00.000Z', lastSyncedAt: null },
      };
      const answer = await host.request('PATCH', '/v1/usage/pricing', {
        body: { expectedCatalogFingerprint: seen.catalogFingerprint, operations: [{ op: 'upsert', rate }] },
      });
      expect(answer.status).toBe(200);
      for (let turn = 0; turn < 20; turn += 1) await Bun.sleep(1);
      await host.clock.advance(5_000);
      for (let turn = 0; turn < 20; turn += 1) await Bun.sleep(1);
      await host.settle();
    });
    expect(spent).toEqual({ machine: 9_600, project: 9_600 });
    expect(doubt).toBeUndefined();
  });

  test('a request whose count cannot be read leaves no most: that ferret is asked about, never bounded by the tokens it has', async () => {
    const damaged = {
      ...{ type: 'assistant', uuid: 'a-damaged', sessionId: 's', timestamp: at(30) },
      message: {
        ...{ id: 'another-request', model: MODEL, role: 'assistant', type: 'message' },
        content: [{ type: 'text', text: 'Invented reply.' }],
        usage: { input_tokens: 'many', output_tokens: 400, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    };
    expect(await spentAfter(transcript(1, 0, MODEL, [damaged]))).toEqual({ machine: 9_600, project: 9_600 });
    expect(doubt?.machine).toEqual({ noPrice: 1, named: [{ ferret: 'ended', model: MODEL }], uncertain: 0 });
  });

  test('a cache write with no split of its lifetime is bounded: it counts at the dearer one and nobody is asked', async () => {
    const unsplit = {
      ...{ type: 'assistant', uuid: 'a-unsplit', sessionId: 's', timestamp: at(30) },
      message: {
        ...{ id: 'another-request', model: MODEL, role: 'assistant', type: 'message' },
        content: [{ type: 'text', text: 'Invented reply.' }],
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 1_000 },
      },
    };
    // $0.0096 is known; the 1,000 written tokens cost at most $0.006 (the one-hour price).
    expect(await spentAfter(transcript(1, 0, MODEL, [unsplit]))).toEqual({ machine: 15_600, project: 15_600 });
    expect(doubt?.machine).toEqual({ noPrice: 0, named: [], uncertain: 1 });
  });

  test('a cache write is spent at the price of its lifetime, never $0: the task waits once the limit is reached', async () => {
    const spent = await spentAfter(transcript(1, 1_000));
    expect(spent).toEqual({ machine: 13_350, project: 13_350 });
    expect([starts(spent.machine, 14_000), starts(spent.machine, 15_000)]).toEqual([false, true]);
  });
});
