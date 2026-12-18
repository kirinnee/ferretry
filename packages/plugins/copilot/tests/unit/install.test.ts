import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { installPinnedProgram, type PinnedRelease } from '@ferretry/core-ferrets/contract';
import { COPILOT_RELEASE_HOST } from '../../contract/index.ts';
import { copilotHarness } from '../../daemon/harness.ts';
import { COPILOT_MEMBER, COPILOT_PROGRAM, COPILOT_VERSION } from '../../daemon/lib/release.ts';

const archive = new TextEncoder().encode('synthetic copilot tarball');
const BINARY = `/downloads/copilot/${COPILOT_VERSION}/${COPILOT_MEMBER}`;
const CANDIDATE = `/downloads/copilot/${COPILOT_VERSION}/candidate/${COPILOT_MEMBER}`;
const tiny = (target: string): PinnedRelease => ({
  target,
  url: `https://${COPILOT_RELEASE_HOST}/@github/copilot-${target}/-/copilot-${target}-${COPILOT_VERSION}.tgz`,
  bytes: archive.byteLength,
  sha256: createHash('sha256').update(archive).digest('hex'),
});
/** The real program (key, version, member), with tiny pins so the test never allocates a 170 MB archive. */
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
        return { exitCode: 0, signal: null, stdout: `GitHub Copilot CLI ${version}.\n`, stderr: '' };
      },
      runBytes: async (program: string, args: readonly string[]) => {
        spawned.push(program);
        const listing = args[0] === '-tvzf';
        return {
          exitCode: 0,
          signal: null,
          stdout: new TextEncoder().encode(
            listing ? `-rwxr-xr-x 0/0 9 2026-01-01 00:00 ${COPILOT_MEMBER}\n` : 'program',
          ),
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
  } as unknown as KernelPorts;
  const harness = copilotHarness(
    kernel,
    () => ({ permissionMode: 'skip', ...(options.configured === undefined ? {} : { binary: options.configured }) }),
    async () => ({ choices: [] }),
    undefined,
    install,
    () => undefined,
    { asked: async () => undefined, liveOn: () => true },
  );
  return { harness, files, spawned };
}
const installer = (w: ReturnType<typeof world>) => {
  const found = w.harness.runtime?.installer;
  if (found === undefined) throw new Error('Copilot has no installer');
  return found;
};

describe('the Copilot install', () => {
  test('it is a pinned installer and never a package-manager plan', () => {
    const w = world();
    expect(w.harness.runtime?.install).toBeUndefined();
    expect(installer(w).command).toContain(COPILOT_VERSION);
    expect(installer(w).command).toContain(COPILOT_RELEASE_HOST);
  });
  test('a verified tarball installs, and only uname, tar and the program itself ever run (no npm, no node)', async () => {
    const w = world({ versions: { [CANDIDATE]: COPILOT_VERSION } });
    expect(await installer(w).run()).toEqual({ installed: true });
    expect(new Set(w.spawned)).toEqual(new Set(['uname', 'tar', CANDIDATE]));
    expect(w.files.has(BINARY)).toBe(true);
    expect(w.files.has(CANDIDATE)).toBe(false);
  });
  test('a tarball with one flipped byte is refused: tar never runs and the old install stays', async () => {
    const flipped = new Uint8Array(archive);
    flipped[3] = (flipped[3] ?? 0) ^ 1;
    const w = world({ served: flipped, existing: true, versions: { [CANDIDATE]: COPILOT_VERSION } });
    const done = await installer(w).run();
    expect(done.installed).toBe(false);
    expect(w.spawned).toEqual(['uname']);
    expect(new TextDecoder().decode(w.files.get(BINARY))).toBe('the good install');
  });
  test('a program that does not print exactly the pinned version is not an install', async () => {
    for (const version of ['1.0.120', '1.0.1210', '2.0.121', `${COPILOT_VERSION}+build.7`, `${COPILOT_VERSION}-rc.1`]) {
      const w = world({ versions: { [CANDIDATE]: version } });
      expect((await installer(w).run()).installed).toBe(false);
    }
    const broken = world({});
    expect((await installer(broken).run()).installed).toBe(false);
  });
  test('a wrong-version candidate is never promoted: nothing is discoverable afterwards, and an earlier install survives', async () => {
    const fresh = world({ versions: { [CANDIDATE]: '1.0.120' }, which: undefined });
    const done: { readonly installed: boolean; readonly sentence?: string } = await installer(fresh).run();
    expect(done).toEqual({
      installed: false,
      sentence: expect.stringContaining('does not run on this machine'),
    });
    expect(fresh.files.has(BINARY)).toBe(false);
    expect(fresh.files.has(CANDIDATE)).toBe(false);
    expect(await fresh.harness.discover()).toMatchObject({ found: false });
    const earlier = world({ existing: true, versions: { [CANDIDATE]: '1.0.120' } });
    expect((await installer(earlier).run()).installed).toBe(false);
    expect(new TextDecoder().decode(earlier.files.get(BINARY))).toBe('the good install');
  });
  test('Windows and other machines get a plain refusal and nothing is downloaded', async () => {
    const w = world({ uname: 'MINGW64_NT-10.0 x86_64\n' });
    const done: { readonly installed: boolean; readonly sentence?: string } = await installer(w).run();
    expect(done).toEqual({
      installed: false,
      sentence: expect.stringContaining('no pinned GitHub Copilot CLI release'),
    });
    expect(w.spawned).toEqual(['uname']);
  });
});

describe('finding the Copilot program', () => {
  test('the pinned private program wins over one on PATH', async () => {
    const w = world({
      existing: true,
      which: '/usr/bin/copilot',
      versions: { [BINARY]: COPILOT_VERSION, '/usr/bin/copilot': '0.9.0' },
    });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: BINARY,
      version: COPILOT_VERSION,
      source: 'pinned',
    });
    expect(w.spawned).not.toContain('which');
  });
  test('the managed copy must report exactly the pinned version: a wrong one (or a build suffix) is passed over for PATH', async () => {
    for (const printed of ['1.0.120', `${COPILOT_VERSION}+build.7`]) {
      const w = world({
        existing: true,
        which: '/usr/bin/copilot',
        versions: { [BINARY]: printed, '/usr/bin/copilot': '1.0.50' },
      });
      expect(await w.harness.discover()).toEqual({
        found: true,
        binary: '/usr/bin/copilot',
        version: '1.0.50',
        source: 'path',
      });
    }
    const alone = world({ existing: true, versions: { [BINARY]: '1.0.120' } });
    expect(await alone.harness.discover()).toMatchObject({ found: false });
  });
  test('the full version token is kept, build metadata included', async () => {
    const w = world({ which: '/usr/bin/copilot', versions: { '/usr/bin/copilot': '1.0.50-rc.1+abc.9' } });
    expect(await w.harness.discover()).toMatchObject({ version: '1.0.50-rc.1+abc.9' });
  });
  test('a configured binary wins over the pinned program', async () => {
    const w = world({
      existing: true,
      configured: '/opt/copilot',
      versions: { [BINARY]: COPILOT_VERSION, '/opt/copilot': '1.5.0' },
    });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: '/opt/copilot',
      version: '1.5.0',
      source: 'configured',
    });
  });
  test('a copy a person put in ~/.local/bin is found though the daemon PATH never lists it', async () => {
    const w = world({ local: '/home/me/.local/bin/copilot', versions: { '/home/me/.local/bin/copilot': '1.0.50' } });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: '/home/me/.local/bin/copilot',
      version: '1.0.50',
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
    const w = world({ which: '/usr/bin/copilot', versions: { '/usr/bin/copilot': '1.0.50' } });
    expect(await w.harness.discover()).toEqual({
      found: true,
      binary: '/usr/bin/copilot',
      version: '1.0.50',
      source: 'path',
    });
  });
});

describe('the pinned release table', () => {
  test('the version is exact and every URL is the registry tarball of that exact version, with a size and a 64-hex SHA-256', () => {
    expect(COPILOT_VERSION).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(COPILOT_PROGRAM.releases.map(release => release.target)).toEqual([
      'linux-x64',
      'linux-arm64',
      'darwin-x64',
      'darwin-arm64',
    ]);
    for (const release of COPILOT_PROGRAM.releases) {
      expect(release.url).toBe(
        `https://${COPILOT_RELEASE_HOST}/@github/copilot-${release.target}/-/copilot-${release.target}-${COPILOT_VERSION}.tgz`,
      );
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(release.bytes).toBeGreaterThan(1_000_000);
    }
  });
});
