/**
 * HOW LONG A BUDGET TAKES TO BE WHOLE AFTER A BOOT: a week of ferrets on one budgeted login (200 by default), each with a
 * Claude conversation of 5 to 30 MB of made-up records (two lines per request, both cache lifetimes), and the daemon as wired.
 * After a restart the meter holds nothing; the background reader reads every ferret (a bounded bite at a time) and the login
 * reads PARTIAL ("not sure") until it has. This says how long that is, what the daemon spends meanwhile, and how fast it still
 * answers.
 *
 * It asserts only that the budget becomes whole and says what it measured: `FY_BUDGET_FERRETS` (200), `FY_BUDGET_MIN_MB` (5),
 * `FY_BUDGET_MAX_MB` (30), `FY_BUDGET_LINE` (8192 bytes a line). The bytes are made on demand (fixed-width lines), so no file is written; the time to make them is
 * measured apart and said, since a real read is from disk.
 */
import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import usage from '../../../daemon/index.ts';

const MiB = 1024 * 1024;
const DAY_START = Date.UTC(2026, 11, 20, 0);
const NOW = Date.UTC(2026, 11, 20, 9, 1);
const env = (name: string, fallback: number): number => {
  const given = Number(process.env[name]);
  return Number.isFinite(given) && given > 0 ? given : fallback;
};
/** Bytes of one transcript line: real lines carry the text of a reply or a tool result, about 8 KiB, so 30 MB is about 1,900 requests. */
const LINE = env('FY_BUDGET_LINE', 8_192);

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
];

/** One transcript line, exactly LINE bytes: line `n` of `lines`, the request `floor(n / 2)`, spread over the morning. */
function lineOf(ferret: number, n: number, lines: number): string {
  const request = Math.floor(n / 2);
  const at = new Date(DAY_START + Math.floor((n * (NOW - DAY_START - 60_000)) / lines)).toISOString();
  const make = (pad: string): string =>
    JSON.stringify({
      type: 'assistant',
      uuid: `b${String(ferret).padStart(4, '0')}-${String(n).padStart(8, '0')}`,
      sessionId: 'invented',
      timestamp: at,
      message: {
        id: `r${String(ferret).padStart(4, '0')}-${String(request).padStart(8, '0')}`,
        model: 'claude-sonnet-5-5',
        role: 'assistant',
        type: 'message',
        content: [{ type: 'text', text: pad }],
        usage: {
          input_tokens: 1_000,
          output_tokens: 500,
          cache_read_input_tokens: 50_000,
          cache_creation_input_tokens: 2_000,
          cache_creation: { ephemeral_5m_input_tokens: 1_500, ephemeral_1h_input_tokens: 500 },
        },
      },
    });
  const bare = make('').length + 1;
  return `${make('x'.repeat(Math.max(0, LINE - bare)))}\n`;
}

/** The bytes `[offset, offset + length)` of ferret `ferret`'s file of `lines` lines. */
function bytesOf(ferret: number, lines: number, offset: number, length: number): Uint8Array {
  const end = Math.min(lines * LINE, offset + length);
  if (offset >= end) return new Uint8Array(0);
  const first = Math.floor(offset / LINE);
  const last = Math.floor((end - 1) / LINE);
  const parts: string[] = [];
  for (let n = first; n <= last; n += 1) parts.push(lineOf(ferret, n, lines));
  const all = new TextEncoder().encode(parts.join(''));
  return all.subarray(offset - first * LINE, end - first * LINE);
}

test('the first read after a boot: how long until the budget is whole, and what it costs meanwhile', async () => {
  // Arrange: N ferrets, one login, a budget that nothing here will reach.
  const count = env('FY_BUDGET_FERRETS', 200);
  const minMb = env('FY_BUDGET_MIN_MB', 5);
  const maxMb = env('FY_BUDGET_MAX_MB', 30);
  const fake = new FakeFerrets();
  const handles = new Map<string, HarnessTranscriptBytes>();
  let totalBytes = 0;
  for (let i = 0; i < count; i += 1) {
    const mb = count === 1 ? maxMb : minMb + ((maxMb - minMb) * i) / (count - 1);
    const lines = Math.max(2, Math.floor((mb * MiB) / LINE / 2) * 2);
    const size = lines * LINE;
    totalBytes += size;
    const id = ferretId(`ferret-${String(i).padStart(4, '0')}`);
    handles.set(id, {
      format: 'claude',
      file: `invented-${id}`,
      size,
      mtimeMs: 1,
      ownerCreatedAt: instantFromEpochMs(DAY_START),
      read: async (offset, length) => bytesOf(i, lines, offset, length),
      stat: async () => ({ size, mtimeMs: 1 }),
      close: async () => undefined,
    });
    // Every tenth ferret is running; the rest finished earlier in the period.
    fake.add({
      id,
      name: `f${String(i)}`,
      harness: 'claude-code',
      state: i % 10 === 0 ? 'working' : 'stopped',
      login: 'work',
      createdAt: instantFromEpochMs(DAY_START),
      stateAt: instantFromEpochMs(NOW - 3_600_000),
    });
  }
  const ferrets = Object.assign(fake, {
    reading: async (id: string) => ({ transcriptBytes: async () => handles.get(id) }) as never,
  });
  const logins = fakeLogins([sampleLogin('work')]);
  logins.setModelPrices(CATALOGS);
  const h = await testHost({
    plugins: [conversation, usage],
    clock: fixedClock(instantFromEpochMs(NOW)),
    fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
    config: { 'usage.yaml': { budgets: { work: { daily: { trigger: 1e9, hard: 2e9 } } }, timeZone: 'UTC' } },
  });
  const standing = async () =>
    (await h.request('GET', '/v1/usage/budgets')).json<{
      budgets: {
        budget: {
          measured: boolean;
          partial?: true;
          unpriced: number;
          requests?: number;
          daily?: { spentUsd: number };
        };
      }[];
    }>().budgets[0]?.budget;

  // How long making the bytes takes, apart from reading them (a real read is from disk).
  const probe = performance.now();
  const probeBytes = 32 * MiB;
  bytesOf(0, Math.floor(probeBytes / LINE), 0, probeBytes);
  const generateMsPerMiB = (performance.now() - probe) / 32;

  // Act: tick the way the daemon's minute job does, as fast as the reader allows, until the budget is whole.
  const cpuStart = process.cpuUsage();
  const start = performance.now();
  let ticks = 0;
  let answerMaxMs = 0;
  let peakRss = 0;
  const timeline: { s: number; partial: boolean }[] = [];
  let last = await standing();
  while (performance.now() - start < 3_600_000) {
    await h.runJob('usage-budget');
    ticks += 1;
    const asked = performance.now();
    last = await standing();
    answerMaxMs = Math.max(answerMaxMs, performance.now() - asked);
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    if (ticks % 25 === 0)
      timeline.push({ s: Math.round((performance.now() - start) / 1000), partial: last?.partial === true });
    if (last?.measured === true && last.partial !== true) break;
    await new Promise<void>(resolve => setTimeout(resolve, 200));
  }
  const wallS = (performance.now() - start) / 1000;
  const cpu = process.cpuUsage(cpuStart);
  console.log(
    `budget-first-read ${JSON.stringify({
      ferrets: count,
      mbEach: `${String(minMb)}-${String(maxMb)}`,
      totalGiB: Number((totalBytes / (1024 * MiB)).toFixed(2)),
      wholeAfterS: Number(wallS.toFixed(1)),
      cpuS: Number(((cpu.user + cpu.system) / 1e6).toFixed(1)),
      ticks,
      slowestBudgetsAnswerMs: Number(answerMaxMs.toFixed(1)),
      peakRssMiB: Math.round(peakRss / MiB),
      generateMsPerMiB: Number(generateMsPerMiB.toFixed(1)),
      requests: last?.requests,
      unpriced: last?.unpriced,
      spentUsd: last?.daily?.spentUsd,
      timeline,
    })}`,
  );

  // Assert
  expect(last?.measured).toBe(true);
  expect(last?.partial).not.toBe(true);
  expect(last?.unpriced).toBe(0);
  await h.stop();
}, 4_000_000);
