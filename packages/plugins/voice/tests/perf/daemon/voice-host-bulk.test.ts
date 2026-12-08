import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, rm, stat, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixedClock } from '@ferretry/kernel/testing';
import { FileProofs } from '../../../daemon/adapters/file-proofs.ts';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import { BULK_CHUNK_BYTES } from '../../../daemon/lib/host/protocol.ts';
import type { MemoRow } from '../../../daemon/lib/native/memo.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

/**
 * THE PERF RIG OF THE VOICE HOST'S BULK LANE (V-1 acceptance): a real child process running the real `voice-host.ts`.
 * While a 700 MB-class file is hashed and a 256 MB download is written IN THE HOST, this process's event loop lag MAX stays
 * at or under 50 ms (and no tick is blocked for more than 250 ms; p99 is printed but is not the gate, a single stall hides in it), its RSS stays within 50 MB, and a real-time call to another engine of the same host is answered on time.
 * It is a budget, so it runs in the perf tier alone in one process (`scripts/ci/test.sh perf`); the correctness of the lane
 * is `tests/unit/daemon/voice-host-bulk.test.ts`.
 */
const spawns = processSpawn();
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
afterAll(() => {
  for (const pid of spawns.pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
});

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'voice-host-perf-'));
  await mkdir(join(root, 'speech'), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const realHost = (clock = fixedClock()) => new VoiceHost({ spawn: spawns, clock, command: voiceHostCommand() });
const MIB = 1024 * 1024;

/** The SHA-256 of a file, by the system's own tool (this process must not hash it: that is what is being measured). */
async function sha256sum(path: string): Promise<string> {
  const run = Bun.spawn(['sha256sum', path], { stdout: 'pipe' });
  return ((await new Response(run.stdout).text()).split(' ')[0] ?? '').trim();
}

/** `size` bytes of chunks the way a download arrives, never held: a repeating block, and the digest it adds up to. */
function stream(size: number, block = new Uint8Array(BULK_CHUNK_BYTES * 4).map((_, at) => (at * 31) % 251)) {
  const hash = createHash('sha256');
  for (let sent = 0; sent < size; sent += block.byteLength)
    hash.update(block.subarray(0, Math.min(block.byteLength, size - sent)));
  return {
    sha256: hash.digest('hex'),
    chunks: (async function* () {
      for (let sent = 0; sent < size; sent += block.byteLength)
        yield block.slice(0, Math.min(block.byteLength, size - sent));
    })(),
  };
}

describe('the bulk lane of the real host, under load', () => {
  test('a 700 MB-class file is hashed and then written without this process moving: loop lag max <= 50 ms and longest blocked tick <= 250 ms, RSS within 50 MB, a real-time call on another engine answered on time', async () => {
    const SIZE = 700 * MIB;
    const path = join(root, 'speech/encoder');
    await (async () => {
      const handle = await open(path, 'w');
      await handle.close();
      await truncate(path, SIZE); // a sparse file: reading it costs the host its hash, not the disk
    })();
    const expected = await sha256sum(path);
    const host = realHost(fixedClock());
    // A real-time engine in the same host, warmed so its worker is up before the measurement.
    const engine = host.channel<{ kind: string; addon?: string }, { ok: true }>('speech', 'speech engine');
    const probe = async (): Promise<number> => {
      const began = performance.now();
      await engine.call({ kind: 'probe', addon: '/nonexistent/sherpa-onnx.node' }).catch(() => undefined);
      return performance.now() - began;
    };
    await probe();
    const proofs = new FileProofs({
      bulk: host.bulk,
      store: { read: async () => [] as readonly MemoRow[], write: async () => undefined },
      identity: async () => undefined,
      nowMs: () => Date.now(),
      sleep: async () => undefined,
    });

    // The digest of what will be sent is worked out BEFORE the measurement (hashing it here would be this process's own lag).
    const written = stream(256 * MIB);
    const lags: number[] = [];
    const calls: number[] = [];
    let last = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      lags.push(Math.max(0, now - last - 5));
      last = now;
    }, 5);
    const rssBefore = process.memoryUsage().rss;
    let running = true;
    const caller = (async () => {
      while (running) {
        calls.push(await probe());
        await Bun.sleep(20);
      }
    })();
    const began = performance.now();
    // Hashing 700 MB in the host's bulk lane …
    expect(await proofs.verify(root, 'speech/encoder', { bytes: SIZE, sha256: expected })).toBe(true);
    // … and writing a download of the same class, chunk by chunk, through the pipe.
    await host.bulk.put({ dir: root, name: 'speech/copy', bytes: 256 * MIB, sha256: written.sha256 }, written.chunks);
    running = false;
    await caller;
    clearInterval(ticker);
    const rssAfter = process.memoryUsage().rss;
    const elapsed = performance.now() - began;

    lags.sort((a, b) => a - b);
    calls.sort((a, b) => a - b);
    const p99 = lags[Math.floor(lags.length * 0.99)] ?? 0;
    const max = lags.at(-1) ?? 0;
    // The longest blocked tick: the longest the loop went without running its 5 ms timer (the lag plus the tick itself).
    const longestTick = max + 5;
    console.log(
      JSON.stringify({
        rig: 'voice-host-bulk',
        elapsedMs: Math.round(elapsed),
        ticks: lags.length,
        lagP99Ms: Math.round(p99 * 10) / 10,
        lagMaxMs: Math.round(max * 10) / 10,
        longestBlockedTickMs: Math.round(longestTick * 10) / 10,
        callsMade: calls.length,
        callMaxMs: Math.round(calls.at(-1) ?? 0),
        rssDeltaMb: Math.round((rssAfter - rssBefore) / MIB),
      }),
    );
    expect(lags.length).toBeGreaterThan(20);
    // The gate is the MAX and the longest blocked tick, not p99: one long stall is a single sample, so p99 can read 0 while the loop
    // was stuck for most of a second (V-8's rig finding). p99 is printed for the record.
    expect(max).toBeLessThanOrEqual(50);
    expect(longestTick).toBeLessThanOrEqual(250);
    expect(Math.abs(rssAfter - rssBefore)).toBeLessThanOrEqual(50 * MIB);
    expect(calls.length).toBeGreaterThan(3);
    // A real-time call is never made to wait behind the bulk work (a generous bound: the box is shared, the calls are tiny).
    expect(calls.at(-1) ?? 0).toBeLessThan(2_000);
    expect((await stat(join(root, 'speech/copy'))).size).toBe(256 * MIB);
    await host.terminate();
  }, 300_000);
});
