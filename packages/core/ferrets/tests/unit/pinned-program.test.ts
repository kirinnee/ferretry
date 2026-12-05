import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  installedPinnedProgram,
  installPinnedProgram,
  pickRelease,
  type PinnedProgram,
  type PinnedRelease,
} from '../../contract/index.ts';

const archive = new TextEncoder().encode('synthetic release archive');
const program = new TextEncoder().encode('synthetic program');
const release = (target: string, body: Uint8Array = archive): PinnedRelease => ({
  target,
  url: `https://registry.example/${target}.tgz`,
  bytes: body.byteLength,
  sha256: createHash('sha256').update(body).digest('hex'),
});
const releases = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'].map(target => release(target));
const pinned: PinnedProgram = { key: 'tool', label: 'Tool', version: '1.2.3', member: 'package/tool', releases };
const BINARY = '/downloads/tool/1.2.3/package/tool';
const CANDIDATE = '/downloads/tool/1.2.3/candidate/package/tool';
/** A check that accepts whatever it is asked about. */
const yes = { accept: async () => true, refusal: 'The check refused it.' };

function world(served: Uint8Array, options: { uname?: string; existing?: boolean } = {}) {
  const files = new Map<string, Uint8Array>();
  if (options.existing === true) files.set(BINARY, new TextEncoder().encode('the good install'));
  const spawned: string[] = [];
  const requested: string[] = [];
  const root = {
    resolve: (relative: string) => ({ ok: true as const, value: `/downloads/${relative}` }),
    publish: async (path: string, bytes: Uint8Array) => {
      files.set(path, bytes);
      return { outcome: 'published' as const };
    },
    readBytes: async (path: string) => files.get(path),
    stat: async (path: string) => (files.has(path) ? { kind: 'file' as const, mode: 0o700 } : undefined),
    lstat: async (path: string) => (files.has(path) ? { kind: 'file' as const } : undefined),
    remove: async (path: string) => {
      files.delete(path);
    },
  };
  const bytes = (stdout: Uint8Array) => ({
    exitCode: 0,
    signal: null,
    stdout,
    stderr: new Uint8Array(),
    stdoutTruncated: false,
    stderrTruncated: false,
  });
  const kernel = {
    fetch: {
      request: async (url: string) => {
        requested.push(url);
        return new Response(served as unknown as BodyInit);
      },
    },
    roots: { root: () => root },
    spawn: {
      run: async (name: string) => {
        spawned.push(name);
        return { exitCode: 0, signal: null, stdout: options.uname ?? 'Linux x86_64\n', stderr: '' };
      },
      runBytes: async (name: string, args: readonly string[]) => {
        spawned.push(`${name} ${args[0] ?? ''}`);
        return bytes(
          args[0] === '-tvzf'
            ? new TextEncoder().encode(`-rwxr-xr-x 0/0 17 2026-01-01 00:00 ${pinned.member}\n`)
            : program,
        );
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  return { kernel, files, spawned, requested };
}
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

describe('picking a release from uname', () => {
  test('both systems and both CPU kinds pick their own release', () => {
    expect(pickRelease('Linux x86_64\n', releases)?.target).toBe('linux-x64');
    expect(pickRelease('Linux aarch64', releases)?.target).toBe('linux-arm64');
    expect(pickRelease('Darwin x86_64', releases)?.target).toBe('darwin-x64');
    expect(pickRelease('Darwin arm64', releases)?.target).toBe('darwin-arm64');
  });
  test('Windows, other systems, other CPUs and an empty answer pick nothing', () => {
    for (const uname of ['MINGW64_NT-10.0 x86_64', 'FreeBSD amd64', 'Linux riscv64', 'Linux', ''])
      expect(pickRelease(uname, releases)).toBeUndefined();
  });
});

describe('installing a pinned program', () => {
  test('the verified archive is unpacked by tar and only the one member is published under key/version/member', async () => {
    const w = world(archive);
    expect(await installPinnedProgram(w.kernel, pinned, yes)).toEqual({ installed: true, binary: BINARY });
    expect(w.requested).toEqual([releases[0]?.url as string]);
    expect(text(w.files.get(BINARY))).toBe('synthetic program');
    expect(await installedPinnedProgram(w.kernel, pinned)).toBe(BINARY);
  });
  test('a tarball with one flipped byte at the pinned size is refused: tar never runs and the old install stays', async () => {
    const flipped = new Uint8Array(archive);
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    const w = world(flipped, { existing: true });
    expect(await installPinnedProgram(w.kernel, pinned, yes)).toEqual({
      installed: false,
      sentence: expect.stringContaining('thrown away'),
    });
    expect(w.spawned.some(call => call.startsWith('tar'))).toBe(false);
    expect(text(w.files.get(BINARY))).toBe('the good install');
  });
  test('a tarball of the wrong size is refused the same way', async () => {
    const w = world(new Uint8Array([...archive, 0]));
    expect((await installPinnedProgram(w.kernel, pinned, yes)).installed).toBe(false);
    expect(w.files.size).toBe(0);
  });
  test('a machine with no pinned release gets a plain sentence and nothing is downloaded', async () => {
    const w = world(archive, { uname: 'MINGW64_NT-10.0 x86_64\n' });
    expect(await installPinnedProgram(w.kernel, pinned, yes)).toEqual({
      installed: false,
      sentence: expect.stringContaining('no pinned Tool release for this machine'),
    });
    expect(w.requested).toEqual([]);
  });
  test('the check is asked about a CANDIDATE copy, and the final path holds nothing yet while it is asked', async () => {
    const w = world(archive);
    const asked: { path: string; finalPresent: boolean; candidateBytes: string }[] = [];
    const gate = {
      refusal: 'no',
      accept: async (path: string) => {
        asked.push({ path, finalPresent: w.files.has(BINARY), candidateBytes: text(w.files.get(path)) });
        return true;
      },
    };
    expect(await installPinnedProgram(w.kernel, pinned, gate)).toEqual({ installed: true, binary: BINARY });
    expect(asked).toEqual([{ path: CANDIDATE, finalPresent: false, candidateBytes: 'synthetic program' }]);
    expect(w.files.has(CANDIDATE)).toBe(false);
    expect(text(w.files.get(BINARY))).toBe('synthetic program');
  });
  test('a candidate that is not accepted never reaches the final path: the earlier install stays and the candidate is removed', async () => {
    const w = world(archive, { existing: true });
    const done = await installPinnedProgram(w.kernel, pinned, {
      accept: async () => false,
      refusal: 'Tool 1.2.3 does not run here.',
    });
    expect(done).toEqual({ installed: false, sentence: 'Tool 1.2.3 does not run here.' });
    expect(text(w.files.get(BINARY))).toBe('the good install');
    expect(w.files.has(CANDIDATE)).toBe(false);
  });
  test('a check that throws is a refusal too, and nothing is left on a fresh machine', async () => {
    const w = world(archive);
    const done = await installPinnedProgram(w.kernel, pinned, {
      accept: async () => {
        throw new Error('boom');
      },
      refusal: 'refused',
    });
    expect(done).toEqual({ installed: false, sentence: 'refused' });
    expect(w.files.size).toBe(0);
    expect(await installedPinnedProgram(w.kernel, pinned)).toBeUndefined();
  });
  test('nothing installed means no program path', async () => {
    expect(await installedPinnedProgram(world(archive).kernel, pinned)).toBeUndefined();
  });
});
