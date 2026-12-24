import { expect, test } from 'bun:test';
import { mkdtemp, open, rm } from 'node:fs/promises';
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
import { instantFromEpochMs } from '@ferretry/std';
import { describeGaps, gapsOf, holdProblems } from '@ferretry/std/testing/gaps';
import usage from '../../../daemon/index.ts';
import type { ContextAnalysis } from '../../../contract/index.ts';

const MiB = 1024 * 1024;
const instant = instantFromEpochMs(Date.UTC(2026, 11, 20, 9));
const message =
  JSON.stringify({
    type: 'user',
    timestamp: instant,
    message: { role: 'user', content: 'invented padding '.repeat(16000) },
  }) + '\n';
const request =
  JSON.stringify({
    type: 'assistant',
    timestamp: instant,
    message: {
      id: 'invented-final',
      role: 'assistant',
      model: 'invented-model',
      content: [],
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }) + '\n';

async function fixture(bytes: number, members: number) {
  const root = await mkdtemp(join(tmpdir(), 'context-cold-'));
  const path = join(root, 'transcript.jsonl');
  const fd = await open(path, 'w+');
  let size = 0;
  while (size < bytes) {
    await fd.write(message);
    size += Buffer.byteLength(message);
  }
  await fd.write(request);
  const info = await fd.stat();
  const fake = new FakeFerrets();
  const handles = new Map<string, HarnessTranscriptBytes>();
  const ids = Array.from({ length: members }, (_, i) => ferretId(`cold-${i}`));
  for (const [i, id] of ids.entries()) {
    fake.add({
      id,
      name: `Invented ${i}`,
      harness: 'claude-code',
      state: 'working',
      createdAt: instant,
      ...(i === 0 ? {} : { parent: ids[0] }),
    });
    handles.set(id, {
      file: `invented-${i}`,
      format: 'claude',
      size: info.size,
      mtimeMs: info.mtimeMs,
      spendFromOffset: 0,
      ownerCreatedAt: instant,
      read: async (from, length) => {
        const buffer = new Uint8Array(length);
        const result = await fd.read(buffer, 0, length, from);
        return buffer.subarray(0, result.bytesRead);
      },
      stat: async () => ({ size: info.size, mtimeMs: info.mtimeMs }),
      close: async () => undefined,
    });
  }
  const ferrets = Object.assign(fake, {
    reading: async (id: string) => ({ transcriptBytes: async () => handles.get(id) }) as never,
  });
  const clock = fixedClock(instant);
  const h = await testHost({
    plugins: [conversation, usage],
    clock: {
      ...clock,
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
  return {
    h,
    id: ids[0]!,
    close: async () => {
      await h.stop();
      await fd.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

for (const [name, bytes, members] of [
  ['60-ferret pack', MiB, 60],
  ['1 GB transcript', 1024 * MiB, 1],
] as const) {
  test(`a cold ${name} keeps memory bounded and holds the main thread for a p90 within 50 ms`, async () => {
    const subject = await fixture(bytes, members);
    try {
      const baseline = process.memoryUsage().rss;
      let peak = baseline;
      const sample = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().rss);
      }, 1);
      let view: ContextAnalysis | undefined;
      let rounds = 0;
      const run = await gapsOf(async () => {
        try {
          do {
            const response = await subject.h.request('GET', `/v1/ferrets/${subject.id}/context`, {
              query: { scope: 'pack' },
            });
            expect(response.status).toBe(200);
            view = response.json<ContextAnalysis>();
            rounds++;
          } while (view.partial !== null && rounds < 40);
        } finally {
          clearInterval(sample);
        }
      });
      expect(view?.partial).toBeNull();
      expect(view?.kpis.calls).toBe(members);
      expect(peak - baseline).toBeLessThan(512 * MiB);
      console.log(
        JSON.stringify({
          case: name,
          rounds,
          peakGrowthMiB: Math.ceil((peak - baseline) / MiB),
          maxHoldMs: Math.max(0, ...run.gaps),
        }),
      );
      console.log(`context cold read, ${name}: ${describeGaps(run.gaps, 50)}`);
      expect(holdProblems(run.gaps, 50)).toEqual([]);
    } finally {
      await subject.close();
    }
  }, 120000);
}
