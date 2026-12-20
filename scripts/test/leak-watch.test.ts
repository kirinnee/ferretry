/**
 * A test run killed with SIGKILL leaves nothing running, whoever started it, and its neighbours are left alone. Real
 * runs over stand-in children; each test works under a base of its own, so no other run's root is ever looked at.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { commandLines, namesRoot, rootNames } from './leak-sweep.ts';
import { abandonedRoots, ownedRoot, recordsFolder, startOf, startWatcher, watchRun } from './leak-watch.ts';
import { namespaceToken } from './process-identity.ts';

const ROOT = resolve(import.meta.dir, '../..');
const bases: string[] = [];
const pids: number[] = [];

const base = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'lw-'));
  bases.push(made);
  return made;
};

const alive = (pid: number): boolean => startOf(pid) !== undefined;
const here = namespaceToken() ?? '';
/** What a record in ANOTHER pid namespace of this boot reads: the same boot id, a table that is not this one. */
const otherTable = `pid:[1]/${here.slice(here.lastIndexOf('/') + 1)}`;
/** A boot that is not this one. */
const earlierBoot = 'pid:[1]/00000000-0000-0000-0000-000000000000';

const until = async (what: () => boolean, withinMs: number): Promise<boolean> => {
  for (const end = Date.now() + withinMs; Date.now() < end; ) {
    if (what()) return true;
    await Bun.sleep(100);
  }
  return what();
};

const numberIn = (file: string): number => (existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0);

/** A child of this test, in an environment whose temporary folder is `at`. */
function run(at: string, command: readonly [string, ...string[]]): number {
  const [program, ...args] = command;
  const child = spawn(program, args, {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, TMPDIR: at, FY_TEST_TMP_BASE: at },
  });
  if (child.pid === undefined) throw new Error(`${program} did not start`);
  pids.push(child.pid);
  return child.pid;
}

/** The run roots left under `at`. */
const rootsIn = (at: string): string[] => readdirSync(at).filter(name => /^fyt\.[A-Za-z0-9]{6}$/u.test(name));

afterEach(() => {
  // Never 0 or below: that signals a whole group.
  for (const pid of pids.splice(0).filter(each => each > 1)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone, which is what most of these tests are about.
    }
  }
  for (const made of bases.splice(0)) rmSync(made, { recursive: true, force: true });
});

describe('a run that is killed', () => {
  test('swept.sh: what it started ends and its root is deleted', async () => {
    const at = base();
    const file = join(at, 'child');
    // The child is a session of its own, as a browser is, so no signal to the run reaches it.
    const script = `const c = require('node:child_process').spawn('sleep', ['300'], { detached: true, stdio: 'ignore' }); require('node:fs').writeFileSync(${JSON.stringify(file)}, String(c.pid)); setInterval(() => {}, 1000);`;
    const swept = run(at, ['bash', 'scripts/test/swept.sh', process.execPath, '-e', script]);
    expect(await until(() => numberIn(file) > 0, 20_000)).toBe(true);
    const child = numberIn(file);
    pids.push(child);

    process.kill(swept, 'SIGKILL');

    expect(await until(() => !alive(child), 30_000)).toBe(true);
    expect(await until(() => rootsIn(at).length === 0, 10_000)).toBe(true);
    expect(await until(() => readdirSync(recordsFolder(at)).length === 0, 5_000)).toBe(true);
  }, 90_000);

  test('a bare `bun test`: what it started ends, and the files it wrote stay', async () => {
    const at = base();
    const file = join(at, 'child');
    const folder = join(at, 'suite');
    mkdirSync(folder);
    writeFileSync(
      join(folder, 'leaky.test.ts'),
      `import { test } from 'bun:test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
test('waits to be killed', async () => {
  const child = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' });
  writeFileSync(tmpdir() + '/kept.txt', 'kept');
  writeFileSync(${JSON.stringify(file)}, String(child.pid));
  await Bun.sleep(120_000);
}, 130_000);
`,
    );
    const suite = run(at, [process.execPath, 'test', '--preload', './scripts/test/run-guard.ts', folder]);
    expect(await until(() => numberIn(file) > 0, 20_000)).toBe(true);
    const child = numberIn(file);
    pids.push(child);

    process.kill(suite, 'SIGKILL');

    expect(await until(() => !alive(child), 30_000)).toBe(true);
    expect(await until(() => readdirSync(recordsFolder(at)).length === 0, 10_000)).toBe(true);
    const [root] = rootsIn(at);
    expect(readFileSync(join(at, root ?? '', 'kept.txt'), 'utf8')).toBe('kept');
  }, 90_000);

  test('when its watcher was killed too, the next run sweeps it', async () => {
    const at = base();
    const abandoned = join(at, 'fyt.aaaaaa');
    const next = join(at, 'fyt.bbbbbb');
    mkdirSync(abandoned);
    mkdirSync(next);
    const left = run(abandoned, ['sleep', '300']);
    // The owner on record had this test's pid and another start time: a pid that was recycled is not the owner.
    writeFileSync(join(recordsFolder(at), 'fyt.aaaaaa'), `${process.pid} delete 1 ${here}\n`);
    expect(abandonedRoots(at)).toEqual([abandoned]);

    const owner = run(at, ['sleep', '300']);
    watchRun(next, owner, 'delete');

    expect(await until(() => !existsSync(abandoned), 30_000)).toBe(true);
    expect(alive(left)).toBe(false);
    // The run that did it is still going, and so is its root.
    expect(alive(owner)).toBe(true);
    expect(existsSync(next)).toBe(true);
    process.kill(owner, 'SIGKILL');
    expect(await until(() => !existsSync(next), 30_000)).toBe(true);
  }, 90_000);
});

describe('what may be swept', () => {
  test('a root with no record, or whose owner still runs, is nobody’s to sweep', () => {
    const at = base();
    for (const name of ['fyt.aaaaaa', 'fyt.bbbbbb', 'other']) mkdirSync(join(at, name));
    writeFileSync(join(recordsFolder(at), 'fyt.bbbbbb'), `${process.pid} delete ${startOf(process.pid)} ${here}\n`);
    writeFileSync(join(recordsFolder(at), 'other'), `1 delete 1 ${here}\n`);
    // A record from before the process table was named is nobody's to judge either.
    writeFileSync(join(recordsFolder(at), 'fyt.dddddd'), `${process.pid} delete 1\n`);
    writeFileSync(join(recordsFolder(at), 'fyt.cccccc'), 'damaged\n');
    expect(abandonedRoots(at)).toEqual([]);
    expect(() => watchRun(join(at, 'other'), process.pid, 'delete')).toThrow('is not a run root');
  });

  test('a browser counts only by a profile INSIDE this exact root, and only for this user', () => {
    const root = '/tmp/fyt.aaaaaa';
    const roots = [root, '/private/tmp/fyt.aaaaaa'];
    const me = 1000;
    const named = (uid: number | undefined, program: string, ...words: string[]) =>
      namesRoot({ pid: 10, ...(uid === undefined ? {} : { uid }), program, words: [program, ...words] }, roots, me);
    const profile = `--user-data-dir=${root}/profile`;
    // The real argument list: the one argument that IS the profile.
    expect(named(me, 'chrome', '--type=x', profile)).toBe(true);
    expect(named(me, 'bun', 'fake-chrome.ts', profile)).toBe(true);
    expect(named(me, 'Google Chrome', '--user-data-dir=/private/tmp/fyt.aaaaaa/profile')).toBe(true);
    expect(named(me, 'chrome', `--user-data-dir=${root}`)).toBe(true);
    // A sibling whose name starts with this one, and a root of the same NAME under another base: never the same root.
    expect(named(me, 'chrome', '--user-data-dir=/tmp/fyt.aaaaaab/profile')).toBe(false);
    expect(named(me, 'chrome', '--user-data-dir=/var/other/tmp/fyt.aaaaaa/profile')).toBe(false);
    expect(named(me, 'chrome', '--user-data-dir=/home/someone/fyt.aaaaaa/profile')).toBe(false);
    // `..` is resolved before it is compared.
    expect(named(me, 'chrome', `--user-data-dir=${root}/../elsewhere/profile`)).toBe(false);
    expect(named(me, 'chrome', `--user-data-dir=${root}/a/../profile`)).toBe(true);
    // Somebody else's process, or one whose owner is not told, is never signalled.
    expect(named(me + 1, 'chrome', profile)).toBe(false);
    expect(named(undefined, 'chrome', profile)).toBe(false);
    // A shell whose script quotes the path, an editor, a script that was only handed a path under the run.
    expect(named(me, 'bash', '-c', `chrome ${profile}`)).toBe(false);
    expect(named(me, 'bash', '-c', `${profile} is what it was given`)).toBe(false);
    expect(named(me, 'tail', '-f', `${root}/log`)).toBe(false);
    expect(named(me, 'node', 'server.js', `${root}/state.json`)).toBe(false);
    expect(named(me, 'bun', 'run.ts', `${root}/home`)).toBe(false);
    expect(named(me, 'zsh', '-c', 'chrome', `${root}/x`)).toBe(false);
    expect(named(me, 'claude', `${root}/profile`)).toBe(false);
  });

  test('a command line with no argument list names nothing: a flattened line proves no argument', () => {
    const args = 'chrome --user-data-dir=/tmp/fyt.aaaaaa/profile';
    const native = { pid: 5, ppid: 1, start: 's', args, words: args.split(' ') };
    const flat = { pid: 6, ppid: 1, start: 's', args };
    const lines = commandLines(
      [native, flat],
      () => 1000,
      () => 's',
    );
    expect(lines.map(line => line.pid)).toEqual([5]);
    // A pid that is another process by now is no line either.
    expect(
      commandLines(
        [native],
        () => 1000,
        () => 'other',
      ),
    ).toEqual([]);
  });

  test('the names a root has are exactly as written and as the file system resolves it', () => {
    const at = base();
    mkdirSync(join(at, 'real'));
    symlinkSync(join(at, 'real'), join(at, 'alias'));
    const names = rootNames(join(at, 'alias'));
    expect(names).toContain(join(at, 'alias'));
    expect(names.some(name => name.endsWith('/real'))).toBe(true);
    expect(rootNames('/tmp/fyt.gone00')).toEqual(['/tmp/fyt.gone00']);
  });

  test('the ownership marker: a real folder of this user with an owner record of its own, never a link or a bare name', () => {
    const at = base();
    const root = join(at, 'fyt.aaaaaa');
    mkdirSync(root);
    expect(ownedRoot(root)).toBe(false);
    writeFileSync(join(recordsFolder(at), 'fyt.aaaaaa'), `${process.pid} delete ${startOf(process.pid)} ${here}\n`);
    expect(ownedRoot(root)).toBe(true);
    // A link standing where a root should be.
    mkdirSync(join(at, 'elsewhere'));
    symlinkSync(join(at, 'elsewhere'), join(at, 'fyt.bbbbbb'));
    writeFileSync(join(recordsFolder(at), 'fyt.bbbbbb'), `${process.pid} delete ${startOf(process.pid)} ${here}\n`);
    expect(ownedRoot(join(at, 'fyt.bbbbbb'))).toBe(false);
    // A name that is no run root's.
    expect(ownedRoot(join(at, 'other'))).toBe(false);
  });
});

describe('an owner that cannot be read', () => {
  test('is not a dead owner: a record from another pid namespace is left alone, one from another boot is gone', () => {
    const at = base();
    for (const name of ['fyt.aaaaaa', 'fyt.bbbbbb', 'fyt.cccccc']) mkdirSync(join(at, name));
    // Same boot, another namespace: this table cannot say, so nobody sweeps it.
    writeFileSync(join(recordsFolder(at), 'fyt.aaaaaa'), `${process.pid} delete 1 ${otherTable}\n`);
    // Another boot: nothing from it runs now.
    writeFileSync(
      join(recordsFolder(at), 'fyt.bbbbbb'),
      `${process.pid} delete ${startOf(process.pid)} ${earlierBoot}\n`,
    );
    // This table, this pid, another start time: a recycled pid, gone.
    writeFileSync(join(recordsFolder(at), 'fyt.cccccc'), `${process.pid} delete 1 ${here}\n`);
    expect([...abandonedRoots(at)].sort()).toEqual([join(at, 'fyt.bbbbbb'), join(at, 'fyt.cccccc')]);
  });

  test('the question the watcher asks is the scan’s own rule, boot change included', async () => {
    const owner = run(tmpdir(), ['sleep', '300']);
    const start = startOf(owner);
    const status = (pid: number, want: string, table: string): string =>
      Bun.spawnSync([
        process.execPath,
        join(import.meta.dir, 'process-identity.ts'),
        'status',
        String(pid),
        want,
        table,
      ])
        .stdout.toString()
        .trim();
    expect(await until(() => start !== undefined, 5_000)).toBe(true);
    expect(status(owner, start ?? '', here)).toBe('running');
    expect(status(owner, '1', here)).toBe('gone');
    expect(status(999_999_999, '1', here)).toBe('gone');
    expect(status(owner, start ?? '', otherTable)).toBe('unknown');
    expect(status(999_999_999, '1', otherTable)).toBe('unknown');
    expect(status(owner, start ?? '', earlierBoot)).toBe('gone');
    // A table nobody established is nobody's to judge, on either side.
    expect(status(999_999_999, '1', 'none/none')).toBe('unknown');
    expect(status(999_999_999, '1', 'host')).toBe('unknown');
  });

  test('a watcher of a record from an earlier boot sweeps it, as a scan says it may', async () => {
    const at = base();
    const root = join(at, 'fyt.aaaaaa');
    mkdirSync(root);
    writeFileSync(join(recordsFolder(at), 'fyt.aaaaaa'), `999999999 delete 1 ${earlierBoot}\n`);
    expect(abandonedRoots(at)).toEqual([root]);

    startWatcher(root, { pid: 999_999_999, start: '1', keep: false, space: earlierBoot });

    expect(await until(() => !existsSync(root), 30_000)).toBe(true);
    expect(await until(() => readdirSync(recordsFolder(at)).length === 0, 5_000)).toBe(true);
  }, 60_000);

  test('a sweep that is refused keeps the root and its record', async () => {
    const at = base();
    const root = join(at, 'fyt.aaaaaa');
    mkdirSync(root);
    writeFileSync(join(root, 'kept.txt'), 'kept');
    // The record the watcher is told of, and none that the sweep can read back: its ownership marker is missing.
    const record = join(recordsFolder(at), 'fyt.aaaaaa');
    writeFileSync(record, 'damaged\n');

    startWatcher(root, { pid: 999_999_999, start: '1', keep: false, space: here });
    await Bun.sleep(5_000);

    expect(existsSync(join(root, 'kept.txt'))).toBe(true);
    expect(existsSync(record)).toBe(true);
  }, 40_000);

  test('a watcher that reads another namespace’s owner leaves the root and what runs under it alone', async () => {
    const at = base();
    const root = join(at, 'fyt.aaaaaa');
    mkdirSync(root);
    writeFileSync(join(root, 'kept.txt'), 'kept');
    const stray = run(root, ['sleep', '300']);
    // The owner is a pid this table does not hold, recorded in a table that is not this one.
    const owner = { pid: 999_999_999, start: '1', keep: false, space: otherTable };
    writeFileSync(join(recordsFolder(at), 'fyt.aaaaaa'), `${owner.pid} delete ${owner.start} ${owner.space}\n`);

    startWatcher(root, owner);
    // Two looks of the watcher (every 3 s) are more than a dead owner needs to be swept.
    await Bun.sleep(8_000);

    expect(existsSync(join(root, 'kept.txt'))).toBe(true);
    expect(alive(stray)).toBe(true);
    expect(existsSync(join(recordsFolder(at), 'fyt.aaaaaa'))).toBe(true);
    // The watcher is the shell whose arguments name this root: ended by the pid found, and nothing else.
    for (const entry of readdirSync('/proc').filter(each => /^\d+$/u.test(each))) {
      const words = (() => {
        try {
          return readFileSync(`/proc/${entry}/cmdline`, 'latin1').split('\0');
        } catch {
          return [];
        }
      })();
      if (words.includes(root) && words[0] === '/bin/sh') pids.push(Number(entry));
    }
  }, 40_000);

  test('a watcher does not need the checkout that started it: its sources removed, it still sweeps and cleans up', async () => {
    const at = base();
    // A stand-in checkout, laid out as the repository is, that the watcher is started from and that is then REMOVED.
    const checkout = join(at, 'checkout');
    mkdirSync(join(checkout, 'scripts', 'test'), { recursive: true });
    for (const name of ['process-identity.ts', 'tmux-sweep.ts', 'leak-sweep.ts', 'leak-watch.ts'])
      copyFileSync(join(ROOT, 'scripts', 'test', name), join(checkout, 'scripts', 'test', name));
    copyFileSync(join(ROOT, 'package.json'), join(checkout, 'package.json'));
    const root = join(at, 'fyt.aaaaaa');
    mkdirSync(root);
    const stray = run(root, ['sleep', '300']);
    const owner = { pid: 999_999_999, start: '1', keep: false, space: here };
    const record = join(recordsFolder(at), 'fyt.aaaaaa');
    writeFileSync(record, `${owner.pid} delete ${owner.start} ${owner.space}\n`);

    startWatcher(root, owner, join(checkout, 'scripts', 'test'));
    // Removed before the watcher's first look: nothing it runs may be read from there.
    rmSync(checkout, { recursive: true, force: true });

    expect(await until(() => !existsSync(root), 30_000)).toBe(true);
    expect(alive(stray)).toBe(false);
    expect(await until(() => !existsSync(record), 10_000)).toBe(true);
    // Its own folder of copies ends with it.
    expect(await until(() => readdirSync(recordsFolder(at)).length === 0, 10_000)).toBe(true);
  }, 60_000);

  test('the same owner, recorded in THIS table, is gone and its root is swept', async () => {
    const at = base();
    const root = join(at, 'fyt.aaaaaa');
    mkdirSync(root);
    const stray = run(root, ['sleep', '300']);
    const owner = { pid: 999_999_999, start: '1', keep: false, space: here };
    writeFileSync(join(recordsFolder(at), 'fyt.aaaaaa'), `${owner.pid} delete ${owner.start} ${owner.space}\n`);

    startWatcher(root, owner);

    expect(await until(() => !existsSync(root), 30_000)).toBe(true);
    expect(alive(stray)).toBe(false);
  }, 60_000);
});
