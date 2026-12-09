/**
 * THE `voice` LINE OF `fyd --check`, over a real state folder, real hashing of the saved files and a REAL child process that
 * loads (or fails to load) the library: the native engine ready, not installed, not the pinned bytes, and one that would not
 * start, each in its own words. The real sherpa-onnx library is proved by the compiled binary's smoke, so the child here is the
 * fake speech host (the same frames as the real voice host) or the real voice host asked to load a file that is not a library.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedClock } from '@ferretry/kernel/testing';
import type { SelftestEnvironment } from '@ferretry/kernel/manifest';
import { loadInChild, voiceNativeSelftest } from '../../../daemon/adapters/native-selftest.ts';
import { ENGINE_DIR } from '../../../daemon/lib/engine/catalog.ts';
import { NATIVE_ADDON_ROLE, NATIVE_VERSION, type NativeTarget } from '../../../daemon/lib/native/catalog.ts';
import { REPLY_DIR } from '../../../daemon/lib/reply/catalog.ts';
import { voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

const spawns = processSpawn();
const FAKE_HOST = fileURLToPath(new URL('../../support/daemon/fake-speech-host.ts', import.meta.url));
const fake = { program: process.execPath, args: [FAKE_HOST] };
afterAll(() => {
  for (const pid of spawns.pids)
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
});

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);
const file = (role: string, value: string) => ({
  role,
  label: role,
  url: `https://example.test/${role}`,
  bytes: bytes(value).byteLength,
  sha256: createHash('sha256').update(bytes(value)).digest('hex'),
});
const TEXT: Record<string, string> = {
  [NATIVE_ADDON_ROLE]: 'addon',
  'libsherpa-onnx-c-api.so': 'c api',
  'libonnxruntime.so': 'runtime',
};
const TARGET: NativeTarget = {
  key: 'test-x64',
  files: Object.entries(TEXT).map(([role, value]) => file(role, value)),
};

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A state folder with the pinned files in `folder` (or none), some of them overridden with other bytes. */
async function stateWith(folder: string | undefined, overrides: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'fy-voice-selftest-'));
  roots.push(root);
  if (folder !== undefined) {
    await mkdir(join(root, 'models', folder), { recursive: true });
    for (const [role, value] of Object.entries(TEXT))
      await writeFile(join(root, 'models', folder, role), overrides[role] ?? value);
  }
  return root;
}

const environment = (stateDir: string | undefined, withSpawn = true): SelftestEnvironment => ({
  ...(stateDir === undefined ? {} : { stateDir }),
  ...(withSpawn ? { spawn: spawns as never } : {}),
  tempDir: tmpdir(),
  signal: new AbortController().signal,
  clock: fixedClock(),
});
const probe = (
  load: Parameters<typeof voiceNativeSelftest>[0] extends infer D ? (D extends { load: infer L } ? L : never) : never,
  platform = 'test',
) => voiceNativeSelftest({ platform, arch: 'x64', load, targetFor: () => (platform === 'test' ? TARGET : undefined) });

describe('the voice line of fyd --check', () => {
  test('is a host probe labelled `voice`, a label the kernel lets a plugin print', () => {
    const line = voiceNativeSelftest();
    expect(line.label).toBe('voice');
    expect(line.host).toBe(true);
    expect(line.label.length).toBeLessThanOrEqual(11);
  });

  test('says there is no native engine for a platform with none, and that voice runs on WebAssembly', async () => {
    const text = await probe(async () => '1', 'plan9').run(environment(await stateWith(undefined)));
    expect(text).toBe('no native speech engine for plan9-x64: voice mode runs on the slower WebAssembly engine');
  });

  test('looks up the shipped catalog when no platform table is given', async () => {
    const text = await voiceNativeSelftest({ platform: 'plan9', arch: 'x64', load: async () => '1' }).run(
      environment(await stateWith(undefined)),
    );
    expect(text).toContain('no native speech engine for plan9-x64');
  });

  test('says it did not look when it is not told the state folder', async () => {
    expect(await probe(async () => '1').run(environment(undefined))).toBe(
      'state folder not given: the native speech engine was not looked for',
    );
  });

  test('says "not installed" as a plain fact, not a failure', async () => {
    const text = await probe(async () => '1').run(environment(await stateWith(undefined)));
    expect(text).toBe('native engine not installed (it is fetched with the voice-mode models: test-x64)');
  });

  test('a folder holding only some of the files, or files of the wrong size, is not an install', async () => {
    const half = await stateWith(REPLY_DIR);
    await rm(join(half, 'models', REPLY_DIR, 'libonnxruntime.so'));
    expect(await probe(async () => '1').run(environment(half))).toContain('native engine not installed');
    const wrongSize = await stateWith(ENGINE_DIR, { 'libonnxruntime.so': 'a runtime of another size entirely' });
    expect(await probe(async () => '1').run(environment(wrongSize))).toContain('native engine not installed');
  });

  test('loads the pinned files from the reply voice’s folder or the speech engine’s, and names the version', async () => {
    for (const folder of [REPLY_DIR, ENGINE_DIR]) {
      const loaded: string[] = [];
      const text = await probe(async path => {
        loaded.push(path);
        return '2.0.3';
      }).run(environment(await stateWith(folder)));
      expect(text).toBe(
        `native engine ready (sherpa-onnx 2.0.3, test-x64, pinned files verified, loaded from ${folder})`,
      );
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.endsWith(`/${folder}/${NATIVE_ADDON_ROLE}`)).toBe(true);
    }
  });

  test('a saved file of the right size that is not the pinned bytes is named and never loaded', async () => {
    let loads = 0;
    const text = await probe(async () => {
      loads += 1;
      return '2.0.3';
    }).run(environment(await stateWith(REPLY_DIR, { 'libonnxruntime.so': 'runtimX' })));
    expect(text).toBe(
      `! the saved native speech engine in ${REPLY_DIR} is not the pinned ${NATIVE_VERSION} (libonnxruntime.so): it is not loaded; voice mode runs on WebAssembly until Install is run again`,
    );
    expect(loads).toBe(0);
  });

  test('a saved library that would not start says why and what runs instead', async () => {
    const text = await probe(async () => {
      throw new Error('libstdc++.so.6: cannot open shared object file');
    }).run(environment(await stateWith(REPLY_DIR)));
    expect(text).toBe(
      `! the saved native speech engine in ${REPLY_DIR} would not start (libstdc++.so.6: cannot open shared object file): voice mode runs on the slower WebAssembly engine`,
    );
  });
});

describe('loading the library in a throwaway child', () => {
  test('a child that loads it says its version, and is ended again', async () => {
    const before = spawns.pids.length;
    const text = await probe(loadInChild(fake)).run(environment(await stateWith(ENGINE_DIR)));
    expect(text).toBe(
      `native engine ready (sherpa-onnx fake-1, test-x64, pinned files verified, loaded from ${ENGINE_DIR})`,
    );
    const child = spawns.pids[before] ?? 0;
    expect(child).toBeGreaterThan(0);
    let ended = false;
    for (let tries = 0; tries < 100 && !ended; tries += 1) {
      try {
        process.kill(child, 0);
        await Bun.sleep(20);
      } catch {
        ended = true;
      }
    }
    expect(ended).toBe(true);
  });

  test('a child that answers something else is reported as a library that would not start', async () => {
    const root = await stateWith(ENGINE_DIR);
    const text = await probe(async (_path, env) => await loadInChild(fake)(`${root}/WRONGKIND/addon`, env)).run(
      environment(root),
    );
    expect(text).toBe(
      `! the saved native speech engine in ${ENGINE_DIR} would not start (it answered something else): voice mode runs on the slower WebAssembly engine`,
    );
  });

  test('the real voice host, asked to load a file that is not a library, says so in the loader’s own words', async () => {
    const text = await probe(loadInChild(voiceHostCommand())).run(environment(await stateWith(REPLY_DIR)));
    expect(text.startsWith(`! the saved native speech engine in ${REPLY_DIR} would not start (`)).toBe(true);
    expect(text.endsWith('): voice mode runs on the slower WebAssembly engine')).toBe(true);
  });

  test('a check that cannot start a child process says that, and does not pretend', async () => {
    const text = await probe(loadInChild(fake)).run(environment(await stateWith(REPLY_DIR), false));
    expect(text).toBe(
      `! the saved native speech engine in ${REPLY_DIR} would not start (this check cannot start a child process): voice mode runs on the slower WebAssembly engine`,
    );
  });
});
