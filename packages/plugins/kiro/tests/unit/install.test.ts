import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { KIRO_RELEASE_HOST } from '../../contract/index.ts';
import { installedProgram, installRelease } from '../../daemon/lib/install.ts';
import { KIRO_BINARY_PATH, KIRO_VERSION, type KiroRelease } from '../../daemon/lib/release.ts';

const body = new TextEncoder().encode('synthetic kiro release bytes');
const program = new TextEncoder().encode('synthetic kiro program');
const pin: KiroRelease = {
  target: 'linux-x86_64',
  url: `https://${KIRO_RELEASE_HOST}/stable/${KIRO_VERSION}/kirocli-x86_64-linux.tar.gz`,
  bytes: body.byteLength,
  sha256: createHash('sha256').update(body).digest('hex'),
};
const BINARY = `/downloads/kiro/${KIRO_VERSION}/${KIRO_BINARY_PATH}`;

/**
 * A tiny in-memory `downloads` root (with an install already in it unless `existing` is false), a scripted `uname`/`tar`,
 * and a fetch that serves `served` and records every URL it was asked for.
 */
function world(
  served: Uint8Array | (() => Response),
  options: {
    uname?: string;
    tarExit?: number;
    tarOutput?: Uint8Array;
    existing?: boolean;
    publishFails?: boolean;
    unplaceable?: boolean;
    vanishes?: boolean;
  } = {},
) {
  const files = new Map<string, Uint8Array>();
  if (options.existing !== false) files.set(BINARY, new TextEncoder().encode('the good install'));
  const requested: string[] = [];
  const spawned: { program: string; args: readonly string[]; stdin?: Uint8Array | string | undefined }[] = [];
  const written: string[] = [];
  const fenced = (relative: string) =>
    options.unplaceable === true ? { ok: false as const } : { ok: true as const, value: `/downloads/${relative}` };
  const root = {
    resolve: fenced,
    makeDirectory: async () => {},
    writeBytes: async (path: string) => void written.push(path),
    publish: async (path: string, bytes: Uint8Array) => {
      if (options.publishFails === true) throw new Error('disk full');
      if (options.vanishes !== true) files.set(path, bytes);
      return { outcome: 'published' as const };
    },
    remove: async (path: string) => {
      written.push(`remove ${path}`);
      for (const key of [...files.keys()]) if (key.startsWith(path)) files.delete(key);
    },
    readBytes: async (path: string) => files.get(path),
    stat: async (path: string) => (files.has(path) ? { kind: 'file' as const, mode: 0o700 } : undefined),
    lstat: async (path: string) => (files.has(path) ? { kind: 'file' as const } : undefined),
  };
  const kernel = {
    fetch: {
      request: async (url: string) => {
        requested.push(url);
        return typeof served === 'function' ? served() : new Response(served as unknown as BodyInit);
      },
    },
    roots: { root: () => root },
    spawn: {
      run: async (name: string, args: readonly string[]) => {
        spawned.push({ program: name, args });
        return { exitCode: 0, signal: null, stdout: options.uname ?? 'Linux x86_64\n', stderr: '' };
      },
      runBytes: async (name: string, args: readonly string[], spawnOptions?: { stdin?: Uint8Array | string }) => {
        spawned.push({ program: name, args, stdin: spawnOptions?.stdin });
        if (args[0] === '-tvzf')
          return {
            exitCode: 0,
            signal: null,
            stdout: new TextEncoder().encode(`-rwxr-xr-x 0/0 22 2026-01-01 00:00 ${KIRO_BINARY_PATH}\n`),
            stderr: new Uint8Array(),
            stdoutTruncated: false,
            stderrTruncated: false,
          };
        const exitCode = options.tarExit ?? 0;
        return {
          exitCode,
          signal: null,
          stdout: exitCode === 0 ? (options.tarOutput ?? program) : new Uint8Array(),
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  return { kernel, files, requested, spawned, written };
}
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

describe('installing the pinned release', () => {
  test('a verified archive goes to tar on stdin, only the program comes back and it replaces the install in one publish', async () => {
    const w = world(body);
    expect(await installRelease(w.kernel, () => pin)).toEqual({ installed: true, binary: BINARY });
    const tar = w.spawned.find(call => call.program === 'tar' && call.args[0] === '-xzOf');
    expect(tar?.args).toEqual(['-xzOf', '-', KIRO_BINARY_PATH]);
    expect(tar?.stdin).toEqual(body);
    expect(text(w.files.get(BINARY))).toBe('synthetic kiro program');
    // No archive on disk, no folder removed: the only write is the publish.
    expect(w.written).toEqual([]);
    expect([...w.files.keys()]).toEqual([BINARY]);
  });
  test('an archive whose hash differs is never unpacked and the existing install is untouched', async () => {
    const w = world(new TextEncoder().encode('synthetic kiro release bytez'));
    expect(await installRelease(w.kernel, () => pin)).toEqual({
      installed: false,
      sentence: expect.stringContaining('thrown away'),
    });
    expect(w.spawned.some(call => call.program === 'tar')).toBe(false);
    expect(text(w.files.get(BINARY))).toBe('the good install');
  });
  test('a 503 on a re-download keeps the install that was already there', async () => {
    const w = world(() => new Response(null, { status: 503 }));
    expect(await installRelease(w.kernel, () => pin)).toEqual({
      installed: false,
      sentence: 'Kiro could not be downloaded (the server said 503).',
    });
    expect(text(w.files.get(BINARY))).toBe('the good install');
    // The harness finds its program through this: the working kiro-cli is still there to start ferrets on.
    expect(await installedProgram(w.kernel)).toBe(BINARY);
    expect(w.written).toEqual([]);
  });
  test('a tar that fails, prints nothing, or a publish that fails each keep the existing install', async () => {
    for (const options of [{ tarExit: 1 }, { tarOutput: new Uint8Array() }]) {
      const w = world(body, options);
      expect(await installRelease(w.kernel, () => pin)).toEqual({
        installed: false,
        sentence: 'The Kiro release could not be unpacked.',
      });
      expect(text(w.files.get(BINARY))).toBe('the good install');
    }
    const full = world(body, { publishFails: true });
    expect(await installRelease(full.kernel, () => pin)).toEqual({ installed: false, sentence: 'disk full' });
    expect(text(full.files.get(BINARY))).toBe('the good install');
  });
  test('a folder that cannot be placed, or a published program that is not there afterwards, is not an install', async () => {
    const unplaceable = world(body, { unplaceable: true });
    expect(await installRelease(unplaceable.kernel, () => pin)).toEqual({
      installed: false,
      sentence: 'The Kiro install folder could not be placed.',
    });
    expect(unplaceable.requested).toEqual([]);
    const vanishes = world(body, { vanishes: true, existing: false });
    expect(await installRelease(vanishes.kernel, () => pin)).toEqual({
      installed: false,
      sentence: 'The Kiro release could not be unpacked.',
    });
  });
  test('a machine with no pinned release is told so and nothing is downloaded', async () => {
    const w = world(body, { uname: 'FreeBSD amd64\n' });
    expect(await installRelease(w.kernel)).toEqual({
      installed: false,
      sentence: expect.stringContaining('no pinned Kiro release'),
    });
    expect(w.spawned.map(call => call.program)).toEqual(['uname']);
    expect(w.requested).toEqual([]);
  });
  test('a redirect, even to the same host, is refused: only the pinned URL is ever requested', async () => {
    const w = world(() => new Response(null, { status: 302, headers: { location: '/elsewhere' } }));
    expect(await installRelease(w.kernel, () => pin)).toEqual({
      installed: false,
      sentence: expect.stringContaining('redirected away from its pinned address'),
    });
    expect(w.requested).toEqual([pin.url]);
    expect(w.spawned.some(call => call.program === 'tar')).toBe(false);
    expect(text(w.files.get(BINARY))).toBe('the good install');
  });
});
