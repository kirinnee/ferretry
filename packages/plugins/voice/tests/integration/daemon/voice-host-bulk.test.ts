import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { StatePort } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import type { FileProofs } from '../../../daemon/adapters/file-proofs.ts';
import { StateEngineFiles } from '../../../daemon/adapters/state-engine-files.ts';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import { BULK_CHUNK_BYTES, PUT_WINDOW_CHUNKS } from '../../../daemon/lib/host/protocol.ts';
import { ChildStopped, madeRoom } from '../../../daemon/lib/native/stopped.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

/**
 * THE BULK LANE OF THE REAL VOICE HOST: a real child process running the real `voice-host.ts`, with the real `bulk.worker.ts`
 * on its own thread. What is proved: a big file is hashed and written in the host and never in this process, so this
 * process's event loop and memory do not move while it happens, a real-time call to another engine of the same host is still
 * answered on time, and a host killed outright ends every channel with a sentence while this process lives.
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
  root = await mkdtemp(join(tmpdir(), 'voice-host-bulk-'));
  await mkdir(join(root, 'speech'), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const realHost = (clock = fixedClock()) => new VoiceHost({ spawn: spawns, clock, command: voiceHostCommand() });
const MIB = 1024 * 1024;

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

describe('the bulk lane of the real host', () => {
  test('the refusal of a download comes through the files as it is said, and no host is started for it', async () => {
    let refuses = true;
    const host = new VoiceHost({
      spawn: spawns,
      clock: fixedClock(),
      command: voiceHostCommand(),
      mayDownload: async () => {
        if (refuses) throw new Error('Memory is short.');
      },
    });
    const files = new StateEngineFiles({} as StatePort, { diskFreeBytes: async () => 1 }, host.bulk, {} as FileProofs);
    await expect(files.mayFetch()).rejects.toThrow('Memory is short.');
    // Nor for the hash before a load: it is refused, which is not "this file is bad" (a bad one is deleted).
    await expect(host.bulk.hash({ dir: root, name: 'speech/model', bytes: 1, sha256: '' })).rejects.toThrow('short');
    refuses = false;
    expect(await files.mayFetch()).toBeUndefined();
    expect(host.pid).toBeUndefined();
    // Nobody to ask: nothing holds a download back.
    expect(await realHost().bulk.may()).toBeUndefined();
  });

  test('a download is written and proved in the host: the file is the pin, 0600, no part left', async () => {
    const host = realHost();
    const size = 3 * MIB + 123;
    const { sha256, chunks } = stream(size);
    await host.bulk.put({ dir: root, name: 'speech/model', bytes: size, sha256 }, chunks);
    expect((await stat(join(root, 'speech/model'))).size).toBe(size);
    expect(((await stat(join(root, 'speech/model'))).mode & 0o777).toString(8)).toBe('600');
    expect(await readdir(join(root, 'speech'))).toEqual(['model']);
    expect(await host.bulk.hash({ dir: root, name: 'speech/model', bytes: size, sha256 })).toMatchObject({
      matches: true,
    });
    await host.terminate();
  }, 60_000);

  test('a chunk gives its memory back as soon as the host has all of it, not when the collector comes', async () => {
    const host = realHost();
    const size = 8 * MIB;
    const { sha256, chunks } = stream(size);
    const seen: Uint8Array[] = [];
    let mostHeld = 0;
    const watched = (async function* () {
      for await (const chunk of chunks) {
        seen.push(chunk);
        yield chunk;
        mostHeld = Math.max(
          mostHeld,
          seen.reduce((sum, each) => sum + each.byteLength, 0),
        );
      }
    })();
    await host.bulk.put({ dir: root, name: 'speech/model', bytes: size, sha256 }, watched);
    expect((await stat(join(root, 'speech/model'))).size).toBe(size);
    expect(seen).toHaveLength(size / (4 * BULK_CHUNK_BYTES));
    expect(seen.map(chunk => chunk.byteLength)).toEqual(seen.map(() => 0));
    // While it runs: never more than the window and the chunks at its two ends.
    expect(mostHeld).toBeLessThanOrEqual((PUT_WINDOW_CHUNKS + 8) * BULK_CHUNK_BYTES);
    await host.terminate();
  }, 60_000);

  test('a chunk may be a Buffer, whole or a part of one, as zlib hands them out: the file is the pin', async () => {
    const host = realHost();
    const whole = new Uint8Array(3 * BULK_CHUNK_BYTES + 5).map((_, at) => (at * 11) % 249);
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const pin = { bytes: whole.byteLength, sha256: digest(whole) };
    const buffers = (async function* () {
      yield Buffer.from(whole.slice(0, 2 * BULK_CHUNK_BYTES).buffer);
      yield Buffer.from(whole.buffer, 2 * BULK_CHUNK_BYTES);
    })();
    await host.bulk.put({ dir: root, name: 'speech/buffers', ...pin }, buffers);
    expect(digest(await readFile(join(root, 'speech/buffers')))).toBe(pin.sha256);
    expect(digest(whole)).toBe(pin.sha256);
    await host.terminate();
  }, 60_000);

  test('chunks that share one buffer are left alone, and so is one the runtime cannot let go: the file is the pin all the same', async () => {
    const host = realHost();
    const whole = new Uint8Array(6 * BULK_CHUNK_BYTES).map((_, at) => (at * 7) % 253);
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const pin = { bytes: whole.byteLength, sha256: digest(whole) };
    const cut = (async function* () {
      for (let at = 0; at < 6; at += 2) yield whole.subarray(at * BULK_CHUNK_BYTES, (at + 2) * BULK_CHUNK_BYTES);
    })();
    await host.bulk.put({ dir: root, name: 'speech/shared', ...pin }, cut);
    expect(digest(whole)).toBe(pin.sha256);
    expect(digest(await readFile(join(root, 'speech/shared')))).toBe(pin.sha256);

    const stubborn = whole.slice();
    Object.defineProperty(stubborn.buffer, 'transfer', { value: undefined });
    const one = (async function* () {
      yield stubborn;
    })();
    await host.bulk.put({ dir: root, name: 'speech/stubborn', ...pin }, one);
    expect(digest(stubborn)).toBe(pin.sha256);
    expect(digest(await readFile(join(root, 'speech/stubborn')))).toBe(pin.sha256);
    await host.terminate();
  }, 60_000);

  test('a host that ends while a chunk is on its way: the download is said to be broken, the chunk still has its bytes, and the next try is whole', async () => {
    const host = realHost();
    const size = 2 * MIB;
    const { sha256, chunks } = stream(size);
    const sent: { chunk: Uint8Array; copy: Uint8Array }[] = [];
    const dying = (async function* () {
      for await (const chunk of chunks) {
        if (sent.length === 1) process.kill(spawns.pids.at(-1) ?? 0, 'SIGKILL');
        sent.push({ chunk, copy: chunk.slice() });
        yield chunk;
      }
    })();
    await expect(host.bulk.put({ dir: root, name: 'speech/model', bytes: size, sha256 }, dying)).rejects.toBeInstanceOf(
      ChildStopped,
    );
    expect(await stat(join(root, 'speech/model')).catch(() => 'not there')).toBe('not there');
    // The one that was on its way when the host ended was never let go.
    const late = sent.at(-1);
    expect(late?.chunk).toEqual(late?.copy as Uint8Array);
    const again = stream(size);
    await host.bulk.put({ dir: root, name: 'speech/model', bytes: size, sha256: again.sha256 }, again.chunks);
    expect((await stat(join(root, 'speech/model'))).size).toBe(size);
    await host.terminate();
  }, 60_000);

  test('a network that drops while chunks are on their way ends in its own error, and nothing is kept', async () => {
    const host = realHost();
    const { sha256, chunks } = stream(2 * MIB);
    const dropping = (async function* () {
      let count = 0;
      for await (const chunk of chunks) {
        yield chunk;
        count += 1;
        if (count === 4) throw new Error('the network dropped');
      }
    })();
    await expect(host.bulk.put({ dir: root, name: 'speech/model', bytes: 2 * MIB, sha256 }, dropping)).rejects.toThrow(
      /network dropped/u,
    );
    expect(await readdir(join(root, 'speech'))).toEqual([]);
    await host.terminate();
  }, 60_000);

  test('a download that is not the pin is refused and nothing is kept, and a stream that throws part way aborts the part', async () => {
    const host = realHost();
    const size = MIB;
    const { chunks } = stream(size);
    await expect(
      host.bulk.put({ dir: root, name: 'speech/model', bytes: size, sha256: 'a'.repeat(64) }, chunks),
    ).rejects.toThrow(/not the file this version expects/u);
    const failing = (async function* () {
      yield new Uint8Array(1000);
      throw new Error('the network dropped');
    })();
    await expect(
      host.bulk.put({ dir: root, name: 'speech/model', bytes: size, sha256: 'a'.repeat(64) }, failing),
    ).rejects.toThrow(/network dropped/u);
    expect(await readdir(join(root, 'speech'))).toEqual([]);
    await host.terminate();
  }, 60_000);

  test('a host killed outright (kill -9, what an out-of-memory kill is) ends every channel with a sentence; this process lives and the next use starts a new host', async () => {
    const host = realHost();
    const engine = host.channel<{ kind: string; addon?: string }, { ok: true }>('speech', 'speech engine');
    const reply = host.channel<{ kind: string; addon?: string }, { ok: true }>('reply', 'reply voice');
    await engine.call({ kind: 'probe', addon: '/nonexistent' }).catch(() => undefined);
    const stops: (string | undefined)[] = [];
    engine.onEnd(stopped => void stops.push(stopped));
    reply.onEnd(stopped => void stops.push(stopped));
    const pid = spawns.pids.at(-1) ?? 0;
    expect(alive(pid)).toBe(true);
    const waiting = reply.call({ kind: 'probe', addon: '/nonexistent' }).catch((error: unknown) => error);
    process.kill(pid, 'SIGKILL');
    const failure = (await waiting) as Error;
    expect(failure).toBeInstanceOf(ChildStopped);
    expect(failure.message).toBe('The reply voice stopped: it was ended by the system, probably for lack of memory.');
    expect(stops).toEqual([
      'it was ended by the system, probably for lack of memory',
      'it was ended by the system, probably for lack of memory',
    ]);
    await expect(engine.call({ kind: 'probe', addon: '/x' })).rejects.toBeInstanceOf(ChildStopped);
    const fresh = host.channel<{ kind: string; addon?: string }, { ok: true }>('speech', 'speech engine');
    await fresh.call({ kind: 'probe', addon: '/nonexistent' }).catch(() => undefined);
    expect(spawns.pids.at(-1)).not.toBe(pid);
    expect(alive(spawns.pids.at(-1) ?? 0)).toBe(true);
    await host.terminate();
    expect(await readFile('/proc/self/status', 'utf8')).toContain('Name');
  }, 60_000);
});

describe('an open download keeps the host alive (M3)', () => {
  /** A download whose network stalls after the first chunk until `release`, on a host that also has an engine open. */
  const stalledBeside = () => {
    const clock = fixedClock();
    const host = new VoiceHost({ spawn: spawns, clock, command: voiceHostCommand(), idleMs: 5_000 });
    const openEngine = async () => {
      const engine = host.channel<{ kind: string; addon?: string }, { ok: true }>('speech', 'speech engine');
      await engine.call({ kind: 'probe', addon: '/nonexistent' }).catch(() => undefined);
      return engine;
    };
    const { sha256, chunks } = stream(MIB);
    const gate = Promise.withResolvers<void>();
    const slow = (async function* () {
      let first = true;
      for await (const chunk of chunks) {
        yield chunk;
        if (first) await gate.promise;
        first = false;
      }
    })();
    const download = () => host.bulk.put({ dir: root, name: 'speech/model', bytes: MIB, sha256 }, slow);
    return { host, clock, openEngine, download, release: gate.resolve };
  };

  test('an Install’s proof that ends during a download: the host stays for the download, and ends with it at once', async () => {
    const { host, clock, openEngine, download, release } = stalledBeside();
    const proof = await openEngine();
    const pid = spawns.pids.at(-1) ?? 0;
    const done = download();
    await proof.terminate('tested');
    await clock.advance(20_000);
    expect(alive(pid)).toBe(true);
    release();
    await done;
    expect((await stat(join(root, 'speech/model'))).size).toBe(MIB);
    // No idle time runs: the clock stands still from here.
    for (let tries = 0; tries < 100 && alive(pid); tries += 1) await Bun.sleep(20);
    expect(alive(pid)).toBe(false);
    await host.terminate();
  }, 60_000);

  test('a call right behind that proof, with the download still open, waits for the program to go; beside an open engine it does not', async () => {
    const { host, openEngine, download, release } = stalledBeside();
    const [proof, other] = [await openEngine(), await openEngine()];
    const pid = spawns.pids.at(-1) ?? 0;
    const done = download();
    await proof.terminate('tested');
    await host.settled();
    await other.terminate('tested');
    let free = false;
    const settled = host.settled().then(() => {
      free = true;
    });
    await Bun.sleep(50);
    expect([free, alive(pid)]).toEqual([false, true]);
    release();
    await done;
    await settled;
    expect(alive(pid)).toBe(false);
    await openEngine();
    expect(spawns.pids.at(-1)).not.toBe(pid);
    await host.terminate();
  }, 60_000);

  test('a call opens its sound codec first: that waits too, so the used host is not kept by it, and codec and models share a new one', async () => {
    const { host, openEngine, download, release } = stalledBeside();
    const proof = await openEngine();
    const pid = spawns.pids.at(-1) ?? 0;
    const done = download();
    await proof.terminate('tested');
    const models = host.settled();
    const codec = openEngine();
    // One that is given up while it waits is never opened, and hears it.
    const given = host.channel('reply', 'reply voice');
    const heard: (string | undefined)[] = [];
    given.onEnd(reason => void heard.push(reason));
    const asked = given.call({ kind: 'probe' }).catch((error: unknown) => error);
    await given.terminate();
    expect(heard).toEqual([undefined]);
    await expect(given.call({ kind: 'probe' })).rejects.toBeInstanceOf(ChildStopped);
    await Bun.sleep(50);
    expect([alive(pid), spawns.pids.at(-1)]).toEqual([true, pid]);
    release();
    await done;
    expect(await models).toEqual({ downloading: false });
    expect(await asked).toBeInstanceOf(ChildStopped);
    expect(alive(pid)).toBe(false);
    await codec;
    const fresh = spawns.pids.at(-1);
    expect(fresh).not.toBe(pid);
    await openEngine();
    expect(spawns.pids.at(-1)).toBe(fresh);
    await host.terminate();
  }, 60_000);

  test('two pages that open a call in that time wait together, and neither opens the used host for the other', async () => {
    const { host, clock, openEngine, download, release } = stalledBeside();
    const proof = await openEngine();
    const pid = spawns.pids.at(-1) ?? 0;
    const done = download();
    await proof.terminate('tested');
    let opened = 0;
    const count = (): void => {
      opened += 1;
    };
    const one = openEngine().then(count);
    await clock.advance(6_000);
    const two = openEngine().then(count);
    await clock.advance(3_000);
    await Bun.sleep(50);
    expect(opened).toBe(0);
    // Ten seconds after the FIRST of them, not ten more for the second.
    await clock.advance(1_500);
    await Promise.all([one, two]);
    expect([opened, spawns.pids.at(-1)]).toEqual([2, pid]);
    release();
    await done;
    await host.terminate();
  }, 60_000);

  test('a download that outlasts that wait is said; the call behind it is not kept waiting for its end', async () => {
    const { host, clock, openEngine, download, release } = stalledBeside();
    const proof = await openEngine();
    const pid = spawns.pids.at(-1) ?? 0;
    const done = download();
    await proof.terminate('tested');
    const asked = host.settled();
    await clock.advance(10_500);
    expect(await asked).toEqual({ downloading: true });
    expect(alive(pid)).toBe(true);
    // Nobody waits a second time, and the reason stays the download, also once the call has opened something there.
    const codec = await openEngine();
    expect(await host.settled()).toEqual({ downloading: true });
    await codec.terminate('idle');
    release();
    await done;
    expect(await host.settled()).toEqual({ downloading: false });
    expect(alive(pid)).toBe(false);
    await host.terminate();
  }, 60_000);

  test('an engine opened during that download keeps the host, and what lets IT go decides', async () => {
    const { host, clock, openEngine, download, release } = stalledBeside();
    const proof = await openEngine();
    const pid = spawns.pids.at(-1) ?? 0;
    const done = download();
    await proof.terminate('tested');
    // It waits for the used host to go, and works in it only because the download outlasts the wait.
    const opening = openEngine();
    await clock.advance(10_500);
    const next = await opening;
    expect(spawns.pids.at(-1)).toBe(pid);
    release();
    await done;
    await next.terminate('install');
    await clock.advance(3_000);
    await openEngine();
    expect(alive(pid)).toBe(true);
    expect(spawns.pids.at(-1)).toBe(pid);
    await host.terminate();
  }, 60_000);

  test('the idle timer does not end the host while the daemon waits on the network between two chunks', async () => {
    const clock = fixedClock();
    const host = new VoiceHost({ spawn: spawns, clock, command: voiceHostCommand(), idleMs: 5_000 });
    const size = MIB;
    const { sha256, chunks } = stream(size);
    let release: () => void = () => undefined;
    const stalled = new Promise<void>(resolve => (release = resolve));
    const slow = (async function* () {
      let first = true;
      for await (const chunk of chunks) {
        yield chunk;
        if (first) {
          first = false;
          await stalled; // the network stalls: no call is in flight to the host now
        }
      }
    })();
    const done = host.bulk.put({ dir: root, name: 'speech/model', bytes: size, sha256 }, slow);
    await Bun.sleep(300);
    await clock.advance(20_000); // four idle periods
    release();
    await done;
    expect((await stat(join(root, 'speech/model'))).size).toBe(size);
    await host.terminate();
  }, 60_000);

  test('a download under way when the host makes room for the ferrets ends with that reason; one under a host that is ended otherwise does not', async () => {
    const made = stalledBeside();
    await made.openEngine();
    const cut = made.download().catch((error: unknown) => error);
    await Bun.sleep(300);
    const going = made.host.letGo(true);
    made.release();
    expect(madeRoom(await cut)).toBe(true);
    await going;
    await made.host.terminate();
    const other = stalledBeside();
    await other.openEngine();
    const stopped = other.download().catch((error: unknown) => error);
    await Bun.sleep(300);
    const ending = other.host.terminate();
    other.release();
    const why = await stopped;
    expect(why).toBeInstanceOf(ChildStopped);
    expect(madeRoom(why)).toBe(false);
    await ending;
  }, 60_000);
});

describe('a download is sent with a bounded window (backpressure)', () => {
  test('a chunk the host has not answered yet still has its bytes, and once it has it has none', async () => {
    const slowHost = fileURLToPath(new URL('../../support/daemon/slow-bulk-host.ts', import.meta.url));
    const host = new VoiceHost({
      spawn: spawns,
      clock: fixedClock(),
      command: { program: process.execPath, args: [slowHost, '1000', join(root, 'most-unanswered')] },
    });
    const first = new Uint8Array(BULK_CHUNK_BYTES);
    let unanswered = 0;
    const chunks = (async function* () {
      yield first;
      await Bun.sleep(50);
      unanswered = first.byteLength;
      yield new Uint8Array(BULK_CHUNK_BYTES);
    })();
    await host.bulk.put({ dir: root, name: 'speech/model', bytes: 2 * BULK_CHUNK_BYTES, sha256: 'x' }, chunks);
    expect([unanswered, first.byteLength]).toEqual([BULK_CHUNK_BYTES, 0]);
    await host.terminate();
  }, 60_000);

  test('a slow host is never given more than PUT_WINDOW_CHUNKS unanswered chunks, and the sender waits for its answers', async () => {
    const report = join(root, 'most-unanswered');
    const slowHost = fileURLToPath(new URL('../../support/daemon/slow-bulk-host.ts', import.meta.url));
    const host = new VoiceHost({
      spawn: spawns,
      clock: fixedClock(),
      command: { program: process.execPath, args: [slowHost, '10', report] },
    });
    const chunkCount = PUT_WINDOW_CHUNKS * 6;
    const block = new Uint8Array(BULK_CHUNK_BYTES);
    let pulled = 0;
    const chunks = (async function* () {
      for (let at = 0; at < chunkCount; at += 1) {
        pulled += 1;
        yield block.slice();
      }
    })();
    await host.bulk.put({ dir: root, name: 'speech/model', bytes: chunkCount * BULK_CHUNK_BYTES, sha256: 'x' }, chunks);
    const most = Number((await readFile(report, 'utf8')).trim());
    expect(pulled).toBe(chunkCount);
    // The host held several at once (the window is used) and never more than the window (the sender waited for answers).
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(PUT_WINDOW_CHUNKS);
    await host.terminate();
  }, 60_000);
});
