import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, rm, stat, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixedClock } from '@ferretry/kernel/testing';
import { callProblems, holdProblems, P90_CALLS } from '@ferretry/std/testing/gaps';
import { FileProofs } from '../../../daemon/adapters/file-proofs.ts';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import { BULK_CHUNK_BYTES } from '../../../daemon/lib/host/protocol.ts';
import type { MemoRow } from '../../../daemon/lib/native/memo.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

/**
 * THE PERF RIG OF THE VOICE HOST'S BULK LANE (V-1 acceptance): a real child process running the real `voice-host.ts`.
 * While a 700 MB-class file is hashed and a 256 MB download is written IN THE HOST, this process's event loop lag and
 * blocked ticks meet their 50 ms and 250 ms budgets through the shared p90/stall verdict. Its PEAK RSS over the run stays within 50 MB of where it began (sampled on every tick, as the state-upgrade rig does: a before/after point sample swung from -163 to +137 MiB between identical runs, which is when the collector ran, not what the lane held),
 * and real-time calls to another engine of the same host meet their 2,000 ms budget. p99 is reported only.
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

/** `size` bytes of chunks the way a download arrives, never held: views of ONE repeating block (the rig must not allocate a chunk per yield: that garbage is its own RSS, not the lane's), and the digest it adds up to. */
function stream(size: number) {
  // One byte more than is ever yielded: a chunk that is the whole of its buffer is let go by the lane, and this one is used again.
  const block = new Uint8Array(BULK_CHUNK_BYTES * 4 + 1).map((_, at) => (at * 31) % 251).subarray(1);
  const hash = createHash('sha256');
  for (let sent = 0; sent < size; sent += block.byteLength)
    hash.update(block.subarray(0, Math.min(block.byteLength, size - sent)));
  return {
    sha256: hash.digest('hex'),
    chunks: (async function* () {
      for (let sent = 0; sent < size; sent += block.byteLength)
        yield block.subarray(0, Math.min(block.byteLength, size - sent)); // a view of the one block: no allocation per chunk
    })(),
  };
}

describe('the bulk lane of the real host, under load', () => {
  test('a 700 MB-class file is hashed and then written: loop lag p90 <= 50 ms and blocked tick p90 <= 250 ms, RSS within 50 MB, real-time calls answered on time', async () => {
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
    const rssBefore = process.memoryUsage().rss;
    let rssPeak = rssBefore;
    const ticker = setInterval(() => {
      const now = performance.now();
      lags.push(Math.max(0, now - last - 5));
      last = now;
      rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
    }, 5);
    let running = true;
    const caller = (async () => {
      while (running || calls.length < P90_CALLS) {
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
    rssPeak = Math.max(rssPeak, process.memoryUsage().rss);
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
        rssPeakDeltaMb: Math.round((rssPeak - rssBefore) / MIB),
      }),
    );
    expect(lags.length).toBeGreaterThan(20);
    // Each existing budget uses the shared p90/stall verdict; maxima remain in the report.
    expect(holdProblems(lags, 50)).toEqual([]);
    expect(
      holdProblems(
        lags.map(lag => lag + 5),
        250,
      ),
    ).toEqual([]);
    expect(rssPeak - rssBefore).toBeLessThanOrEqual(50 * MIB);
    expect(calls.length).toBeGreaterThan(3);
    // A real-time call is never made to wait behind the bulk work (a generous bound: the box is shared, the calls are tiny).
    expect(callProblems(calls, 2_000)).toEqual([]);
    expect((await stat(join(root, 'speech/copy'))).size).toBe(256 * MIB);
    await host.terminate();
  }, 300_000);
});
