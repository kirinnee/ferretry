import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { installPinnedProgram, type PinnedRelease } from '@ferretry/core-ferrets/contract';
import { ANTIGRAVITY_RELEASE_BUCKET, ANTIGRAVITY_RELEASE_HOST } from '../../contract/index.ts';
import { antigravityHarness } from '../../daemon/harness.ts';
import { ANTIGRAVITY_MEMBER, ANTIGRAVITY_PROGRAM, ANTIGRAVITY_VERSION } from '../../daemon/lib/release.ts';
import manifest from '../../manifest.ts';

const archive = new TextEncoder().encode('synthetic agy tarball');
const BINARY = `/downloads/agy/${ANTIGRAVITY_VERSION}/${ANTIGRAVITY_MEMBER}`;
const CANDIDATE = `/downloads/agy/${ANTIGRAVITY_VERSION}/candidate/${ANTIGRAVITY_MEMBER}`;
const tiny = (target: string): PinnedRelease => ({
  target,
  url: `https://${ANTIGRAVITY_RELEASE_HOST}/${ANTIGRAVITY_RELEASE_BUCKET}/${target}/agy.tar.gz`,
  bytes: archive.byteLength,
  sha256: createHash('sha256').update(archive).digest('hex'),
});
/** The real program (key, version, member), with tiny pins so the test never allocates a 110 MB archive. */
const install: typeof installPinnedProgram = async (kernel, program, gate) =>
  await installPinnedProgram(kernel, { ...program, releases: ['linux-x64', 'linux-arm64'].map(tiny) }, gate);

interface Options {
  served?: Uint8Array;
  uname?: string;
  versions?: Record<string, string>;
  /** A copy on the daemon's own PATH. */
  which?: string;
  /** A copy only in the folders an installer writes to (`~/.local/bin`), never on PATH. */
  local?: string;
  /** `printenv` and `uname` are refused, as for a plugin that did not declare them. */
  factsRefused?: boolean;
  existing?: boolean;
  configured?: string;
}

function world(options: Options = {}) {
  const files = new Map<string, Uint8Array>();
  if (options.existing === true) files.set(BINARY, new TextEncoder().encode('the good install'));
  const spawned: string[] = [];
  const homes = {
    resolve: (relative: string) => ({ ok: true as const, value: `/homes/${relative}` }),
    ensurePrivateDirectory: async () => {},
  };
  const downloads = {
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
  const kernel = {
    paths: {
      home: () => '/home/me',
      which: async (_name: string, asked?: { readonly directories?: readonly string[] }) => {
        if (asked?.directories === undefined) return options.which;
        return asked.directories.includes('/home/me/.local/bin') ? options.local : undefined;
      },
    },
    fetch: { request: async () => new Response((options.served ?? archive) as unknown as BodyInit) },
    roots: { root: (name: string) => (name === 'downloads' ? downloads : homes) },
    spawn: {
      run: async (program: string, args: readonly string[]) => {
        spawned.push(program);
        if (options.factsRefused === true && (program === 'uname' || program === 'printenv'))
          throw new Error('refused');
        if (program === 'uname')
          return { exitCode: 0, signal: null, stdout: options.uname ?? 'Linux x86_64\n', stderr: '' };
        if (program === 'printenv') return { exitCode: 1, signal: null, stdout: '', stderr: '' };
        const version = options.versions?.[program];
        if (args[0] !== '--version' || version === undefined) throw new Error('ENOENT');
        return { exitCode: 0, signal: null, stdout: `agy ${version}\n`, stderr: '' };
      },
      runBytes: async (program: string, args: readonly string[]) => {
        spawned.push(program);
        const listing = args[0] === '-tvzf';
        return {
          exitCode: 0,
          signal: null,
          stdout: new TextEncoder().encode(
            listing ? `-rwxr-xr-x 0/0 9 2026-01-01 00:00 ${ANTIGRAVITY_MEMBER}\n` : 'program',
          ),
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
  } as unknown as KernelPorts;
  const harness = antigravityHarness(
    kernel,
    () => ({
      permissionMode: 'skip',
      acp: false,
      ...(options.configured === undefined ? {} : { binary: options.configured }),
    }),
    () => undefined,
    install,
  );
  return { harness, files, spawned };
}
const installer = (w: ReturnType<typeof world>) => {
  const found = w.harness.runtime?.installer;
  if (found === undefined) throw new Error('Antigravity has no installer');
  return found;
};

describe('the Antigravity install', () => {
  test('it is a pinned installer, never a package-manager plan, and says where it downloads from', () => {
    const w = world();
    expect(w.harness.runtime?.install).toBeUndefined();
    expect(installer(w).command).toContain(ANTIGRAVITY_VERSION);
    expect(installer(w).command).toContain(ANTIGRAVITY_RELEASE_HOST);
    expect(installer(w).optIn).toBeUndefined();
  });
  test('a verified tarball installs, and only uname, tar and the program itself ever run (no vendor script, no agy install)', async () => {
    const w = world({ versions: { [CANDIDATE]: ANTIGRAVITY_VERSION } });
    expect(await installer(w).run()).toEqual({ installed: true });
    expect(new Set(w.spawned)).toEqual(new Set(['uname', 'tar', CANDIDATE]));
    expect(w.files.has(BINARY)).toBe(true);
    expect(w.files.has(CANDIDATE)).toBe(false);
  });
  test('a tarball with one flipped byte is refused: tar never runs and the old install stays', async () => {
    const flipped = new Uint8Array(archive);
    flipped[3] = (flipped[3] ?? 0) ^ 1;
    const w = world({ served: flipped, existing: true, versions: { [CANDIDATE]: ANTIGRAVITY_VERSION } });
    const done = await installer(w).run();
    expect(done.installed).toBe(false);
    expect(w.spawned).toEqual(['uname']);
    expect(new TextDecoder().decode(w.files.get(BINARY))).toBe('the good install');
  });
  test('a program that does not print exactly the pinned version is not an install', async () => {
    for (const version of ['1.5.25', '1.5.260', '2.5.26', `${ANTIGRAVITY_VERSION}-rc.1`]) {
      const w = world({ versions: { [CANDIDATE]: version } });
      expect((await installer(w).run()).installed).toBe(false);
    }
    expect((await installer(world({})).run()).installed).toBe(false);
  });
  test('a wrong-version candidate is never promoted: nothing is discoverable afterwards, and an earlier install survives', async () => {
    const fresh = world({ versions: { [CANDIDATE]: '1.5.25' } });
    const done: { readonly installed: boolean; readonly sentence?: string } = await installer(fresh).run();
    expect(done).toEqual({ installed: false, sentence: expect.stringContaining('does not run on this machine') });
    expect(fresh.files.has(BINARY)).toBe(false);
    expect(await fresh.harness.discover()).toMatchObject({ found: false });
    const earlier = world({ existing: true, versions: { [CANDIDATE]: '1.5.25' } });
    expect((await installer(earlier).run()).installed).toBe(false);
    expect(new TextDecoder().decode(earlier.files.get(BINARY))).toBe('the good install');
  });
  test('Windows and other machines get a plain refusal and nothing is downloaded', async () => {
    const w = world({ uname: 'MINGW64_NT-10.0 x86_64\n' });
    const done: { readonly installed: boolean; readonly sentence?: string } = await installer(w).run();
    expect(done).toEqual({ installed: false, sentence: expect.stringContaining('no pinned Antigravity release') });
    expect(w.spawned).toEqual(['uname']);
  });
});

describe('finding the Antigravity program', () => {
  test('the pinned private program wins over one on PATH, and `which` is never asked', async () => {
    const w = world({
      existing: true,
      which: '/usr/bin/agy',
      versions: { [BINARY]: ANTIGRAVITY_VERSION, '/usr/bin/agy': '1.4.0' },
    });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: BINARY,
      version: ANTIGRAVITY_VERSION,
      source: 'pinned',
    });
    expect(w.spawned).not.toContain('which');
  });
  test('the managed copy must report exactly the pinned version: a wrong one is passed over for PATH', async () => {
    const w = world({
      existing: true,
      which: '/usr/bin/agy',
      versions: { [BINARY]: '1.5.25', '/usr/bin/agy': '1.4.0' },
    });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: '/usr/bin/agy',
      version: '1.4.0',
      source: 'path',
    });
    const alone = world({ existing: true, versions: { [BINARY]: '1.5.25' } });
    expect(await alone.harness.discover()).toMatchObject({ found: false });
  });
  test('a configured binary wins over the pinned program, and names the only place searched', async () => {
    const w = world({
      existing: true,
      configured: '/opt/agy',
      versions: { [BINARY]: ANTIGRAVITY_VERSION, '/opt/agy': '1.9.0' },
    });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: '/opt/agy',
      version: '1.9.0',
      source: 'configured',
    });
    const missing = world({ existing: true, configured: '/opt/gone', versions: { [BINARY]: ANTIGRAVITY_VERSION } });
    expect(await missing.harness.discover()).toMatchObject({ found: false });
  });
  test('a copy a person put in ~/.local/bin is found though the daemon PATH never lists it', async () => {
    const w = world({ local: '/home/me/.local/bin/agy', versions: { '/home/me/.local/bin/agy': '1.5.7' } });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: '/home/me/.local/bin/agy',
      version: '1.5.7',
      source: 'path',
    });
    expect(w.spawned).not.toContain('which');
  });
  test('found nowhere is "not installed", never a throw, even when the machine facts cannot be read', async () => {
    for (const factsRefused of [false, true]) {
      const w = world({ factsRefused });
      expect(await w.harness.discover()).toMatchObject({ found: false });
      expect(w.spawned).not.toContain('which');
    }
  });
  test('with nothing installed by Ferretry, the person’s own copy on PATH is still found', async () => {
    const w = world({ which: '/usr/bin/agy', versions: { '/usr/bin/agy': '1.4.0' } });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: '/usr/bin/agy',
      version: '1.4.0',
      source: 'path',
    });
  });
  test('a pinned copy that ran is the one a launch uses (no second lookup)', async () => {
    const w = world({ existing: true, versions: { [BINARY]: ANTIGRAVITY_VERSION } });
    expect(await w.harness.runtime?.detect()).toMatchObject({ found: true, binary: BINARY });
  });
});

describe('the pinned release table and the manifest', () => {
  test('the version is exact and every URL is the vendor bucket, with a size and a 64-hex SHA-256', () => {
    expect(ANTIGRAVITY_VERSION).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(ANTIGRAVITY_PROGRAM.key).toBe('agy');
    expect(ANTIGRAVITY_PROGRAM.releases.map(release => release.target)).toEqual([
      'linux-x64',
      'linux-arm64',
      'darwin-x64',
      'darwin-arm64',
    ]);
    for (const release of ANTIGRAVITY_PROGRAM.releases) {
      expect(release.url.startsWith(`https://${ANTIGRAVITY_RELEASE_HOST}/${ANTIGRAVITY_RELEASE_BUCKET}/`)).toBe(true);
      expect(release.url).toContain(`/${ANTIGRAVITY_VERSION}-`);
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(release.bytes).toBeGreaterThan(1_000_000);
    }
  });
  test('the manifest asks for exactly what the install needs', () => {
    expect(manifest.permissions.network).toEqual([ANTIGRAVITY_RELEASE_HOST]);
    expect(manifest.permissions.roots).toEqual(['agent-homes', 'downloads']);
    // A declared name matches the program or its basename: the pinned program's own basename (`antigravity`) is what the
    // candidate check runs, so it must be named beside the `agy` a person's copy is called.
    expect([...manifest.permissions.spawn].sort()).toEqual([
      'agy',
      'antigravity',
      'env',
      'printenv',
      'script',
      'tar',
      'uname',
    ]);
    expect(manifest.permissions.which).toBe(true);
  });
});
