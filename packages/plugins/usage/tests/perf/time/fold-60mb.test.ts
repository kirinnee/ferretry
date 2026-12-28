import { expect, test } from 'bun:test';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { describeGaps, gapsOf, holdProblems } from '@ferretry/std/testing/gaps';
import usage from '../../../daemon/index.ts';
import type { TimeAnalysis } from '../../../contract/index.ts';

/** Folds a made-up 60 MB Claude transcript (20,000 calls, every kind of wait) and says how long and how much memory it took. */
const MiB = 1024 * 1024;
const START = Date.UTC(2026, 11, 20, 9);
const stamp = (seconds: number): Instant => instantFromEpochMs(START + seconds * 1_000);
const COMMANDS = ['bun test x', 'git status', 'cd a && tsc --noEmit', 'sleep 30', 'gh run watch 1', 'ls -la'];

const cycle = (n: number): string => {
  const t = n * 10;
  const command = COMMANDS[n % COMMANDS.length] as string;
  return `${[
    {
      type: 'user',
      timestamp: stamp(t),
      message: { role: 'user', content: `invented brief ${String(n)} ${'x'.repeat(300)}` },
    },
    {
      type: 'assistant',
      timestamp: stamp(t + 1),
      message: {
        id: `r-${String(n)}`,
        model: 'invented-model',
        role: 'assistant',
        content: [{ type: 'tool_use', id: `c-${String(n)}`, name: 'Bash', input: { command } }],
        usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 9_000, cache_creation_input_tokens: 0 },
      },
    },
    {
      type: 'user',
      timestamp: stamp(t + 5),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: `c-${String(n)}`, content: 'invented output '.repeat(150) }],
      },
    },
    {
      type: 'assistant',
      timestamp: stamp(t + 7),
      message: {
        id: `q-${String(n)}`,
        model: 'invented-model',
        role: 'assistant',
        content: [{ type: 'text', text: 'invented reply '.repeat(60) }],
        usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 9_000, cache_creation_input_tokens: 0 },
      },
    },
  ]
    .map(record => JSON.stringify(record))
    .join('\n')}\n`;
};

test('a made-up 60 MB transcript folds with bounded memory and a p90 hold of the main thread within 50 ms', async () => {
  const root = await mkdtemp(join(tmpdir(), 'time-60mb-'));
  const path = join(root, 'transcript.jsonl');
  let text = '';
  let size = 0;
  let cycles = 0;
  const parts: string[] = [];
  while (size < Number(process.env.FY_TIME_MIB ?? 60) * MiB) {
    const one = cycle(cycles);
    cycles += 1;
    size += Buffer.byteLength(one);
    parts.push(one);
    if (parts.length === 2_000) {
      text += parts.join('');
      parts.length = 0;
    }
  }
  await writeFile(path, text + parts.join(''));
  const fd = await open(path, 'r');
  const info = await fd.stat();
  const id = ferretId('time-60mb');
  const fake = new FakeFerrets();
  fake.add({ id, harness: 'claude-code', state: 'stopped', createdAt: stamp(0) });
  const handle: HarnessTranscriptBytes = {
    file: 'invented-60mb',
    format: 'claude',
    size: info.size,
    mtimeMs: info.mtimeMs,
    spendFromOffset: 0,
    ownerCreatedAt: stamp(0),
    read: async (from, length) => {
      const buffer = new Uint8Array(length);
      const result = await fd.read(buffer, 0, length, from);
      return buffer.subarray(0, result.bytesRead);
    },
    stat: async () => ({ size: info.size, mtimeMs: info.mtimeMs }),
    close: async () => undefined,
  };
  const ferrets = Object.assign(fake, { reading: async () => ({ transcriptBytes: async () => handle }) as never });
  const h = await testHost({
    plugins: [conversation, usage],
    clock: {
      ...fixedClock(stamp(0)),
      nowMs: () => Date.now(),
      sleep: async () => await new Promise<void>(resolve => setImmediate(resolve)),
    },
    fakes: {
      ferrets,
      logins: fakeLogins([]),
      vault: new FakeVault(),
      asks: new StubAsksV2(),
      mailbox: new FakeMailbox(),
    },
  });
  try {
    // The last request is 7 s into the last cycle: the whole timeline is read when the wall is that long. (Context's own fold stops
    // earlier, at its 512 KB of request identities, and says so in `note`; Time reads on regardless.)
    const wholeMs = ((cycles - 1) * 10 + 7) * 1_000;
    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 1);
    let answer: TimeAnalysis | undefined;
    let rounds = 0;
    const started = performance.now();
    const run = await gapsOf(async () => {
      try {
        do {
          const response = await h.request('GET', `/v1/ferrets/${id}/time`);
          expect(response.status).toBe(200);
          answer = response.json<TimeAnalysis>();
          rounds += 1;
        } while (answer.wallMs < wholeMs && rounds < 40);
      } finally {
        clearInterval(sample);
      }
    });
    const seconds = (performance.now() - started) / 1_000;
    expect(answer?.wallMs).toBe(wholeMs);
    expect(answer?.totals.reduce((sum, row) => sum + row.ms, 0)).toBe(answer?.wallMs);
    expect(answer?.main.length).toBeLessThanOrEqual(1_500);
    expect(peak - baseline).toBeLessThan(512 * MiB);
    console.log(
      JSON.stringify({
        file: `${String(Math.round(info.size / MiB))} MiB`,
        cycles,
        rounds,
        seconds: Number(seconds.toFixed(1)),
        peakGrowthMiB: Math.ceil((peak - baseline) / MiB),
        maxHoldMs: Math.max(0, ...run.gaps),
        spans: answer?.main.length,
      }),
    );
    console.log(`usage time fold, 60 MB: ${describeGaps(run.gaps, 50)}`);
    expect(holdProblems(run.gaps, 50)).toEqual([]);
  } finally {
    await h.stop();
    await fd.close();
    await rm(root, { recursive: true, force: true });
  }
}, 600_000);
