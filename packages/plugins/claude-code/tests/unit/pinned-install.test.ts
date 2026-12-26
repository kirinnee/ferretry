import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { installPinnedProgram, type PinnedRelease } from '@ferretry/core-ferrets/contract';
import { pinnedClaude, START_GRACE_MS, SWEEP_EVERY_MS } from '../../daemon/adapters/pinned-claude.ts';
import { CLAUDE_MEMBER, CLAUDE_PROGRAM, CLAUDE_VERSION } from '../../daemon/lib/release.ts';

const archive = new TextEncoder().encode('synthetic claude tarball');
const BINARY = `/downloads/claude-code/${CLAUDE_VERSION}/${CLAUDE_MEMBER}`;
const CANDIDATE = `/downloads/claude-code/${CLAUDE_VERSION}/candidate/${CLAUDE_MEMBER}`;
const tiny = (target: string): PinnedRelease => ({
  target,
  url: `https://registry.npmjs.org/@anthropic-ai/claude-code-${target}/-/claude-code-${target}-${CLAUDE_VERSION}.tgz`,
  bytes: archive.byteLength,
  sha256: createHash('sha256').update(archive).digest('hex'),
});
/** The real program (key, version, member), with tiny pins so the test never allocates a 200 MB archive. */
const install: typeof installPinnedProgram = async (kernel, program, gate) =>
  await installPinnedProgram(kernel, { ...program, releases: ['linux-x64', 'linux-arm64'].map(tiny) }, gate);

interface Options {
  served?: Uint8Array;
  uname?: string;
  versions?: Record<string, string>;
  existing?: boolean;
  /** A version of the pin that an earlier Ferretry installed, still on disk after a bump. */
  older?: string;
  /** The clock the sweep reads (milliseconds), moved by the test. */
  clock?: { now: number };
  /** What the process table says about a folder: a yes, a no, or `undefined` (cannot say). Asked folders are recorded. */
  running?: { answer: boolean | undefined; asked: string[] };
}

function world(options: Options = {}) {
  const files = new Map<string, Uint8Array>();
  if (options.existing === true) files.set(BINARY, new TextEncoder().encode('the good install'));
  const OLDER = `/downloads/claude-code/${options.older ?? ''}/${CLAUDE_MEMBER}`;
  if (options.older !== undefined) files.set(OLDER, new TextEncoder().encode('the earlier pin'));
  const spawned: string[] = [];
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
      for (const key of [...files.keys()]) if (key === path || key.startsWith(`${path}/`)) files.delete(key);
    },
    list: async (path: string) => [
      ...new Set(
        [...files.keys()]
          .filter(key => key.startsWith(`${path}/`))
          .map(key => key.slice(path.length + 1).split('/')[0] ?? ''),
      ),
    ],
  };
  const kernel = {
    fetch: { request: async () => new Response((options.served ?? archive) as unknown as BodyInit) },
    roots: { root: () => downloads },
    spawn: {
      run: async (program: string, args: readonly string[]) => {
        spawned.push(program);
        if (program === 'uname')
          return { exitCode: 0, signal: null, stdout: options.uname ?? 'Linux x86_64\n', stderr: '' };
        const version = options.versions?.[program];
        if (args[0] !== '--version' || version === undefined) throw new Error('ENOENT');
        return { exitCode: 0, signal: null, stdout: `${version} (Claude Code)\n`, stderr: '' };
      },
      runBytes: async (program: string, args: readonly string[]) => {
        spawned.push(program);
        const listing = args[0] === '-tvzf';
        return {
          exitCode: 0,
          signal: null,
          stdout: new TextEncoder().encode(
            listing ? `-rwxr-xr-x 0/0 9 2026-01-01 00:00 ${CLAUDE_MEMBER}\n` : 'program',
          ),
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
  } as unknown as KernelPorts;
  const clock = options.clock ?? { now: 0 };
  const running = options.running ?? { answer: false, asked: [] };
  const ports = {
    now: () => clock.now,
    runningFrom: async (folder: string) => {
      running.asked.push(folder);
      return running.answer;
    },
  };
  return { pinned: pinnedClaude(kernel, install, ports), files, spawned, clock, running };
}

describe('the pinned Claude Code release', () => {
  test('pins every platform the audit lists, each from the npm registry with a size and a SHA-256', () => {
    expect(CLAUDE_PROGRAM.key).toBe('claude-code');
    expect(CLAUDE_PROGRAM.releases.map(release => release.target)).toEqual([
      'linux-x64',
      'linux-arm64',
      'darwin-x64',
      'darwin-arm64',
    ]);
    for (const release of CLAUDE_PROGRAM.releases) {
      expect(release.url).toBe(
        `https://registry.npmjs.org/@anthropic-ai/claude-code-${release.target}/-/claude-code-${release.target}-${CLAUDE_VERSION}.tgz`,
      );
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(release.bytes).toBeGreaterThan(50_000_000);
    }
  });
});

describe('the Claude Code installer', () => {
  test('the sentence says what, from where and how big, with the exact version', () => {
    const { installer } = world().pinned;
    expect(installer.command).toContain(CLAUDE_VERSION);
    expect(installer.command).toContain('registry.npmjs.org');
    expect(installer.command).toMatch(/\d+ MB/u);
  });

  test('a failed install hands over a command a person can run for the SAME version, not the sentence', () => {
    const { installer } = world().pinned;
    expect(installer.manualCommand).toBe(`npm install -g @anthropic-ai/claude-code@${CLAUDE_VERSION}`);
    expect(installer.manualCommand).not.toBe(installer.command);
  });

  test('a verified tarball installs, and only uname, tar and the program itself ever run (no npm, no node)', async () => {
    const w = world({ versions: { [CANDIDATE]: CLAUDE_VERSION } });
    expect(await w.pinned.installer.installed()).toBeUndefined();
    expect(await w.pinned.installer.run()).toEqual({ installed: true });
    expect(new Set(w.spawned)).toEqual(new Set(['uname', 'tar', CANDIDATE]));
    expect(await w.pinned.installer.installed()).toBe(BINARY);
    expect(w.files.has(CANDIDATE)).toBe(false);
  });

  test('a tarball with one flipped byte is refused: tar never runs and the old install stays', async () => {
    const flipped = new Uint8Array(archive);
    flipped[3] = (flipped[3] ?? 0) ^ 1;
    const w = world({ served: flipped, existing: true, versions: { [CANDIDATE]: CLAUDE_VERSION } });
    const done = await w.pinned.installer.run();
    expect(done.installed).toBe(false);
    expect(w.spawned).toEqual(['uname']);
    expect(new TextDecoder().decode(w.files.get(BINARY))).toBe('the good install');
  });

  test('a program that does not print exactly the pinned version is never promoted (musl, wrong CPU, other release)', async () => {
    for (const version of ['2.1.336', '2.1.3370', `${CLAUDE_VERSION}-rc.1`]) {
      const w = world({ versions: { [CANDIDATE]: version } });
      const done = await w.pinned.installer.run();
      expect(done.installed).toBe(false);
      expect(done.reason).toContain('does not run on this machine');
      expect(w.files.has(BINARY)).toBe(false);
      expect(w.files.has(CANDIDATE)).toBe(false);
    }
    const broken = world({});
    expect((await broken.pinned.installer.run()).installed).toBe(false);
  });

  test('a wrong-version candidate leaves an earlier install exactly as it was', async () => {
    const w = world({ existing: true, versions: { [CANDIDATE]: '2.1.336' } });
    expect((await w.pinned.installer.run()).installed).toBe(false);
    expect(new TextDecoder().decode(w.files.get(BINARY))).toBe('the good install');
  });

  test('a machine with no pinned release gets a plain sentence and nothing is downloaded', async () => {
    const w = world({ uname: 'MINGW64_NT-10.0 x86_64\n' });
    const done = await w.pinned.installer.run();
    expect(done).toEqual({ installed: false, reason: expect.stringContaining('no pinned Claude Code release') });
    expect(w.spawned).toEqual(['uname']);
  });
});

describe('finding the pinned copy', () => {
  test('it is found only when on disk AND it prints exactly the pinned version', async () => {
    expect(await world({ versions: { [BINARY]: CLAUDE_VERSION } }).pinned.located()).toBeUndefined();
    expect(await world({ existing: true, versions: { [BINARY]: CLAUDE_VERSION } }).pinned.located()).toBe(BINARY);
    expect(await world({ existing: true, versions: { [BINARY]: '2.1.336' } }).pinned.located()).toBeUndefined();
    expect(await world({ existing: true }).pinned.located()).toBeUndefined();
  });
});

describe('after a pin bump (an earlier version is still on disk)', () => {
  const OLDER_VERSION = '2.1.300';
  const OLDER_PATH = `/downloads/claude-code/${OLDER_VERSION}/${CLAUDE_MEMBER}`;

  test('installed() answers the earlier copy, so Claude never reads "not installed" after an update', async () => {
    const w = world({ older: OLDER_VERSION });
    expect(await w.pinned.installer.installed()).toBe(OLDER_PATH);
  });

  test('the newest earlier copy wins, and a non-version folder is ignored', async () => {
    const w = world({ older: OLDER_VERSION });
    w.files.set(`/downloads/claude-code/2.1.9/${CLAUDE_MEMBER}`, new Uint8Array([1]));
    w.files.set(`/downloads/claude-code/candidate/${CLAUDE_MEMBER}`, new Uint8Array([1]));
    expect(await w.pinned.installer.installed()).toBe(OLDER_PATH);
  });

  test('located() keeps launching on the earlier copy and reinstalls the NEW pin once, in the background', async () => {
    const w = world({ older: OLDER_VERSION, versions: { [OLDER_PATH]: OLDER_VERSION, [CANDIDATE]: CLAUDE_VERSION } });
    expect(await w.pinned.located()).toBe(OLDER_PATH);
    expect(await w.pinned.located()).toBe(OLDER_PATH);
    await w.pinned.refreshed();
    expect(w.spawned.filter(program => program === 'uname')).toHaveLength(1);
    expect(w.files.has(BINARY)).toBe(true);
    expect(await w.pinned.installer.installed()).toBe(BINARY);
  });

  test('a reinstall that fails leaves the earlier copy in place and working', async () => {
    const w = world({ older: OLDER_VERSION, versions: { [OLDER_PATH]: OLDER_VERSION, [CANDIDATE]: '2.1.1' } });
    expect(await w.pinned.located()).toBe(OLDER_PATH);
    await w.pinned.refreshed();
    expect(w.files.has(OLDER_PATH)).toBe(true);
    expect(w.files.has(BINARY)).toBe(false);
    expect(await w.pinned.located()).toBe(OLDER_PATH);
  });

  test('with nothing ever installed, nothing is downloaded by a lookup', async () => {
    const w = world({ versions: { [CANDIDATE]: CLAUDE_VERSION } });
    expect(await w.pinned.located()).toBeUndefined();
    await w.pinned.refreshed();
    expect(w.spawned).toEqual([]);
  });

  test('the current pin, once there, is used as it is and starts no reinstall', async () => {
    const w = world({ existing: true, older: OLDER_VERSION, versions: { [BINARY]: CLAUDE_VERSION } });
    expect(await w.pinned.located()).toBe(BINARY);
    await w.pinned.refreshed();
    expect(w.spawned).toEqual([BINARY]);
  });
});

describe('nothing is removed under a running ferret or a start under way', () => {
  const OLDER_VERSION = '2.1.337';
  const OLDER_PATH = `/downloads/claude-code/${OLDER_VERSION}/${CLAUDE_MEMBER}`;
  const OLDER_FOLDER = `/downloads/claude-code/${OLDER_VERSION}`;
  const versions = { [OLDER_PATH]: OLDER_VERSION, [CANDIDATE]: CLAUDE_VERSION, [BINARY]: CLAUDE_VERSION };

  test('a start under way keeps the earlier folder: the copy a lookup just handed out is not removed when the download ends', async () => {
    const w = world({ older: OLDER_VERSION, versions });
    expect(await w.pinned.located()).toBe(OLDER_PATH);
    await w.pinned.refreshed();
    expect(w.files.has(BINARY)).toBe(true);
    expect(w.files.has(OLDER_PATH)).toBe(true);
    // The grace is over and nothing runs from the folder: the next look removes it.
    w.clock.now += START_GRACE_MS + 1;
    expect(await w.pinned.located()).toBe(BINARY);
    await w.pinned.refreshed();
    expect(w.files.has(OLDER_PATH)).toBe(false);
    expect(w.running.asked).toEqual([OLDER_FOLDER]);
  });

  test('a live process that runs from the earlier folder keeps it, however long ago the last start was', async () => {
    const w = world({ older: OLDER_VERSION, versions, running: { answer: true, asked: [] } });
    expect(await w.pinned.located()).toBe(OLDER_PATH);
    w.clock.now += START_GRACE_MS * 10;
    await w.pinned.refreshed();
    w.clock.now += SWEEP_EVERY_MS + 1;
    expect(await w.pinned.located()).toBe(BINARY);
    await w.pinned.refreshed();
    expect(w.files.has(OLDER_PATH)).toBe(true);
    expect(w.running.asked.length).toBeGreaterThan(0);
    // The ferret ends: a later look, no sooner than the sweep interval, removes the folder.
    w.running.answer = false;
    w.clock.now += SWEEP_EVERY_MS + 1;
    expect(await w.pinned.located()).toBe(BINARY);
    await w.pinned.refreshed();
    expect(w.files.has(OLDER_PATH)).toBe(false);
  });

  test('a process table that cannot be read keeps the folder', async () => {
    const w = world({ older: OLDER_VERSION, versions, running: { answer: undefined, asked: [] } });
    expect(await w.pinned.located()).toBe(OLDER_PATH);
    w.clock.now += START_GRACE_MS + 1;
    await w.pinned.refreshed();
    w.clock.now += SWEEP_EVERY_MS + 1;
    expect(await w.pinned.located()).toBe(BINARY);
    await w.pinned.refreshed();
    expect(w.files.has(OLDER_PATH)).toBe(true);
  });

  test('the next daemon start looks again: the new pin on disk, an earlier folder left, nobody running from it', async () => {
    const w = world({ older: OLDER_VERSION, existing: true, versions });
    expect(await w.pinned.located()).toBe(BINARY);
    await w.pinned.refreshed();
    expect(w.files.has(OLDER_PATH)).toBe(false);
    expect(w.spawned.filter(program => program === 'uname')).toHaveLength(0);
  });

  test('a folder is looked at no more than once per interval while a process holds it', async () => {
    const w = world({ older: OLDER_VERSION, existing: true, versions, running: { answer: true, asked: [] } });
    for (let look = 0; look < 5; look += 1) {
      expect(await w.pinned.located()).toBe(BINARY);
      await w.pinned.refreshed();
    }
    expect(w.running.asked).toHaveLength(1);
  });
});
