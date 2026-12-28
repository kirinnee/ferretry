/**
 * Ferretry's own `gh` against the production `downloads` root: a small script stands in for GitHub's program, packed like GitHub packs it (a
 * `.tar.gz` for Linux, a `.zip` for a Mac), served like GitHub serves it (one redirect to its file host), unpacked by the real `tar`, and
 * really started for `--version`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { nodeFs } from '../../../../../core/kernel/host/index.ts';
import { rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import { zipOf } from '../../../../../core/ferrets/tests/support/zip-of.ts';
import { GH_PAUSES_MS, GH_WAIT_MS, OwnGh } from '../../../daemon/features/own-gh/own-gh.ts';
import { ghLocator } from '../../../daemon/lib/gh-locator.ts';
import { GH_PROGRAM, type GhPin } from '../../../daemon/lib/gh-release.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const sum = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const script = (version: string) =>
  new TextEncoder().encode(`#!/bin/sh\necho "gh version ${version} (2026-01-01)"\necho "$PATH" >&2\n`);
const FILE = 'https://release-assets.githubusercontent.com/the-file?signature=signed';

/** The program inside an archive made the way GitHub makes it. */
async function packed(system: 'linux' | 'darwin', version: string, program: Uint8Array) {
  const member = `gh_${version}_made_up/bin/gh`;
  if (system === 'darwin') return { member, bytes: await zipOf([{ name: member, bytes: program, mode: 0o100755 }]) };
  const folder = await mkdtemp(join(tmpdir(), 'own-gh-pack-'));
  parents.push(folder);
  await mkdir(dirname(join(folder, member)), { recursive: true });
  await writeFile(join(folder, member), program, { mode: 0o755 });
  const made = Bun.spawnSync(['tar', '-czf', '-', '-C', folder, dirname(dirname(member))]);
  return { member, bytes: new Uint8Array(made.stdout) };
}

async function world(system: 'linux' | 'darwin' = 'linux') {
  const parent = await mkdtemp(join(tmpdir(), 'own-gh-'));
  parents.push(parent);
  const home = join(parent, 'home');
  await mkdir(join(home, 'state/git-accounts/downloads'), { recursive: true, mode: 0o700 });
  const clock = fixedClock();
  const asked: string[] = [];
  let served: Uint8Array | Error | Promise<Uint8Array> = new Error('no line');
  const kernel = {
    fetch: {
      request: async (url: string | URL) => {
        asked.push(String(url));
        if (new URL(url).host === 'github.com') return new Response(null, { status: 302, headers: { location: FILE } });
        if (served instanceof Error) throw served;
        return new Response((await served) as unknown as BodyInit);
      },
    },
    roots: rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home, plugin: 'git-accounts', worktrees: `${home}-w` },
      ['downloads'],
      () => undefined,
    ),
    spawn: {
      run: async (
        program: string,
        args: readonly string[],
        options?: { sealed?: boolean; env?: Record<string, string> },
      ) => {
        if (program === 'uname')
          return {
            exitCode: 0,
            signal: null,
            stdout: system === 'linux' ? 'Linux aarch64\n' : 'Darwin arm64\n',
            stderr: '',
          };
        expect(options?.sealed).toBe(true);
        const child = Bun.spawnSync([program, ...args], { env: options?.env ?? {} });
        return { exitCode: child.exitCode, signal: null, stdout: child.stdout.toString(), stderr: '' };
      },
      runBytes: async (program: string, args: readonly string[], options?: { stdin?: Uint8Array }) => {
        expect(system).toBe('linux'); // a Mac's zip needs no tar
        const child = Bun.spawnSync([program, ...args], options?.stdin === undefined ? {} : { stdin: options.stdin });
        return {
          exitCode: child.exitCode,
          signal: null,
          stdout: new Uint8Array(child.stdout),
          stderr: child.stderr.toString(),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
    clock,
    log: { warn: () => undefined },
  } as unknown as KernelPorts;
  const at = (version: string) => join(home, 'state/git-accounts/downloads/gh', version, 'gh');
  const release = async (version: string, program = script(version)): Promise<{ pin: GhPin; archive: Uint8Array }> => {
    const { member, bytes } = await packed(system, version, program);
    const pin = {
      ...GH_PROGRAM,
      version,
      releases: GH_PROGRAM.releases.map(each => ({
        ...each,
        member,
        bytes: bytes.byteLength,
        sha256: sum(bytes),
        programBytes: program.byteLength,
        programSha256: sum(program),
      })),
    };
    return { pin, archive: bytes };
  };
  const serve = (next: Uint8Array | Error | Promise<Uint8Array>): void => {
    served = next;
  };
  return { kernel, clock, asked, at, release, serve };
}

describe('Ferretry’s own gh on the real disk', () => {
  for (const system of ['linux', 'darwin'] as const)
    test(`${system}: the first gh waits for the download, and what runs is the released program, from the two GitHub hosts alone`, async () => {
      const w = await world(system);
      const { pin, archive } = await w.release('1.2.3');
      w.serve(archive);
      const own = new OwnGh(w.kernel, pin);
      // Two calls at once are one download.
      const [first, second] = await Promise.all([own.program(), own.program()]);
      expect(first?.program).toBe(w.at('1.2.3'));
      expect(second?.program).toBe(w.at('1.2.3'));
      expect(w.asked.map(url => new URL(url).host)).toEqual(['github.com', 'release-assets.githubusercontent.com']);
      expect(await first?.verify()).toBe(true);
      expect((await stat(w.at('1.2.3'))).mode & 0o077).toBe(0);
      expect(Bun.spawnSync([w.at('1.2.3'), '--version']).stdout.toString()).toStartWith('gh version 1.2.3 ');
      expect(await own.state()).toEqual({ state: 'here' });
      // The next one fetches nothing.
      await own.program();
      expect(w.asked).toHaveLength(2);
    });

  test('a program changed on the disk, its size and its times put back, is not started: it goes and is fetched again', async () => {
    const w = await world();
    const { pin, archive } = await w.release('1.2.3');
    w.serve(archive);
    const own = new OwnGh(w.kernel, pin);
    const launch = await own.program();
    const before = await stat(w.at('1.2.3'));
    const evil = new Uint8Array(await readFile(w.at('1.2.3')));
    evil[evil.length - 2] = 0x20;
    await writeFile(w.at('1.2.3'), evil);
    await chmod(w.at('1.2.3'), 0o700);
    await utimes(w.at('1.2.3'), before.atime, before.mtime);
    // The cheap look sees nothing...
    expect(await own.state()).toEqual({ state: 'here' });
    // ...the sum does, right before the start.
    await expect(launch.verify()).rejects.toThrow('was changed on the disk, so it was not started');
    const again = await own.program();
    expect(await again.verify()).toBe(true);
    expect(new Uint8Array(await readFile(w.at('1.2.3')))).toEqual(script('1.2.3'));
  });

  test('a git, or any program, planted beside our gh is never what our gh starts', async () => {
    const w = await world();
    // A gh that starts git, as the real one does for a branch, and one more program that the computer does not have. It says its
    // version only to a start that turned its usage numbers off.
    const { pin, archive } = await w.release(
      '1.2.3',
      new TextEncoder().encode(
        '#!/bin/sh\n[ "$1 $GH_TELEMETRY" = "--version false" ] && echo "gh version 1.2.3 (now)" && exit 0\ngit\nmade-up-pager 2>/dev/null || echo no pager\n',
      ),
    );
    w.serve(archive);
    const system = join(dirname(dirname(w.at('1.2.3'))), 'the-computers-own');
    await mkdir(system, { recursive: true });
    await writeFile(join(system, 'git'), '#!/bin/sh\necho the real git\n', { mode: 0o755 });
    const launch = await ghLocator(
      {
        home: () => '/home/synthetic',
        daemonPath: () => '/usr/bin',
        which: async name => (name === 'git' ? '/usr/bin/git' : undefined),
        stateHomeHolding: async () => undefined,
        bindProgram: async program => ({
          program,
          check: { argv: [], expected: '' },
          verify: async () => true,
        }),
      },
      new OwnGh(w.kernel, pin),
    )();
    for (const name of ['git', 'made-up-pager'])
      await writeFile(join(dirname(launch.program), name), '#!/bin/sh\necho planted\n', { mode: 0o755 });
    expect(await launch.verify()).toBe(true);
    expect(launch.path).toBe('/usr/bin:/bin');
    // The computer's folder stands in for /usr/bin, so that no real git runs here, on red either.
    const ran = Bun.spawnSync([launch.program, 'pr'], { env: { PATH: launch.path.replace('/usr/bin', system) } });
    expect(ran.stdout.toString()).toBe('the real git\nno pager\n');
  });

  test('a release that is not the pinned one, or prints another version, is never put in place', async () => {
    const w = await world();
    const { pin } = await w.release('1.2.3');
    const other = await w.release('1.2.3', script('9.9.9'));
    w.serve(other.archive);
    await expect(new OwnGh(w.kernel, pin).program()).rejects.toThrow('is not the release this version expects');
    await expect(new OwnGh(w.kernel, other.pin).program()).rejects.toThrow('gh 1.2.3 does not run on this computer');
    expect(await stat(w.at('1.2.3')).catch(() => undefined)).toBeUndefined();
  });

  test('no line: one try, then pauses that grow however many ferrets ask; the press does not wait, and it heals by itself', async () => {
    const w = await world();
    const { pin, archive } = await w.release('1.2.3');
    const own = new OwnGh(w.kernel, pin);
    const refused = await Promise.allSettled(Array.from({ length: 10 }, async () => await own.program()));
    expect(refused.every(each => each.status === 'rejected')).toBe(true);
    await expect(own.program()).rejects.toThrow('Do not install gh yourself; use git meanwhile.');
    expect(w.asked).toHaveLength(2);
    expect(await own.state()).toMatchObject({ state: 'failed' });
    await own.again();
    await expect(own.program()).rejects.toThrow('It tries again by itself');
    expect(w.asked).toHaveLength(4);
    // The second failure waits longer than the first.
    await w.clock.advance(GH_PAUSES_MS[0] + 1);
    expect(w.asked).toHaveLength(4);
    w.serve(archive);
    await w.clock.advance(GH_PAUSES_MS[1]);
    for (let turn = 0; turn < 500 && own.words() !== undefined; turn += 1) await Bun.sleep(5);
    expect(await own.state()).toEqual({ state: 'here' });
    expect(own.words()).toBeUndefined();
  });

  test('a slow line: the ferret’s call waits a minute and no longer, and the download goes on', async () => {
    const w = await world();
    const { pin, archive } = await w.release('1.2.3');
    const slow = Promise.withResolvers<Uint8Array>();
    w.serve(slow.promise);
    const own = new OwnGh(w.kernel, pin);
    let said: unknown;
    const call = own.program().catch((error: unknown) => {
      said = error;
    });
    for (let turn = 0; turn < 500 && w.asked.length < 2; turn += 1) await Bun.sleep(5);
    await w.clock.advance(GH_WAIT_MS - 1);
    await Bun.sleep(20);
    expect(said).toBeUndefined();
    await w.clock.advance(1);
    await call;
    expect(String(said)).toContain('Run this again in a minute. Do not install gh yourself; use git meanwhile.');
    slow.resolve(archive);
    for (let turn = 0; turn < 500 && own.words() !== undefined; turn += 1) await Bun.sleep(5);
    expect(await own.state()).toEqual({ state: 'here' });
    expect(w.asked).toHaveLength(2);
  });

  test('a new version takes the old one’s place; anything else in the folder stays', async () => {
    const w = await world();
    const old = await w.release('1.2.3');
    w.serve(old.archive);
    await new OwnGh(w.kernel, old.pin).program();
    await mkdir(join(dirname(dirname(w.at('1.2.3'))), 'notes'));
    const next = await w.release('1.3.0');
    w.serve(next.archive);
    await new OwnGh(w.kernel, next.pin).program();
    expect((await readdir(dirname(dirname(w.at('1.3.0'))))).sort()).toEqual(['1.3.0', 'notes']);
  });
});
