/**
 * CORE-4c-3: a real-disk Codex rollout world for the masking and follow tests (integration and perf tiers share it). The
 * scope is a stand-in with the Vault's shape: its sync `text` costs 1 ms per 8 KiB (about the 98-152 ms per MiB CORE-4b
 * measured on a flood) and holds the thread for all of it; its `textAsync` pays the same cost in 64 KiB slices with the
 * event loop handed a turn between them.
 */
import { expect } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchSpec, TranscriptEntry } from '@ferretry/core-ferrets/contract';
import type {
  FencedPath,
  FerretId,
  KernelPorts,
  RedactionScope,
  RootHandle,
  RootsPort,
} from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor, state } from '@ferretry/kernel/host';
import { instantFromEpochMs } from '@ferretry/std';
import { CODEX_ROLLOUTS } from '../../contract/index.ts';
import { CodexRollouts } from '../../daemon/adapters/rollouts.ts';

const parents: string[] = [];
/** Removes every folder a world made: call from `afterEach`. */
export const cleanup = async (): Promise<void> => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
};

export const SECRET = 'sk-ant-api03-PLANTED-0123456789abcdefghijklmnopqrstuvwxyz';
export const MASK = '*'.repeat(SECRET.length);
const SLICE = 64 * 1024;
export const F1 = 'f1' as FerretId;

export const line = (type: string, payload: unknown) =>
  `${JSON.stringify({ timestamp: '2026-10-20T09:00:00.000Z', type, payload })}\n`;
export const header = (id: string, home: string) =>
  line('session_meta', {
    id,
    cwd: '/work/project',
    runtime_workspace_roots: [`${home}/codex-correlation/unreachable`],
  });
export const said = (text: string) =>
  line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });

/** Busy for `ms` of this thread (what a synchronous scan of that much text costs). */
const hold = (ms: number): void => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    /* the cost of a scan */
  }
};

export interface Gauge {
  /** Texts over 64 KiB the SYNCHRONOUS `text` was asked for. */
  big: number;
  /** Texts the sliced `textAsync` was asked for. */
  sliced: number;
}

/** A scope shaped like the Vault's: the same answer by `text` and `textAsync`; only the thread is held differently. */
function scopeOf(gauge: Gauge, withAsync: boolean): RedactionScope {
  const mask = (text: string): string => text.split(SECRET).join(MASK);
  const scope = {
    text: (text: string) => {
      if (text.length > SLICE) gauge.big += 1;
      hold(text.length / 8192);
      return mask(text);
    },
    ...(withAsync
      ? {
          textAsync: async (text: string) => {
            gauge.sliced += 1;
            for (let at = 0; at < text.length; at += SLICE) {
              hold(Math.min(SLICE, text.length - at) / 8192);
              await Bun.sleep(0);
            }
            return mask(text);
          },
        }
      : {}),
  };
  return scope as unknown as RedactionScope;
}

export async function world(options: { async: boolean } = { async: true }) {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-codex-follow-'));
  parents.push(parent);
  const home = join(parent, 'fy');
  const agent = (ferret: string) => join(home, 'state', 'codex', 'agent-homes', ferret);
  await mkdir(join(agent('f1'), 'sessions'), { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => 'x'),
    { home, plugin: 'codex', worktrees: join(parent, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
    { hardLinkRoots: [] },
  );
  /** Bytes every `readBytes` handed back: what a poll really reads. */
  const counted = { bytes: 0 };
  const counting: RootsPort = {
    ...roots,
    root: (...args: Parameters<RootsPort['root']>) => {
      const handle = roots.root(...args);
      return new Proxy(handle, {
        get(target, name, receiver) {
          const value = Reflect.get(target, name, receiver) as unknown;
          if (name === 'readBytes' || name === 'readText')
            return async (...inner: unknown[]) => {
              const got = (await (value as (...rest: unknown[]) => Promise<Uint8Array | string>).apply(
                target,
                inner,
              )) as Uint8Array | string;
              counted.bytes += typeof got === 'string' ? Buffer.byteLength(got) : got.byteLength;
              return got;
            };
          return value;
        },
      }) as RootHandle;
    },
  } as RootsPort;
  const port = state.createStatePort({
    home,
    pluginId: 'codex',
    files: [CODEX_ROLLOUTS],
    fs: state.createNodeHostFs(),
  });
  const gauge: Gauge = { big: 0, sliced: 0 };
  let ms = 1_000_000;
  const kernel = {
    roots: counting,
    state: port,
    redaction: {
      read: async <T>(fn: (scope: RedactionScope) => T | Promise<T>) => await fn(scopeOf(gauge, options.async)),
    },
    clock: {
      after: () => () => undefined,
      now: () => instantFromEpochMs(ms),
      sleep: async () => {
        await new Promise(resolve => setTimeout(resolve, 1));
      },
    },
  } as unknown as KernelPorts;
  const rollouts = new CodexRollouts(kernel, async () => undefined);
  const specOf = (ferret: string): LaunchSpec =>
    ({ ferret: ferret as FerretId, home: agent(ferret) as FencedPath }) as LaunchSpec;
  const file = join(agent('f1'), 'sessions', 'rollout-a.jsonl');
  return { rollouts, specOf, agent, file, gauge, counted };
}

/** The main thread's longest hold while `work` runs, over 1 ms ticks. */
export async function maxGapOf(work: () => Promise<unknown>): Promise<{ maxGap: number; ticks: number }> {
  let last = performance.now();
  let maxGap = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    ticks += 1;
  }, 1);
  last = performance.now();
  await work();
  maxGap = Math.max(maxGap, performance.now() - last);
  clearInterval(timer);
  return { maxGap, ticks };
}

/** Collects what `follow` yields until `count` entries are in or the time is up. */
export function followed(rollouts: CodexRollouts, controller: AbortController) {
  const seen: TranscriptEntry[] = [];
  const done = (async () => {
    for await (const entry of rollouts.transcript.follow(F1, controller.signal)) seen.push(entry);
  })();
  const until = async (count: number, ms = 5000): Promise<void> => {
    const stop = performance.now() + ms;
    while (seen.length < count && performance.now() < stop) await Bun.sleep(2);
    expect(seen.length).toBeGreaterThanOrEqual(count);
  };
  return { seen, done, until };
}
