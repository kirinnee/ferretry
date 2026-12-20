/**
 * A test run killed with SIGKILL leaves nothing running, whoever started it, and its neighbours are left alone. Real
 * runs over stand-in children; each test works under a base of its own, so no other run's root is ever looked at.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { namesRoot } from './leak-sweep.ts';
import { abandonedRoots, recordsFolder, startOf, watchRun } from './leak-watch.ts';

const ROOT = resolve(import.meta.dir, '../..');
const bases: string[] = [];
const pids: number[] = [];

const base = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'lw-'));
  bases.push(made);
  return made;
};

const alive = (pid: number): boolean => startOf(pid) !== undefined;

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
    writeFileSync(join(recordsFolder(at), 'fyt.aaaaaa'), `${process.pid} delete 1\n`);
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
    writeFileSync(join(recordsFolder(at), 'fyt.bbbbbb'), `${process.pid} delete ${startOf(process.pid)}\n`);
    writeFileSync(join(recordsFolder(at), 'other'), '1 delete 1\n');
    writeFileSync(join(recordsFolder(at), 'fyt.cccccc'), 'damaged\n');
    expect(abandonedRoots(at)).toEqual([]);
    expect(() => watchRun(join(at, 'other'), process.pid, 'delete')).toThrow('is not a run root');
  });

  test('a browser counts by its profile, and a shell or agent that only mentions a path never does', () => {
    const root = '/tmp/fyt.aaaaaa';
    const profile = `--user-data-dir=${root}/profile`;
    const named = (exact: boolean, program: string, ...words: string[]) =>
      namesRoot({ pid: 10, program, words: [program, ...words] }, root, exact);
    // Linux: the real argument list.
    expect(named(true, 'chrome', '--type=x', profile)).toBe(true);
    expect(named(true, 'bun', 'fake-chrome.ts', profile)).toBe(true);
    expect(named(true, 'chrome', '--user-data-dir=/tmp/fyt.aaaaaab/profile')).toBe(false);
    expect(named(true, 'bash', '-c', `chrome ${profile}`)).toBe(false);
    expect(named(true, 'bash', '-c', `${profile} is what it was given`)).toBe(false);
    expect(named(true, 'tail', '-f', `${root}/log`)).toBe(false);
    // Elsewhere: a line split at its spaces, so only the programs a run starts are looked at.
    expect(named(false, 'Google Chrome', '--user-data-dir=/private/tmp/fyt.aaaaaa/profile')).toBe(true);
    expect(named(false, 'tmux', '-S', `${root}/s`, 'new-session')).toBe(true);
    expect(named(false, 'zsh', '-c', 'chrome', profile)).toBe(false);
    expect(named(false, 'claude', profile)).toBe(false);
  });
});
