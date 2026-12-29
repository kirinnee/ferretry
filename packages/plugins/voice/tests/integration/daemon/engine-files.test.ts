/**
 * THE ENGINE'S FILES ON DISK, wired as the daemon wires them: the kernel's REAL state port over a temp folder, the REAL voice
 * host (a child process running `voice-host.ts` and its bulk worker) behind `host.bulk`, and the real memo, proofs and files
 * adapters on top. Only the two ports at the machine's edge are stand-ins (the clock, and the disk-free question).
 * What is proved: a download is hashed and written in the host and proved against its pin, a file that is not the pin is
 * thrown away, a proved file is not hashed again (also after a restart), a file that changed, was replaced or is a link is
 * never believed, and every way a download can fail says so in words.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostFactsPort } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  MODELS_STATE,
  REPLY_PACE_STATE,
  REPLY_SPEND_STATE,
  VERIFIED_STATE,
  VoiceEngineError,
} from '../../../contract/index.ts';
import { FileProofs, type FileIdentity, identityOfEtag, SETTLE_WAIT_MS } from '../../../daemon/adapters/file-proofs.ts';
import { StateEngineFiles } from '../../../daemon/adapters/state-engine-files.ts';
import { StateReplyPace } from '../../../daemon/adapters/state-reply-pace.ts';
import { StateReplySpend } from '../../../daemon/adapters/state-reply-spend.ts';
import { StateVerifiedMemo } from '../../../daemon/adapters/state-verified-memo.ts';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import { ENGINE_DIR, type EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { BULK_CHUNK_BYTES } from '../../../daemon/lib/host/protocol.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import manifest from '../../../manifest.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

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

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const chunksOf = (...parts: Uint8Array[]): AsyncIterable<Uint8Array> =>
  (async function* () {
    // A copy each: a yielded chunk is the lane's, and these tests use their bytes again.
    for (const part of parts) yield part.slice();
  })();

const BODY = text('the pinned bytes of a model, long enough to be a file');
const file = (role: string, body: Uint8Array = BODY): EngineFile => ({
  role,
  label: `The ${role}`,
  url: `https://example.test/${role}`,
  bytes: body.byteLength,
  sha256: sha(body),
});
const ENCODER = file('encoder');

const homes: string[] = [];
const hosts: VoiceHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.terminate();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** The daemon's wiring of these adapters: one state port, one host, one proof memo shared by every engine's files. */
async function machine(
  over: { diskFree?: HostFactsPort['diskFreeBytes']; clock?: ReturnType<typeof fixedClock> } = {},
) {
  const home = await mkdtemp(join(tmpdir(), 'fy-voice-files-'));
  homes.push(home);
  const port = state.createStatePort({
    home,
    pluginId: 'voice',
    files: manifest.data.state,
    fs: state.createNodeHostFs(),
  });
  const clock = over.clock ?? fixedClock();
  const host = new VoiceHost({ spawn: spawns, clock, command: voiceHostCommand() });
  hosts.push(host);
  const hashed: string[] = [];
  const bulk = {
    hash: async (target: Parameters<typeof host.bulk.hash>[0]) => {
      hashed.push(target.name);
      return await host.bulk.hash(target);
    },
    put: host.bulk.put,
  };
  const build = () => {
    const proofs = new FileProofs({
      bulk,
      store: new StateVerifiedMemo(port),
      identity: async name => {
        const version = await port.version(MODELS_STATE, name);
        return version?.settled === true ? identityOfEtag(version.etag) : undefined;
      },
      nowMs: () => Date.now(),
      sleep: async ms => await Bun.sleep(ms),
    });
    return {
      proofs,
      files: new StateEngineFiles(port, { diskFreeBytes: over.diskFree ?? (async () => 1_000_000) }, bulk, proofs),
      replyFiles: new StateEngineFiles(port, { diskFreeBytes: async () => 1 }, bulk, proofs, 'reply'),
    };
  };
  return {
    home,
    port,
    host,
    hashed,
    build,
    ...build(),
    modelFile: (name: string) => join(home, 'state', 'voice', 'models', name),
  };
}
const settle = async (): Promise<void> => void (await Bun.sleep(40));

describe('the engine files adapter saves a download through the real bulk lane', () => {
  test('a download is written whole, proved against its pin and 0600; the models folder holds nothing else', async () => {
    const m = await machine();
    await m.files.put(ENCODER, chunksOf(BODY));
    expect(m.files.pathOf(ENCODER)).toBe(m.modelFile(`${ENGINE_DIR}/encoder`));
    expect(await readFile(m.files.pathOf(ENCODER))).toEqual(Buffer.from(BODY));
    expect(((await stat(m.files.pathOf(ENCODER))).mode & 0o777).toString(8)).toBe('600');
    expect(await m.files.size(ENCODER)).toBe(BODY.byteLength);
    expect(await readdir(join(m.home, 'state', 'voice', 'models', ENGINE_DIR))).toEqual(['encoder']);
  });

  test('a file proved as it was written is not hashed again when it is verified, and a restart does not hash it either', async () => {
    const m = await machine();
    await m.files.put(ENCODER, chunksOf(BODY));
    await settle();
    expect(await m.files.verify([ENCODER])).toEqual([]);
    expect(await m.files.verify([ENCODER])).toEqual([]);
    expect(m.hashed).toEqual([]);
    // A new daemon reads the memo from state/voice/verified.json.
    const restarted = m.build();
    expect(await restarted.files.verify([ENCODER])).toEqual([]);
    expect(m.hashed).toEqual([]);
    expect(await readFile(join(m.home, 'state', 'voice', 'verified.json'), 'utf8')).toContain(`${ENGINE_DIR}/encoder`);
  });

  test('a download is not hashed twice: a file written big in several chunks is proved too', async () => {
    const m = await machine();
    const big = new Uint8Array(BULK_CHUNK_BYTES * 2 + 17).map((_, at) => (at * 7) % 251);
    const wanted = file('big', big);
    await m.files.put(wanted, chunksOf(big.subarray(0, 70_000), big.subarray(70_000)));
    await settle();
    expect(await m.files.verify([wanted])).toEqual([]);
    expect(m.hashed).toEqual([]);
  });

  test('a download that is not the pin is thrown away with hash_mismatch, and nothing is kept', async () => {
    const m = await machine();
    const failure = await m.files
      .put(ENCODER, chunksOf(text('some other bytes entirely, not the pin!!')))
      .catch(e => e);
    expect(failure).toBeInstanceOf(VoiceEngineError);
    expect(failure).toMatchObject({ code: 'hash_mismatch' });
    expect(failure.message).toBe('The encoder is not the file this version expects, so it was thrown away.');
    expect(await m.files.size(ENCODER)).toBeUndefined();
  });

  test('a stream that throws part way is the caller’s own error and passes through; any other failure is write_failed', async () => {
    const m = await machine();
    const down = new VoiceEngineError('download_failed', 'The encoder stopped downloading part way.');
    const dropped = (async function* () {
      yield BODY.subarray(0, 5);
      throw down;
    })();
    await expect(m.files.put(ENCODER, dropped)).rejects.toBe(down);
    const broken = (async function* () {
      yield BODY.subarray(0, 5);
      throw new Error('the network dropped');
    })();
    const failure = await m.files.put(ENCODER, broken).catch(e => e);
    expect(failure).toMatchObject({ code: 'write_failed' });
    expect(failure.message).toBe('The encoder could not be saved on this machine.');
    expect(await m.files.size(ENCODER)).toBeUndefined();
  });

  test('a voice host that stopped while the file came in says so (Install again), not a disk fault', async () => {
    const m = await machine();
    const stopping = (async function* () {
      yield BODY.subarray(0, 5);
      // The host is ended from outside while the file is still arriving.
      const pid = spawns.pids.at(-1) ?? 0;
      process.kill(pid, 'SIGKILL');
      await Bun.sleep(300);
      yield BODY.subarray(5);
    })();
    const failure = await m.files.put(ENCODER, stopping).catch(e => e);
    expect(failure).toMatchObject({ code: 'write_failed' });
    expect(failure.message).toBe('The encoder was not saved because the voice host stopped. Install again.');
    expect(failure.cause).toBeInstanceOf(ChildStopped);
  });
});

describe('the engine files adapter proves, writes and removes', () => {
  test('a file on disk is verified against its pin: the right bytes pass, the wrong ones are reported and forgotten', async () => {
    const m = await machine();
    await m.files.put(ENCODER, chunksOf(BODY));
    await settle();
    expect(await m.files.verify([ENCODER])).toEqual([]);
    // Same size, other bytes: the identity moved, so it is hashed again and refused.
    await writeFile(m.files.pathOf(ENCODER), text('X'.repeat(BODY.byteLength)));
    await settle();
    expect(await m.files.verify([ENCODER])).toEqual([ENCODER]);
    expect(m.hashed).toEqual([`${ENGINE_DIR}/encoder`]);
    // A file that is not there is never the pin.
    expect(await m.files.verify([file('missing')])).toEqual([file('missing')]);
  });

  test('a file the bulk lane did not write is hashed once, then remembered while it is settled and unchanged', async () => {
    const m = await machine();
    await mkdir(join(m.home, 'state', 'voice', 'models', ENGINE_DIR), { recursive: true });
    await writeFile(m.files.pathOf(ENCODER), BODY, { mode: 0o600 });
    await settle();
    expect(await m.files.verify([ENCODER])).toEqual([]);
    expect(await m.files.verify([ENCODER])).toEqual([]);
    expect(m.hashed).toEqual([`${ENGINE_DIR}/encoder`]);
  });

  test('a file somebody else replaced is hashed again, whatever was believed of it; remove deletes it', async () => {
    const m = await machine();
    await m.files.put(ENCODER, chunksOf(BODY));
    await settle();
    await m.files.verify([ENCODER]);
    await writeFile(m.files.pathOf(ENCODER), text('replaced by a write that was not proved'));
    await settle();
    expect(await m.files.verify([ENCODER])).toEqual([ENCODER]);
    await m.files.remove(ENCODER);
    expect(await m.files.size(ENCODER)).toBeUndefined();
  });

  test('the reply voice’s files live in a folder of their own under the same models folder', async () => {
    const m = await machine();
    await m.replyFiles.put(ENCODER, chunksOf(BODY));
    expect(m.replyFiles.pathOf(ENCODER)).toBe(m.modelFile('reply/encoder'));
    expect(await m.replyFiles.size(ENCODER)).toBe(BODY.byteLength);
    expect(await m.files.size(ENCODER)).toBeUndefined();
  });
});

describe('free disk space', () => {
  test('the nearest folder above the models folder that the host can answer for is asked', async () => {
    const asked: string[] = [];
    const m = await machine({
      diskFree: async folder => {
        asked.push(folder);
        return folder.endsWith('/state') ? 42 : undefined;
      },
    });
    expect(await m.files.freeBytes()).toBe(42);
    expect(asked.at(0)).toBe(join(m.home, 'state', 'voice', 'models', ENGINE_DIR));
    expect(asked.at(-1)).toBe(join(m.home, 'state'));
  });

  test('a host that cannot say anywhere, or refuses, is "cannot say": Install is not blocked on a guess', async () => {
    const none = await machine({ diskFree: async () => undefined });
    expect(await none.files.freeBytes()).toBeUndefined();
    const refuses = await machine({
      diskFree: async () => {
        throw new Error('not declared');
      },
    });
    expect(await refuses.files.freeBytes()).toBeUndefined();
  });
});

describe('what the proofs believe', () => {
  /** The proofs over a real file in a real folder, with the bulk lane of a real host and a scripted identity where a test needs one. */
  async function proofsOf(identity?: (name: string) => Promise<FileIdentity | undefined>) {
    const m = await machine();
    const real = async (name: string): Promise<FileIdentity | undefined> => {
      const version = await m.port.version(MODELS_STATE, name);
      return version?.settled === true ? identityOfEtag(version.etag) : undefined;
    };
    const rows: { writes: number } = { writes: 0 };
    const store = new StateVerifiedMemo(m.port);
    const proofs = new FileProofs({
      bulk: m.host.bulk,
      store: {
        read: async () => await store.read(),
        write: async document => {
          rows.writes += 1;
          await store.write(document);
        },
      },
      identity: identity ?? real,
      nowMs: () => Date.now(),
      sleep: async ms => await Bun.sleep(ms),
    });
    const root = join(m.home, 'state', 'voice', 'models');
    await mkdir(join(root, 'speech'), { recursive: true });
    return { m, proofs, rows, root, real };
  }
  const pin = { bytes: BODY.byteLength, sha256: sha(BODY) };

  test('the identity of an etag with no device is no identity at all', () => {
    expect(identityOfEtag('12:34:56')).toBeUndefined();
    expect(identityOfEtag('12:34:56::78')).toBeUndefined();
    expect(identityOfEtag('12:34:56:9:78')).toEqual({ key: '12:34:56:9:78', inode: '12', device: '9' });
  });

  test('a link at the name is hashed and answered, but never vouched for', async () => {
    const { m, proofs, root } = await proofsOf();
    await writeFile(join(root, 'speech', 'real'), BODY);
    await symlink(join(root, 'speech', 'real'), join(root, 'speech', 'link'));
    await settle();
    expect(await proofs.verify(root, 'speech/link', pin)).toBe(false);
    expect(await proofs.verify(root, 'speech/real', pin)).toBe(true);
    expect(m.host).toBeDefined();
  });

  test('a name swapped for another file while it was hashed is answered but not remembered', async () => {
    let looks = 0;
    const { proofs, rows, root, real } = await proofsOf(async name => {
      looks += 1;
      const identity = await real(name);
      // The second look (after the hash) finds the name changed.
      return identity === undefined || looks < 2 ? identity : { ...identity, key: `${identity.key}-moved` };
    });
    await writeFile(join(root, 'speech', 'swapped'), BODY);
    await settle();
    expect(await proofs.verify(root, 'speech/swapped', pin)).toBe(true);
    expect(rows.writes).toBe(0);
  });

  test('a file proved before its identity settled waits a moment for it, and one that never settles is not vouched for', async () => {
    const waits: number[] = [];
    const { m, root } = await proofsOf();
    await writeFile(join(root, 'speech', 'fresh'), BODY);
    const handle = await (async () => {
      const info = await stat(join(root, 'speech', 'fresh'), { bigint: true });
      return { device: String(info.dev), inode: String(Number(info.ino)) };
    })();
    let looks = 0;
    const store = new StateVerifiedMemo(m.port);
    const proofs = new FileProofs({
      bulk: m.host.bulk,
      store,
      identity: async name => {
        looks += 1;
        const version = await m.port.version(MODELS_STATE, name);
        return looks === 1 ? undefined : version?.settled === true ? identityOfEtag(version.etag) : undefined;
      },
      nowMs: () => Date.now(),
      sleep: async ms => {
        waits.push(ms);
        await Bun.sleep(ms + 40);
      },
    });
    await proofs.proved('speech/fresh', sha(BODY), handle);
    expect(waits).toEqual([SETTLE_WAIT_MS]);
    expect((await store.read()).map(row => row.name)).toEqual(['speech/fresh']);
    // A name that does not hold the file the lane wrote is forgotten, not remembered.
    await proofs.proved('speech/fresh', sha(BODY), { device: handle.device, inode: 'not-this-one' });
    expect(await store.read()).toEqual([]);
    // A file that is never settled (a refusing identity) is forgotten as well.
    const never = new FileProofs({
      bulk: m.host.bulk,
      store,
      identity: async () => undefined,
      nowMs: () => Date.now(),
      sleep: async () => undefined,
    });
    await never.proved('speech/fresh', sha(BODY), handle);
    expect(await store.read()).toEqual([]);
  });

  test('a memo that cannot be read starts empty, and one that cannot be written costs only a hash at the next load', async () => {
    const { m, root } = await proofsOf();
    await writeFile(join(root, 'speech', 'file'), BODY);
    await settle();
    let writes = 0;
    const proofs = new FileProofs({
      bulk: m.host.bulk,
      store: {
        read: async () => {
          throw new Error('the memo is unreadable');
        },
        write: async () => {
          writes += 1;
          throw new Error('the disk is full');
        },
      },
      identity: async name => {
        const version = await m.port.version(MODELS_STATE, name);
        return version?.settled === true ? identityOfEtag(version.etag) : undefined;
      },
      nowMs: () => Date.now(),
      sleep: async ms => await Bun.sleep(ms),
    });
    expect(await proofs.verify(root, 'speech/file', pin)).toBe(true);
    expect(await proofs.verify(root, 'speech/file', pin)).toBe(true);
    expect(writes).toBe(1);
    // RED before the fix: a memo with nothing new to save awaited the earlier failed write and threw ITS error from an unrelated call.
    await proofs.forget('speech/never-there');
    expect(writes).toBe(1);
    await proofs.forget('speech/file');
    expect(writes).toBe(2);
  });

  test('a second save of a memo that did not change waits for the one in flight, and writes nothing', async () => {
    const { proofs, rows, root } = await proofsOf();
    await writeFile(join(root, 'speech', 'file'), BODY);
    await settle();
    await proofs.verify(root, 'speech/file', pin);
    const written = rows.writes;
    // An unchanged memo: remembered already, nothing to save.
    await proofs.verify(root, 'speech/file', pin);
    await proofs.forget('speech/other');
    expect(rows.writes).toBe(written);
  });

  test('a file renamed over another is hashed again: its identity is its own', async () => {
    const { proofs, root, rows } = await proofsOf();
    await writeFile(join(root, 'speech', 'a'), BODY);
    await settle();
    expect(await proofs.verify(root, 'speech/a', pin)).toBe(true);
    await writeFile(join(root, 'speech', 'b'), text('Y'.repeat(BODY.byteLength)));
    await rename(join(root, 'speech', 'b'), join(root, 'speech', 'a'));
    await settle();
    expect(await proofs.verify(root, 'speech/a', pin)).toBe(false);
    expect(rows.writes).toBeGreaterThanOrEqual(2);
  });
});

describe('the two small state files', () => {
  test('the characters spent on a spoken reply today are written and read back; a damaged file reads as nothing spent', async () => {
    const m = await machine();
    const spend = new StateReplySpend(m.port);
    expect(await spend.read()).toBeUndefined();
    await spend.write({ day: '2026-12-09', chars: 1234 });
    expect(await spend.read()).toEqual({ day: '2026-12-09', chars: 1234 });
    await writeFile(join(m.home, 'state', 'voice', REPLY_SPEND_STATE.path), '{ not json');
    expect(await spend.read()).toBeUndefined();
  });

  test('whether this machine is too slow to speak is kept over a restart, as numbers in a file of its own; a broken file is "not measured"', async () => {
    const m = await machine();
    const pace = new StateReplyPace(m.port);
    expect(await pace.read()).toBeUndefined();
    const known = { voice: 'native/75635ea3b85a/2', slow: { at: 7, by: 'calls' as const } };
    await pace.write(known);
    expect(await new StateReplyPace(m.port).read()).toEqual(known);
    await writeFile(join(m.home, 'state', 'voice', REPLY_PACE_STATE.path), '{ not json');
    expect(await pace.read()).toBeUndefined();
  });

  test('the memo reads back what was written, and a document that is not a memo reads as an empty one', async () => {
    const m = await machine();
    const memo = new StateVerifiedMemo(m.port);
    expect(await memo.read()).toEqual([]);
    const row = { name: 'speech/encoder', identity: '1:2:3:4:5', sha256: 'c'.repeat(64), provedAt: 7 };
    await memo.write({ rows: [row] });
    expect(await memo.read()).toEqual([row]);
    await writeFile(join(m.home, 'state', 'voice', VERIFIED_STATE.path), '{"format":1,"rows":[{"name":1}]}');
    expect(await memo.read()).toEqual([]);
    await writeFile(join(m.home, 'state', 'voice', VERIFIED_STATE.path), 'not json at all');
    expect(await memo.read()).toEqual([]);
  });
});
