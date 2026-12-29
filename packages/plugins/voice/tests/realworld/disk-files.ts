import { mkdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { VoiceHost, voiceHostCommand } from '../../daemon/adapters/voice-host-client.ts';
import { VoiceEngineError } from '../../contract/index.ts';
import type { EngineFile } from '../../daemon/lib/engine/catalog.ts';
import { hashFile } from '../../daemon/worker/bulk-ops.ts';
import { processSpawn } from '../support/daemon/process-spawn.ts';
import type { EnginePathsPort } from '../../daemon/lib/engine/ports.ts';
import { type NativeParts, nativeTargetFor, nativeThreads } from '../../daemon/lib/native/catalog.ts';

/**
 * The engines' files on a real disk, one file per role in `dir`, as `StateEngineFiles` keeps them: the native engine reads
 * its library and models by PATH, so a realworld test of it cannot hold them in memory. The same folder is kept between
 * runs when a test is given one, so a 700 MB download is made once.
 */
export class DiskFiles implements EnginePathsPort {
  constructor(private readonly dir: string) {}
  pathOf(file: { role: string }): string {
    return join(this.dir, file.role);
  }
  async size(file: { role: string }): Promise<number | undefined> {
    return await stat(this.pathOf(file)).then(
      s => s.size,
      () => undefined,
    );
  }
  async verify(wanted: readonly EngineFile[]): Promise<EngineFile[]> {
    return await verifyOnDisk(this.dir, wanted);
  }
  async put(file: EngineFile, chunks: AsyncIterable<Uint8Array>): Promise<void> {
    await putOnDisk(this.dir, file, chunks);
  }
  async write(file: { role: string }, bytes: Uint8Array): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await replaceFile(this.pathOf(file), bytes);
  }
  async remove(file: { role: string }): Promise<void> {
    await unlink(this.pathOf(file)).catch(() => undefined);
  }
  async freeBytes(): Promise<undefined> {
    return undefined;
  }
}

/** The files of `wanted` in `dir` that are not their pin, hashed a piece at a time as the bulk lane does. */
export async function verifyOnDisk(dir: string, wanted: readonly EngineFile[]): Promise<EngineFile[]> {
  const bad: EngineFile[] = [];
  for (const file of wanted)
    if (!(await hashFile({ dir, name: file.role, bytes: file.bytes, sha256: file.sha256 })).matches) bad.push(file);
  return bad;
}

/** A download written into `dir` (whole, in a test: these files are the size a test can hold) and kept only when it is the pin. */
export async function putOnDisk(dir: string, file: EngineFile, chunks: AsyncIterable<Uint8Array>): Promise<void> {
  const parts: Uint8Array[] = [];
  for await (const chunk of chunks) parts.push(chunk.slice());
  const bytes = Buffer.concat(parts);
  if (bytes.byteLength !== file.bytes || new Bun.CryptoHasher('sha256').update(bytes).digest('hex') !== file.sha256)
    throw new VoiceEngineError(
      'hash_mismatch',
      `${file.label} is not the file this version expects, so it was thrown away.`,
    );
  await mkdir(dir, { recursive: true });
  await replaceFile(join(dir, file.role), bytes);
}

/**
 * `bytes` written to a new temp file beside `path` and renamed over it: the rename replaces a symlink or a hard link ITSELF and
 * never opens its target, so a linked pin can never overwrite what it points at.
 */
async function replaceFile(path: string, bytes: Uint8Array): Promise<void> {
  const temp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** The native engine this machine can run, or none when `wasm` is asked for (`FY_*_ENGINE=wasm` measures the fallback). */
export function nativeFor(engine: string | undefined): NativeParts {
  return {
    target: engine === 'wasm' ? undefined : nativeTargetFor(process.platform, process.arch),
    threads: () => nativeThreads(availableParallelism(), process.arch),
    platform: `${process.platform}-${process.arch}`,
  };
}

/** The pids of the voice hosts these tests started, so a test can check none is left after an unload. */
const hostPids: number[] = [];

/** The one voice host of this test process (a real child). */
let shared: VoiceHost | undefined;
const sharedHost = (): VoiceHost => {
  if (shared !== undefined) return shared;
  // A bare Nix shell has no C++ runtime for the library to find, so `FY_NATIVE_LD` (the folder of a `libstdc++.so.6`) is handed
  // to the child here: the daemon's own spawn is sealed and passes nothing, which is the point of it.
  const ld = process.env.FY_NATIVE_LD;
  shared = new VoiceHost({
    spawn: processSpawn({ pids: hostPids }, ld === undefined ? {} : { LD_LIBRARY_PATH: ld }),
    clock: {
      nowMs: () => Date.now(),
      after: (delay, fn) => {
        const timer = setTimeout(fn, delay);
        return () => clearTimeout(timer);
      },
    },
    command: voiceHostCommand(),
    // Ended as soon as nothing is open, so a test that unloads can see no host is left.
    idleMs: 1,
  });
  return shared;
};

/**
 * One engine's channel in the voice host, as the daemon opens it (a child process of `voice-host.ts`, over a real `Bun.spawn`).
 * Native and WebAssembly engines alike run on a worker thread of that host.
 */
export function nativeHost<Call extends { readonly kind: string }, Reply extends { readonly ok: true }>(
  engine: 'speech' | 'reply' | 'google' | 'speaker',
) {
  const words =
    { reply: 'reply voice', speaker: 'speaker recognition' }[engine as 'reply' | 'speaker'] ?? 'speech engine';
  return sharedHost().channel<Call, Reply>(engine, words);
}

/** The voice hosts started by these tests that are still running (after an unload there must be none: no orphan). */
export function liveHosts(): number[] {
  return hostPids.filter(pid => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
}
