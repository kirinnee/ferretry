import { createHash } from 'node:crypto';
import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installPinnedProgram } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { bunSpawn } from '../../../../core/kernel/host/adapters/process.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { pinnedClaude, START_GRACE_MS, SWEEP_EVERY_MS } from '../../daemon/adapters/pinned-claude.ts';
import { runningFrom } from '../../daemon/adapters/running-from.ts';
import { CLAUDE_MEMBER, CLAUDE_PROGRAM, CLAUDE_VERSION } from '../../daemon/lib/release.ts';

/**
 * The pinned Claude Code install, found and refreshed over the REAL parts: the production roots over a real folder, the
 * production spawn adapter and the real system `tar`, with a tarball in the real layout (`package/claude`) whose program is a
 * script that prints a version. Only the registry is faked (the bytes it serves), and the pin's size and SHA-256 are the
 * synthetic tarball's, so the test never fetches 200 MB. No sign-in, no real network, no real `claude`.
 */
const parents: string[] = [];
afterAll(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function run(program: string, args: readonly string[]): Promise<Uint8Array> {
  const child = Bun.spawn([program, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [out, , code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${program} failed`);
  return new Uint8Array(out);
}

/**
 * A program that prints its version, and with `--hold` stays alive (a running ferret) until it is ended.
 * The held shell ends its own `sleep` when it is told to stop, so nothing is left running after the test.
 */
const program = (printed: string): string =>
  `#!/bin/sh\nif [ "$1" = --hold ]; then sleep 120 & trap 'kill $!; exit 0' TERM; wait $!; exit 0; fi\necho "${printed} (Claude Code)"\n`;

/** A machine: real downloads root, real spawn, and a registry that serves a tarball whose `claude` prints `printed`. */
async function world(printed: string = CLAUDE_VERSION, table?: () => Promise<boolean | undefined>) {
  const parent = await mkdtemp(join(tmpdir(), 'fy-claude-pin-'));
  parents.push(parent);
  const tree = join(parent, 'tree', CLAUDE_MEMBER.slice(0, CLAUDE_MEMBER.lastIndexOf('/')));
  await mkdir(tree, { recursive: true });
  await writeFile(join(tree, 'claude'), program(printed));
  await chmod(join(tree, 'claude'), 0o755);
  const archive = await run('tar', ['-czf', '-', '-C', join(parent, 'tree'), 'package']);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const home = join(parent, 'home');
  const downloads = join(home, 'state/claude-code/downloads');
  // The kernel makes each internal root's base at boot, private.
  await mkdir(downloads, { recursive: true, mode: 0o700 });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'claude-code', worktrees: `${home}-w` },
    ['downloads'],
    () => undefined,
  );
  const kernel = {
    fetch: { request: async () => new Response(archive as unknown as BodyInit) },
    roots,
    spawn: bunSpawn({ PATH: process.env.PATH ?? '' }, () => undefined, {}, { PATH: process.env.PATH ?? '' }),
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  /** The real installer over the pin with every platform's size and hash replaced by the synthetic tarball's. */
  const install: typeof installPinnedProgram = async (ports, pin, gate) =>
    await installPinnedProgram(
      ports,
      { ...pin, releases: pin.releases.map(release => ({ ...release, bytes: archive.byteLength, sha256 })) },
      gate,
    );
  /** An earlier Ferretry's install: a version folder holding a program that prints `version`. */
  const leaveEarlier = async (folder: string, version = folder): Promise<string> => {
    const directory = join(downloads, CLAUDE_PROGRAM.key, folder, 'package');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'claude'), program(version));
    await chmod(join(directory, 'claude'), 0o755);
    return join(directory, 'claude');
  };
  /** The version folders that hold a program (the installer leaves its empty candidate folder behind, which is no copy). */
  const folders = async () => {
    const names = await readdir(join(downloads, CLAUDE_PROGRAM.key)).catch(() => [] as string[]);
    const held = await Promise.all(
      names.map(async name =>
        (await stat(join(downloads, CLAUDE_PROGRAM.key, name, CLAUDE_MEMBER)).catch(() => undefined))?.isFile() === true
          ? name
          : undefined,
      ),
    );
    return held.filter(name => name !== undefined).toSorted();
  };
  // The kernel's clock is moved by the test; the process table is the REAL one (`ps`, by absolute path).
  const clock = { now: 0 };
  return {
    pinned: pinnedClaude(kernel, install, {
      now: () => clock.now,
      ...(table === undefined ? {} : { runningFrom: table }),
    }),
    downloads,
    leaveEarlier,
    folders,
    clock,
  };
}

describe('the pinned Claude Code copy, on a real disk', () => {
  test('a machine that never installed one finds nothing, downloads nothing, and says what the installer would do', async () => {
    const w = await world();

    expect(await w.pinned.located()).toBeUndefined();
    expect(await w.pinned.installer.installed()).toBeUndefined();
    await w.pinned.refreshed();

    expect(await w.folders()).toEqual([]);
    expect(w.pinned.version).toBe(CLAUDE_VERSION);
    expect(w.pinned.installer.command).toContain(`Claude Code ${CLAUDE_VERSION} from registry.npmjs.org`);
    expect(w.pinned.installer.manualCommand).toBe(`npm install -g @anthropic-ai/claude-code@${CLAUDE_VERSION}`);
  });

  test('installs the verified tarball, finds the executable copy as the pinned one, and leaves no candidate program', async () => {
    const w = await world();

    expect(await w.pinned.installer.run()).toEqual({ installed: true });

    const path = (await w.pinned.installer.installed()) as string;
    expect(path).toBe(join(w.downloads, CLAUDE_PROGRAM.key, CLAUDE_VERSION, CLAUDE_MEMBER));
    expect((await stat(path)).mode & 0o111).not.toBe(0);
    expect(await w.pinned.located()).toBe(path);
    expect(await w.folders()).toEqual([CLAUDE_VERSION]);
    expect(
      await stat(join(w.downloads, CLAUDE_PROGRAM.key, CLAUDE_VERSION, 'candidate', CLAUDE_MEMBER)).catch(
        () => undefined,
      ),
    ).toBeUndefined();
  });

  test('a program that prints another version is refused with a sentence: nothing is found and no program stays on disk', async () => {
    const w = await world('2.1.1');

    const done = await w.pinned.installer.run();

    expect(done).toEqual({ installed: false, reason: expect.stringContaining('does not run on this machine') });
    expect(await w.pinned.installer.installed()).toBeUndefined();
    expect(await w.pinned.located()).toBeUndefined();
    expect(await w.folders()).toEqual([]);
  });

  test('a copy on disk that prints a different version than the pin is not the pinned copy', async () => {
    const w = await world();
    await w.leaveEarlier(CLAUDE_VERSION, '2.1.1');

    expect(await w.pinned.installer.installed()).toBe(
      join(w.downloads, CLAUDE_PROGRAM.key, CLAUDE_VERSION, CLAUDE_MEMBER),
    );
    expect(await w.pinned.located()).toBeUndefined();
  });
});

describe('after a pin bump, on a real disk', () => {
  test('the newest earlier copy (by number, not by text) is answered as installed, folders that are not versions are ignored', async () => {
    const w = await world();
    const newest = await w.leaveEarlier('2.1.300');
    await w.leaveEarlier('2.1.9');
    await w.leaveEarlier('1.9.999');
    await mkdir(join(w.downloads, CLAUDE_PROGRAM.key, 'candidate/package'), { recursive: true });
    // A version folder whose program is gone (a folder in its place) is no copy at all.
    await mkdir(join(w.downloads, CLAUDE_PROGRAM.key, '2.1.400', CLAUDE_MEMBER), { recursive: true });

    expect(await w.pinned.installer.installed()).toBe(newest);
  });

  test('two folders that spell the same version (2.1.9 and 2.1.09) are the same age: one of them is answered, none is skipped', async () => {
    const w = await world();
    const plain = await w.leaveEarlier('2.1.9');
    const padded = await w.leaveEarlier('2.1.09', '2.1.9');

    expect([plain, padded]).toContain((await w.pinned.installer.installed()) as string);
    expect(await w.pinned.located()).toBeOneOf([plain, padded]);
  });

  test('a lookup keeps launching the earlier copy, reinstalls the new pin once, then sweeps the earlier folders', async () => {
    const w = await world();
    const earlier = await w.leaveEarlier('2.1.300');
    await w.leaveEarlier('2.1.9');

    expect(await w.pinned.located()).toBe(earlier);
    expect(await w.pinned.located()).toBe(earlier);
    await w.pinned.refreshed();
    // The start that was just handed the earlier copy may not have reached exec yet: both folders stay for the grace.
    expect(await w.folders()).toEqual(['2.1.300', CLAUDE_VERSION, '2.1.9']);
    w.clock.now += START_GRACE_MS + 1;
    expect(await w.pinned.located()).toBe(join(w.downloads, CLAUDE_PROGRAM.key, CLAUDE_VERSION, CLAUDE_MEMBER));
    await w.pinned.refreshed();

    expect(await w.folders()).toEqual([CLAUDE_VERSION]);
    const now = join(w.downloads, CLAUDE_PROGRAM.key, CLAUDE_VERSION, CLAUDE_MEMBER);
    expect(await w.pinned.located()).toBe(now);
    expect(await w.pinned.installer.installed()).toBe(now);
  });

  test('a reinstall that fails leaves every earlier copy in place and still launchable', async () => {
    const w = await world('2.1.1');
    const earlier = await w.leaveEarlier('2.1.300');

    expect(await w.pinned.located()).toBe(earlier);
    await w.pinned.refreshed();

    expect(await w.folders()).toEqual(['2.1.300']);
    expect(await w.pinned.located()).toBe(earlier);
  });

  test('an earlier copy that cannot print a version is not launched, though the new pin is still fetched', async () => {
    const w = await world();
    const earlier = await w.leaveEarlier('2.1.300');
    await writeFile(earlier, '#!/bin/sh\nexit 1\n');

    expect(await w.pinned.located()).toBeUndefined();
    await w.pinned.refreshed();

    expect(await w.folders()).toEqual([CLAUDE_VERSION]);
    expect(await w.pinned.located()).toBe(join(w.downloads, CLAUDE_PROGRAM.key, CLAUDE_VERSION, CLAUDE_MEMBER));
  });

  test('a start that begins while the process table is being read keeps the earlier folder', async () => {
    let moveClock = (): void => undefined;
    const w = await world(CLAUDE_VERSION, async () => {
      moveClock();
      return false;
    });
    const earlier = await w.leaveEarlier('2.1.300');
    // The earlier copy is handed out at time 0 (a start under way), the pin is downloaded, and the grace is long over ...
    expect(await w.pinned.located()).toBe(earlier);
    w.clock.now += START_GRACE_MS * 3;
    // ... but another start is handed the same copy WHILE the table is read: the table said "nobody", and the folder stays.
    moveClock = () => {
      w.clock.now = 1;
    };
    await w.pinned.refreshed();
    expect(await w.folders()).toEqual(['2.1.300', CLAUDE_VERSION]);
  });

  test('a process table that throws never fails the refresh, and the earlier folder stays', async () => {
    const w = await world(CLAUDE_VERSION, async () => {
      throw new Error('the table is gone');
    });
    await w.leaveEarlier('2.1.300');
    expect(await w.pinned.located()).toBeDefined();
    w.clock.now += START_GRACE_MS * 3;
    await w.pinned.refreshed();
    expect(await w.folders()).toEqual(['2.1.300', CLAUDE_VERSION]);
  });

  test('a REAL process running from the earlier copy keeps it through the swap, and its end lets the next look remove it', async () => {
    const w = await world();
    const earlier = await w.leaveEarlier('2.1.300');
    // The running ferret: the earlier program, started by its own path and held alive.
    const running = Bun.spawn(['/bin/sh', earlier, '--hold'], { stdout: 'ignore', stderr: 'ignore' });
    try {
      expect(await w.pinned.located()).toBe(earlier);
      await w.pinned.refreshed();
      // The swap is done: the new pin is on disk and handed out; the earlier folder stays long after the start grace.
      w.clock.now += START_GRACE_MS * 3;
      expect(await w.pinned.located()).toBe(join(w.downloads, CLAUDE_PROGRAM.key, CLAUDE_VERSION, CLAUDE_MEMBER));
      await w.pinned.refreshed();
      expect(await w.folders()).toEqual(['2.1.300', CLAUDE_VERSION]);
      // It can still start itself again from its own path (its search, a helper, a subagent).
      expect(new TextDecoder().decode(await run('/bin/sh', [earlier]))).toContain('2.1.300 (Claude Code)');
      // A look inside the sweep interval does not even ask again; the ferret ending lets the next one remove the folder.
      running.kill('SIGTERM');
      await running.exited;
      w.clock.now += SWEEP_EVERY_MS + 1;
      expect(await w.pinned.located()).toBe(join(w.downloads, CLAUDE_PROGRAM.key, CLAUDE_VERSION, CLAUDE_MEMBER));
      await w.pinned.refreshed();
      expect(await w.folders()).toEqual([CLAUDE_VERSION]);
    } finally {
      running.kill('SIGTERM');
    }
  });
});

describe('the system process table, asked for real', () => {
  const spawn = bunSpawn({ PATH: process.env.PATH ?? '' }, () => undefined, {}, { PATH: process.env.PATH ?? '' });

  test('a program that does not exist is passed over, and when none can be read the answer is "cannot say"', async () => {
    expect(await runningFrom(spawn, { systemPs: ['/nonexistent/ps'] })(tmpdir())).toBeUndefined();
    const real = await runningFrom(spawn, { systemPs: ['/nonexistent/ps', '/bin/ps', '/usr/bin/ps'] })(
      '/nonexistent-folder-of-no-process',
    );
    expect(real === false || real === undefined).toBe(true);
  });
});
