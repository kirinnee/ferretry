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
import { samplingProfilerStackTraces, startSamplingProfiler } from 'bun:jsc';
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

/** The most frequent frames of a sampling profile: the function a sample stopped in (self) and every function on its stack (total). */
function topFrames(raw: unknown): {
  self: [string, number][];
  total: [string, number][];
  samples: number;
  shape: string;
} {
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const record = parsed as { traces?: unknown[]; stackTraces?: unknown[] };
  const traces = (Array.isArray(parsed) ? parsed : (record.traces ?? record.stackTraces ?? [])) as {
    frames?: unknown[];
    stackFrames?: unknown[];
  }[];
  const self = new Map<string, number>();
  const total = new Map<string, number>();
  const label = (frame: unknown): string => {
    const f = frame as { name?: string; function?: string; url?: string; sourceURL?: string; line?: number };
    const where = String(f.url ?? f.sourceURL ?? '').replace(/^.*\/(packages|node_modules)\//u, '$1/');
    return `${String(f.name ?? f.function ?? '(anonymous)')} ${where}:${String(f.line ?? '')}`.slice(0, 140);
  };
  for (const trace of traces) {
    const frames = (trace.frames ?? trace.stackFrames ?? []).map(label);
    const [first] = frames;
    if (first !== undefined) self.set(first, (self.get(first) ?? 0) + 1);
    for (const frame of new Set(frames)) total.set(frame, (total.get(frame) ?? 0) + 1);
  }
  const top = (map: Map<string, number>): [string, number][] =>
    [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
  return {
    self: top(self),
    total: top(total),
    samples: traces.length,
    shape: typeof raw === 'string' ? raw.slice(0, 400) : Object.keys(record).join(','),
  };
}

const cpuMs = (before: NodeJS.CpuUsage): number => {
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1_000;
};
const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const round = (value: number): number => Math.round(value * 10) / 10;

interface Page {
  readonly name: string;
  readonly path: string;
  readonly query?: Record<string, string>;
}

async function measure(mib: number): Promise<unknown> {
  const root = await mkdtemp(join(tmpdir(), 'page-cost-'));
  const bigPath = join(root, 'big.jsonl');
  const smallPath = join(root, 'small.jsonl');
  const bigCycles = await writeTranscript(bigPath, mib);
  const smallCycles = await writeTranscript(smallPath, 1);
  const fake = new FakeFerrets();
  const lead = ferretId('lead');
  fake.add({ id: lead, harness: 'claude-code', state: 'working', login: 'work', createdAt: stamp(0) });
  // A pack of 40: the lead and 39 helpers. Another 20 running ferrets and 500 ended make the Insights fleet.
  for (let n = 0; n < 39; n += 1)
    fake.add({
      id: ferretId(`helper-${String(n)}`),
      parent: lead,
      harness: 'claude-code',
      state: 'working',
      login: 'work',
      createdAt: stamp(0),
    });
  for (let n = 0; n < 20; n += 1)
    fake.add({
      id: ferretId(`other-${String(n)}`),
      harness: 'claude-code',
      state: 'working',
      login: 'work',
      createdAt: stamp(0),
    });
  for (let n = 0; n < 500; n += 1)
    fake.add({
      id: ferretId(`end-${String(n)}`),
      harness: 'claude-code',
      state: 'stopped',
      login: 'work',
      createdAt: stamp(0),
    });
  // One handle per file, opened once even when two reads ask at the same moment (a promise is kept, not the handle).
  const opened = new Map<string, ReturnType<typeof open>>();
  const handleOf = async (ferret: string): Promise<HarnessTranscriptBytes> => {
    const path = ferret === 'lead' ? bigPath : smallPath;
    const pending = opened.get(path) ?? open(path, 'r');
    opened.set(path, pending);
    const fd = await pending;
    const info = await stat(path);
    return {
      file: `invented-${ferret === 'lead' ? 'big' : 'small'}`,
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
  const only = process.env.FY_PAGES?.split(',');
  const all: Page[] = [
    { name: 'time', path: '/v1/ferrets/lead/time' },
    { name: 'pack', path: '/v1/ferrets/lead/time/pack' },
    { name: 'context', path: '/v1/ferrets/lead/context' },
    { name: 'calls', path: '/v1/ferrets/lead/time/calls' },
    { name: 'insights', path: '/v1/usage/insights', query: { q: 'sum(cost_usd) by (day)', running: 'true' } },
    { name: 'usage', path: '/v1/usage' },
  ];
  const pages = only === undefined ? all : all.filter(page => only.includes(page.name));
  // FY_PAGES_PROFILE=1: a short cold start and many unchanged reads, so a CPU profile shows the steady state.
  const profiling = process.env.FY_PAGES_PROFILE === '1';
  const read = async (page: Page): Promise<string> => {
    const response = await h.request('GET', page.path, page.query === undefined ? {} : { query: page.query });
    return JSON.stringify(response.json());
  };
  const result: Record<string, unknown> = {};
  try {
    for (let pass = 0; pass < 4; pass += 1) await h.runJob('usage-ingest');
    // The cost route fills the cache the Insights running rows peek at, as the page's own beside-read does.
    for (let tries = 0; tries < 400; tries += 1) {
      const cost = (await h.request('GET', '/v1/usage/cost')).json<{ coverage: { pending: number } }>();
      if (cost.coverage.pending === 0) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    for (const page of pages) {
      // cold: until the answer stops changing for two reads in a row.
      const coldStart = process.cpuUsage();
      const wall = performance.now();
      let last = '';
      let steady = 0;
      let rounds = 0;
      while (steady < 2 && rounds < (profiling ? 6 : 120)) {
        const body = await read(page);
        steady = body === last ? steady + 1 : 0;
        last = body;
        rounds += 1;
      }
      const coldMs = cpuMs(coldStart);
      const coldWallMs = performance.now() - wall;
      // unchanged: five reads with nothing written.
      const idle: number[] = [];
      if (profiling) startSamplingProfiler();
      for (let n = 0; n < (profiling ? 150 : 5); n += 1) {
        const before = process.cpuUsage();
        await read(page);
        idle.push(cpuMs(before));
      }
      if (profiling)
        console.log(`page-profile ${page.name} ${JSON.stringify(topFrames(samplingProfilerStackTraces()))}`);
      // update: append a few records, then read until the answer shows them.
      const before = process.cpuUsage();
      await appendFile(bigPath, cycle(bigCycles) + cycle(bigCycles + 1));
      await appendFile(smallPath, cycle(smallCycles) + cycle(smallCycles + 1));
      let body = last;
      let changed = false;
      let tries = 0;
      while (!changed && tries < 10) {
        body = await read(page);
        changed = body !== last;
        tries += 1;
      }
      const updateMs = cpuMs(before);
      result[page.name] = {
        coldCpuMs: round(coldMs),
        coldWallMs: round(coldWallMs),
        coldRounds: rounds,
        unchangedCpuMs: round(median(idle)),
        updateCpuMs: round(updateMs),
        updateShowedChange: changed,
        updateReads: tries,
        answerBytes: body.length,
      };
      // Put the files back to the sizes the next page expects: nothing to undo, the appended records stay (they are small).
    }
  } finally {
    await h.stop();
    for (const pending of opened.values()) await (await pending).close();
    await rm(root, { recursive: true, force: true });
  }
  return { transcriptMiB: mib, cycles: bigCycles, pages: result };
}

test('what one read of each usage page costs the daemon, for a 1 MB and a large conversation', async () => {
  const small = await measure(1);
  console.log(`page-read-cost ${JSON.stringify({ size: 'small', ...(small as object) })}`);
  const runs = [small];
  if (process.env.FY_PAGES_SMALL_ONLY !== '1') {
    const large = await measure(Number(process.env.FY_PAGES_MIB ?? 200));
    console.log(`page-read-cost ${JSON.stringify({ size: 'large', ...(large as object) })}`);
    runs.push(large);
  }
  const expected = process.env.FY_PAGES?.split(',').length ?? 6;
  for (const run of runs) expect(Object.keys((run as { pages: object }).pages)).toHaveLength(expected);
}, 3_000_000);
