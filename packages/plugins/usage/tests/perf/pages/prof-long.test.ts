import { appendFile, copyFile, mkdtemp, open, rm, stat } from 'node:fs/promises';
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

/** FY_FERRETS long running ferrets (each its own file of FY_MIB), Pack read: unchanged, then one moved per look. */
test('pack of long ferrets: where the CPU goes', async () => {
  const count = Number(process.env.FY_FERRETS ?? 40);
  const root = await mkdtemp(join(tmpdir(), 'pack-long-'));
  const seed = join(root, 'seed.jsonl');
  const cycles = await writeTranscript(seed, Number(process.env.FY_MIB ?? 11.5));
  const paths = new Map<string, string>();
  const fake = new FakeFerrets();
  const lead = ferretId('lead');
  const ids = ['lead', ...Array.from({ length: count - 1 }, (_, n) => `helper-${String(n)}`)];
  for (const id of ids) {
    const path = join(root, `${id}.jsonl`);
    await copyFile(seed, path);
    paths.set(id, path);
    fake.add({
      id: ferretId(id),
      ...(id === 'lead' ? {} : { parent: lead }),
      harness: 'claude-code',
      state: process.env.FY_STOPPED === '1' ? 'stopped' : 'working',
      login: 'work',
      createdAt: stamp(0),
    });
  }
  const opened = new Map<string, ReturnType<typeof open>>();
  const handleOf = async (ferret: string): Promise<HarnessTranscriptBytes> => {
    const path = paths.get(ferret) as string;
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
  const path = '/v1/ferrets/lead/time/pack';
  const get = async (): Promise<{ text: string; ms: number }> => {
    const before = process.cpuUsage();
    const response = await h.request('GET', path, {});
    const ms = cpuMs(before);
    return { text: JSON.stringify(response.json()), ms };
  };
  try {
    for (let pass = 0; pass < 4; pass += 1) await h.runJob('usage-ingest');
    let last = '';
    let steady = 0;
    for (let rounds = 0; steady < 2 && rounds < 12; rounds += 1) {
      const body = (await get()).text;
      steady = body === last ? steady + 1 : 0;
      last = body;
    }
    const lanes = JSON.parse(last) as { lanes: { spans: unknown[]; status: string }[]; wallMs: number };
    console.log(
      'cycles per file',
      cycles,
      'lanes',
      lanes.lanes.length,
      'status',
      [...new Set(lanes.lanes.map(l => l.status))].join(','),
      'spans in a lane',
      lanes.lanes[1]?.spans.length,
      'answer KB',
      Math.round(last.length / 1024),
    );
    const quiet = async (): Promise<void> => {
      let calm = 0;
      const t0 = performance.now();
      while (calm < 6 && performance.now() - t0 < 120_000) {
        const b = process.cpuUsage();
        await new Promise(r => setTimeout(r, 500));
        calm = cpuMs(b) < 25 ? calm + 1 : 0;
      }
      console.log('quiet after ms', Math.round(performance.now() - t0), 'calm', calm);
    };
    await quiet();
    const N = Number(process.env.FY_READS ?? 60);
    const idle: number[] = [];
    for (let n = 0; n < N; n += 1) idle.push((await get()).ms);
    console.log(
      'PACKLONG unchanged: median cpu ms',
      round(median(idle)),
      'min',
      round(Math.min(...idle)),
      'max',
      round(Math.max(...idle)),
    );
    const moved: number[] = [];
    for (let n = 0; n < N; n += 1) {
      const id = ids[1 + (n % (ids.length - 1))] as string;
      await appendFile(paths.get(id) as string, cycle(cycles + n));
      moved.push((await get()).ms);
    }
    console.log(
      'PACKLONG one moved: median cpu ms',
      round(median(moved)),
      'min',
      round(Math.min(...moved)),
      'max',
      round(Math.max(...moved)),
    );
    if (process.env.FY_PROFILE === '1') {
      const real = { clone: globalThis.structuredClone, text: JSON.stringify, parse: JSON.parse };
      const sum = new Map<string, { n: number; ms: number }>();
      const site = (): string =>
        (new Error().stack ?? '')
          .split('\n')
          .filter(l => /packages\//.test(l))
          .slice(0, 2)
          .map(l => l.replace(/^.*?at /, '').replace(/\(?\/.*?packages\//, '('))
          .join(' < ');
      const timed =
        (name: string, fn: (...a: never[]) => unknown) =>
        (...a: never[]) => {
          const at = performance.now();
          const out = fn(...a);
          const ms = performance.now() - at;
          const k = `${name} @ ${site()}`;
          const row = sum.get(k) ?? { n: 0, ms: 0 };
          row.n += 1;
          row.ms += ms;
          sum.set(k, row);
          return out;
        };
      globalThis.structuredClone = timed('clone', real.clone as never) as never;
      JSON.stringify = timed('stringify', real.text as never) as never;
      JSON.parse = timed('parse', real.parse as never) as never;
      const M = 20;
      for (let n = 0; n < M; n += 1) await h.request('GET', path, {});
      globalThis.structuredClone = real.clone;
      JSON.stringify = real.text;
      JSON.parse = real.parse;
      for (const [k, v] of [...sum].sort((a, b) => b[1].ms - a[1].ms).slice(0, 10))
        console.log('SITE', round(v.ms / M), 'ms', round(v.n / M), 'calls |', k);
      const { profile } = await import('bun:jsc');
      const got = await profile(async () => {
        for (let n = 0; n < 60; n += 1) await h.request('GET', path, {});
      }, 500);
      console.log(
        `PROF ${String((got as { functions: string }).functions)
          .split('\n')
          .slice(0, 30)
          .join('\nPROF ')}`,
      );
    }
    expect(last.length).toBeGreaterThan(0);
  } finally {
    await h.stop();
    for (const pending of opened.values()) await (await pending).close();
    await rm(root, { recursive: true, force: true });
  }
}, 3_000_000);
