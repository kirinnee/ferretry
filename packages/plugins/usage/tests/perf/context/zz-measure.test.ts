/**
 * WHAT ONE READ OF EACH USAGE PAGE COSTS THE DAEMON, today (timers, no events): Time, Pack of 40, Context, Calls, Insights at 60
 * running + 500 ended, and Usage, over a small and a 200 MB conversation of made-up bytes.
 *
 * For every page three numbers, each as CPU milliseconds of THIS process (the daemon runs in it, background readers included)
 * and the size of the answer:
 *   - cold: reads until the answer stops changing (the first time anybody looks);
 *   - unchanged: the median of five reads when nothing was written meanwhile (what a timer costs on an idle ferret);
 *   - update: after a few new records were appended, the CPU from the append until an answer shows them (one event's worth).
 * It asserts nothing about speed: it says. `FY_PAGES_MIB` sets the large size (200).
 */
import { appendFile, mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { AccountingTranscriptBytes as HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import usage from '../../../daemon/index.ts';

const MiB = 1024 * 1024;
const START = Date.UTC(2026, 11, 20, 9);
const stamp = (seconds: number): Instant => instantFromEpochMs(START + seconds * 1_000);
const COMMANDS = ['bun test x', 'git status', 'cd a && tsc --noEmit', 'sleep 30', 'ls -la'];

const cycle = (n: number): string => {
  const t = n * 10;
  const command = COMMANDS[n % COMMANDS.length] as string;
  const usageOf = {
    input_tokens: 10,
    output_tokens: 20,
    cache_read_input_tokens: 9_000,
    cache_creation_input_tokens: 0,
  };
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
        usage: usageOf,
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
        usage: usageOf,
      },
    },
  ]
    .map(record => JSON.stringify(record))
    .join('\n')}\n`;
};

/** A file of whole cycles reaching `mib`; returns how many cycles it holds. */
async function writeTranscript(path: string, mib: number): Promise<number> {
  let size = 0;
  let cycles = 0;
  let text = '';
  const parts: string[] = [];
  const flush = async (): Promise<void> => {
    text += parts.join('');
    parts.length = 0;
  };
  const handle = await open(path, 'w');
  try {
    while (size < mib * MiB) {
      const one = cycle(cycles);
      cycles += 1;
      size += Buffer.byteLength(one);
      parts.push(one);
      if (parts.length === 1_000) {
        await flush();
        await handle.write(text);
        text = '';
      }
    }
    await flush();
    await handle.write(text);
  } finally {
    await handle.close();
  }
  return cycles;
}

const cpuMs = (before: NodeJS.CpuUsage): number => {
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1_000;
};
const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const round = (value: number): number => Math.round(value * 10) / 10;

const PACK = 40;
let bytesRead = 0;
const nowCpu = (before: NodeJS.CpuUsage): number => cpuMs(before);

/** The cost of ONE read of Context or Pack for a pack of 40 running ferrets, each with its own 1 MiB transcript: unchanged, a 304, one moved. */
async function measure(page: 'context' | 'pack'): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'reads-cost-'));
  const files = new Map<string, string>();
  const fake = new FakeFerrets();
  const lead = ferretId('lead');
  const names = ['lead', ...Array.from({ length: PACK - 1 }, (_, n) => `helper-${String(n)}`)];
  const cycles = new Map<string, number>();
  for (const name of names) {
    const path = join(root, `${name}.jsonl`);
    files.set(name, path);
    cycles.set(name, await writeTranscript(path, Number(process.env.FY_MIB ?? 1)));
    fake.add({
      id: ferretId(name),
      ...(name === 'lead' ? {} : { parent: lead }),
      harness: 'claude-code',
      state: 'working',
      login: 'work',
      createdAt: stamp(0),
    });
  }
  const opened = new Map<string, ReturnType<typeof open>>();
  const handleOf = async (ferret: string): Promise<HarnessTranscriptBytes> => {
    const path = files.get(ferret) as string;
    const pending = opened.get(path) ?? open(path, 'r');
    opened.set(path, pending);
    const fd = await pending;
    const info = await stat(path);
    return {
      file: `invented-${ferret}`,
      format: 'claude',
      size: info.size,
      mtimeMs: info.mtimeMs,
      spendFromOffset: 0,
      ownerCreatedAt: stamp(0),
      read: async (from, length) => {
        const buffer = new Uint8Array(length);
        const result = await fd.read(buffer, 0, length, from);
        bytesRead += result.bytesRead;
        return buffer.subarray(0, result.bytesRead);
      },
      stat: async () => {
        const now = await stat(path);
        return { size: now.size, mtimeMs: now.mtimeMs };
      },
      close: async () => undefined,
    };
  };
  const ferrets = Object.assign(fake, {
    harness: async (ferret: string) => ({ transcriptBytes: async () => await handleOf(ferret) }) as never,
  });
  const h = await testHost({
    plugins: [conversation, usage],
    clock: {
      ...fixedClock(stamp(0)),
      nowMs: () => Date.now(),
      sleep: async () => await new Promise<void>(resolve => setImmediate(resolve)),
    },
    fakes: {
      ferrets,
      logins: fakeLogins([sampleLogin('work')]),
      vault: new FakeVault(),
      asks: new StubAsksV2(),
      mailbox: new FakeMailbox(),
    },
  });
  const path = page === 'context' ? '/v1/ferrets/lead/context' : '/v1/ferrets/lead/time/pack';
  const get = async (headers: Record<string, string> = {}) => await h.request('GET', path, { headers });
  const timed = async (
    headers: Record<string, string> = {},
  ): Promise<{ cpu: number; wall: number; status: number }> => {
    const before = process.cpuUsage();
    const wall = performance.now();
    const response = await get(headers);
    return { cpu: nowCpu(before), wall: performance.now() - wall, status: response.status };
  };
  try {
    let last = '';
    for (let rounds = 0, steady = 0; steady < 2 && rounds < 8; rounds += 1) {
      const body = JSON.stringify((await get()).json());
      steady = body === last ? steady + 1 : 0;
      last = body;
    }
    let calm = 0;
    const t0 = performance.now();
    while (calm < 6 && performance.now() - t0 < 120_000) {
      const b = process.cpuUsage();
      await new Promise(r => setTimeout(r, 500));
      calm = cpuMs(b) < 25 ? calm + 1 : 0;
    }
    const N = Number(process.env.FY_READS ?? 30);
    const idle: { cpu: number; wall: number }[] = [];
    bytesRead = 0;
    for (let n = 0; n < N; n += 1) idle.push(await timed());
    console.log(
      `BYTES ${page} cycles/file ${cycles.get('lead')} requests/file ${(cycles.get('lead') ?? 0) * 2} transcript bytes read per unchanged poll ${Math.round(bytesRead / N)}`,
    );
    bytesRead = 0;
    const first = await get();
    const etag = first.headers.get('etag');
    const held: { cpu: number; wall: number; status: number }[] = [];
    if (etag !== undefined) for (let n = 0; n < N; n += 1) held.push(await timed({ 'if-none-match': etag }));
    const moved: { cpu: number; wall: number }[] = [];
    const movers = names.slice(1);
    for (let n = 0; n < 8; n += 1) {
      const name = movers[n % movers.length] as string;
      const next = (cycles.get(name) as number) + 1;
      cycles.set(name, next);
      await appendFile(files.get(name) as string, cycle(next));
      moved.push(await timed());
    }
    console.log(`BYTES ${page} per poll with one moved ${Math.round(bytesRead / 8)}`);
    const med = (rows: readonly { cpu: number; wall: number }[], key: 'cpu' | 'wall'): number =>
      round(median(rows.map(row => row[key])));
    console.log(
      `MEASURE ${page} nothing-changed cpu ${med(idle, 'cpu')} wall ${med(idle, 'wall')} | 304 ${
        etag === undefined ? 'no tag' : `cpu ${med(held, 'cpu')} wall ${med(held, 'wall')} status ${held[0]?.status}`
      } | one-moved cpu ${med(moved, 'cpu')} wall ${med(moved, 'wall')}`,
    );
    if (process.env.FY_PROFILE === '1') {
      const { profile } = await import('bun:jsc');
      const got = await profile(async () => {
        for (let n = 0; n < 60; n += 1) await get();
      }, 500);
      console.log(
        `PROF ${page} ` +
          String((got as { functions: string }).functions)
            .split('\n')
            .slice(0, 30)
            .join('\nPROF '),
      );
    }
  } finally {
    await h.stop();
    for (const pending of opened.values()) await (await pending).close();
    await rm(root, { recursive: true, force: true });
  }
}

test('what one read of Context and of Pack costs, for 40 running ferrets', async () => {
  for (const page of (process.env.FY_PAGE ?? 'context,pack').split(',') as ('context' | 'pack')[]) await measure(page);
  expect(true).toBe(true);
}, 3_000_000);

test('weight of one long fold, and how many of 40 the cache keeps', async () => {
  const { MemoryFoldCache, estimatedFoldBytes, FOLD_CACHE_LIMITS } = await import(
    '../../../daemon/lib/context/fold-cache.ts'
  );
  const { FoldReads } = await import('../../../daemon/lib/context/fold-reads.ts');
  const { CATALOG, call, message, result, usage, T0 } = await import('../../support/context-fixtures.ts');
  const requests = Number(process.env.FY_REQUESTS ?? 900);
  const pages: unknown[][] = [];
  for (let n = 0; n < requests / 2; n += 1) {
    const s = n * 40;
    pages.push([
      message(s, 'user', 400),
      call(s + 1, `c-${String(n)}`, 'Read', `/src/file-${String(n % 300)}.ts`, 80, `key-${String(n)}`),
      result(s + 3, `c-${String(n)}`, 4_000),
      usage(s + 5, { messageId: `a-${String(n)}`, model: n % 2 === 0 ? 'sonnet-x' : 'opus-x' }),
      usage(s + 20, { messageId: `b-${String(n)}`, model: 'sonnet-x' }),
    ]);
  }
  const store = new MemoryFoldCache();
  const events = async (_ferret: unknown, options: { from?: number; validateOnly?: boolean }) => {
    const from = options.from ?? 0;
    const page = pages[Math.floor(from / 100)];
    const end = options.validateOnly === true || page === undefined ? from : from + 100;
    return {
      ok: true as const,
      value: {
        v: 1,
        spendFromOffset: 0,
        file: 'f',
        checkpoint: 'c',
        from,
        end,
        size: pages.length * 100,
        events: end === from ? [] : page,
      },
    };
  };
  const reads = new FoldReads({
    events: events as never,
    store,
    nowMs: () => T0,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  const budget = { bytes: 1e12, deadline: Number.POSITIVE_INFINITY };
  const one = await reads.read('x' as never, CATALOG, false, budget);
  const fold = await store.read('x');
  const weight = fold === undefined ? -1 : estimatedFoldBytes(fold);
  const snapshotWeight = 4 * JSON.stringify(one.fold).length;
  let kept = 0;
  const probe = new MemoryFoldCache();
  for (let n = 0; n < PACK; n += 1) {
    const r = new FoldReads({
      events: events as never,
      store: probe,
      nowMs: () => T0,
      yieldToLoop: async () => undefined,
      pageBytes: 100,
    });
    await r.read(`f${String(n)}` as never, CATALOG, false, budget);
  }
  for (let n = 0; n < PACK; n += 1) if ((await probe.read(`f${String(n)}`)) !== undefined) kept += 1;
  console.log(
    `WEIGHT requests ${requests} status ${one.status} fold ${weight} snapshot ${snapshotWeight} limit perFold ${FOLD_CACHE_LIMITS.perFold} total ${FOLD_CACHE_LIMITS.bytes} kept ${kept} of ${PACK} (folds only; snapshots counted in the same bytes: ${kept} x ${weight} + snapshots)`,
  );
  expect(true).toBe(true);
}, 600_000);
