import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { KIRO_RELEASE_HOST } from '../../contract/index.ts';
import { installRelease } from '../../daemon/lib/install.ts';
import { KIRO_BINARY_PATH, KIRO_VERSION, type KiroRelease } from '../../daemon/lib/release.ts';

const body = new TextEncoder().encode('synthetic kiro release bytes');
const pin: KiroRelease = {
  target: 'linux-x86_64',
  url: `https://${KIRO_RELEASE_HOST}/stable/${KIRO_VERSION}/kirocli-x86_64-linux.tar.gz`,
  bytes: body.byteLength,
  sha256: createHash('sha256').update(body).digest('hex'),
};

/** A tiny in-memory `downloads` root, a scripted `uname`/`tar`, and a fetch that serves `served`. */
function world(served: Uint8Array, uname = 'Linux x86_64\n') {
  const files = new Map<string, Uint8Array>();
  const calls: { program: string; args: readonly string[]; archive?: Uint8Array | undefined }[] = [];
  const fenced = (relative: string) => ({ ok: true as const, value: `/downloads/${relative}` });
  const root = {
    resolve: fenced,
    makeDirectory: async () => {},
    writeBytes: async (path: string, bytes: Uint8Array) => void files.set(path, bytes),
    remove: async (path: string) => {
      for (const key of [...files.keys()]) if (key.startsWith(path)) files.delete(key);
    },
    lstat: async (path: string) => (files.has(path) ? { kind: 'file' as const } : undefined),
  };
  const kernel = {
    fetch: { request: async () => new Response(served as unknown as BodyInit) },
    roots: { root: () => root },
    spawn: {
      run: async (program: string, args: readonly string[]) => {
        calls.push({ program, args, archive: files.get(String(args[1])) });
        if (program === 'uname') return { exitCode: 0, signal: null, stdout: uname, stderr: '' };
        // A real `tar` would unpack the program; the stand-in puts it where the install expects it.
        files.set(`/downloads/kiro/${KIRO_VERSION}/${KIRO_BINARY_PATH}`, new Uint8Array([1]));
        return { exitCode: 0, signal: null, stdout: '', stderr: '' };
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  return { kernel, files, calls };
}

describe('installing the pinned release', () => {
  test('a verified archive is written, unpacked for the one program only, deleted, and the program is reported', async () => {
    const w = world(body);
    const done = await installRelease(w.kernel, () => pin);
    expect(done).toEqual({ installed: true, binary: `/downloads/kiro/${KIRO_VERSION}/${KIRO_BINARY_PATH}` });
    const tar = w.calls.find(call => call.program === 'tar');
    expect(tar?.args).toEqual([
      '-xzf',
      `/downloads/kiro/${KIRO_VERSION}/release.tar.gz`,
      '-C',
      `/downloads/kiro/${KIRO_VERSION}`,
      KIRO_BINARY_PATH,
    ]);
    expect(tar?.archive).toEqual(body);
    expect(w.files.has(`/downloads/kiro/${KIRO_VERSION}/release.tar.gz`)).toBe(false);
  });
  test('an archive whose hash differs is never written and never unpacked', async () => {
    const w = world(new TextEncoder().encode('synthetic kiro release bytez'));
    const done = await installRelease(w.kernel, () => pin);
    expect(done).toEqual({ installed: false, sentence: expect.stringContaining('thrown away') });
    expect(w.calls.some(call => call.program === 'tar')).toBe(false);
    expect(w.files.size).toBe(0);
  });
  test('a machine with no pinned release is told so and nothing is downloaded', async () => {
    const w = world(body, 'FreeBSD amd64\n');
    const done = await installRelease(w.kernel);
    expect(done).toEqual({ installed: false, sentence: expect.stringContaining('no pinned Kiro release') });
    expect(w.calls.map(call => call.program)).toEqual(['uname']);
  });
});
