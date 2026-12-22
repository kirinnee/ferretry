/**
 * The promise `SpawnOptions.tied` makes, over REAL processes: a program started tied ends when the process that started
 * it is killed with no chance to clean up, and the watcher it needs never outlives the program. Stand-ins only, never a
 * Chrome, and every process here is signalled by the pid this file was told.
 */
import { afterEach, describe, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { bunSpawn } from '../../../host/adapters/process.ts';
import { type ProcessReads, tieHelper, watchTiedChild } from '../../../host/adapters/tied-watch.ts';
import { watcherArguments } from '../../../host/tied-start.ts';
import { PermissionError, restrictSpawn } from '../../../host/permissions.ts';

const OWNER = join(import.meta.dir, 'fixtures/tied-owner.ts');
const roots: string[] = [];
const pids: number[] = [];

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    // A zombie answers signal 0 and is gone all the same.
    const listed = Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(pid)])
      .stdout.toString()
      .trim();
    return listed !== '' && !listed.startsWith('Z');
  } catch {
    return false;
  }
};

const until = async (what: () => boolean, withinMs: number): Promise<boolean> => {
  for (const end = Date.now() + withinMs; Date.now() < end; ) {
    if (what()) return true;
    await Bun.sleep(50);
  }
  return what();
};

/** The number a file holds, or 0 while it is not there yet. */
const numberIn = (file: string): number => {
  try {
    return Number(readFileSync(file, 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
};

/** Whether the watcher of `pid` runs: the one shell whose arguments are `tied-watch <pid> …`. */
const watched = (pid: number): boolean =>
  Bun.spawnSync(['ps', '-A', '-ww', '-o', 'args=']).stdout.toString().includes(`tied-watch ${pid} `);

/** The pid of the watcher of `pid`, from `/proc`: the process whose argument list is `… tied-watch <pid> …`. */
const watcherOf = (pid: number): number | undefined =>
  readdirSync('/proc')
    .filter(entry => /^\d+$/u.test(entry))
    .map(Number)
    .find(candidate => {
      try {
        const words = readFileSync(`/proc/${candidate}/cmdline`, 'utf8').split('\0');
        const at = words.indexOf('tied-watch');
        return at !== -1 && words[at + 1] === String(pid);
      } catch {
        return false;
      }
    });

const env = process.env as Record<string, string>;

/** A process that starts `sh -c <program>` tied to itself, and the program's pid. */
async function owner(program: string): Promise<{ readonly owner: number; readonly child: number }> {
  const root = mkdtempSync(join(tmpdir(), 'tied-'));
  roots.push(root);
  const file = join(root, 'pid');
  const started = Bun.spawn([process.execPath, OWNER, file, 'sh', '-c', program], {
    stdout: 'ignore',
    stderr: 'inherit',
  });
  pids.push(started.pid);
  should(await until(() => numberIn(file) > 0, 10_000)).be.true();
  pids.push(numberIn(file));
  return { owner: started.pid, child: numberIn(file) };
}

describe('a child started tied to the process that started it', () => {
  afterEach(() => {
    for (const pid of pids.splice(0)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('should end when its owner is killed with SIGKILL, and take its watcher with it', async () => {
    const started = await owner('exec sleep 300');
    should(alive(started.child)).be.true();
    should(await until(() => watched(started.child), 5_000)).be.true();
    process.kill(started.owner, 'SIGKILL');
    should(await until(() => !alive(started.child), 12_000)).be.true();
    should(await until(() => !watched(started.child), 5_000)).be.true();
  }, 40_000);

  /** The start time `/proc` gives a process: the second half of the identity the watcher keeps (a pid alone is not one). */
  const startOf = (pid: number): string => {
    const stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? '';
  };

  it.skipIf(process.platform !== 'linux')(
    'should never signal a process that only has the pid, and leave once the program it was told of is gone',
    async () => {
      // A bystander: some other process, started by this test, not the owner's child. The watcher is told its pid with a start time
      // that is not its own, as when the pid is reused after the real program ended.
      const bystander = Bun.spawn(['sleep', '300'], { stdout: 'ignore', stderr: 'ignore' });
      pids.push(bystander.pid);
      const wrong = String(Number(startOf(bystander.pid)) + 12345);
      const watcher = Bun.spawn(
        [...watcherArguments({ pid: bystander.pid, owner: process.pid + 1, start: wrong }, tieHelper())],
        { stdout: 'ignore', stderr: 'ignore', env: { LC_ALL: 'C', TZ: 'UTC0' } },
      );
      pids.push(watcher.pid);
      // It leaves at its first look (the pid is not the program it was told of) and signals nothing.
      should(await until(() => !alive(watcher.pid), 6_000)).be.true();
      should(alive(bystander.pid)).be.true();
      // The control: the same pid with its REAL start time and a parent that is not the owner is the program, and it ends.
      const real = Bun.spawn(
        [
          ...watcherArguments(
            { pid: bystander.pid, owner: process.pid + 1, start: startOf(bystander.pid) },
            tieHelper(),
          ),
        ],
        { stdout: 'ignore', stderr: 'ignore', env: { LC_ALL: 'C', TZ: 'UTC0' } },
      );
      pids.push(real.pid);
      should(await until(() => !alive(bystander.pid), 15_000)).be.true();
      should(await until(() => !alive(real.pid), 5_000)).be.true();
    },
    40_000,
  );

  it('should refuse to tie a child on a host without the shell or a sleep', () => {
    should(() => tieHelper(path => path !== '/bin/sh')).throw(/cannot be tied/u);
    should(() => tieHelper(() => false)).throw(/cannot be tied/u);
  });

  it('should kill a child it could not watch, and say why', async () => {
    const failing = bunSpawn(env, undefined, {}, {}, {}, undefined, {
      helper: () => '/bin/sleep',
      watch: pid => {
        pids.push(pid);
        throw new Error('no watcher');
      },
    });
    const spawn = restrictSpawn('tied-test', ['sh'], failing);
    should(() => spawn.start('sh', ['-c', 'sleep 300'], { tied: true })).throw('no watcher');
    should(await until(() => pids.every(pid => !alive(pid)), 5_000)).be.true();
  }, 20_000);

  /** The reads of a table that says what the case needs: nothing real is read or started. */
  const reads = (
    own: Partial<ProcessReads>,
    started: (command: readonly string[]) => void = () => undefined,
  ): ProcessReads => ({
    proc: true,
    stat: () => '',
    ps: () => ({ out: '', code: 1 }),
    start: started,
    ...own,
  });
  const enoent = (): never => {
    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  };
  // The word after the process name is its state, then the parent, then 17 fields, then the start time (field 20 of the rest).
  const statLine = (state: string, parent: number, start: string): string =>
    `7 (sh) ${state} ${parent} ${Array.from({ length: 17 }, () => '0').join(' ')} ${start} 0`;

  it('should watch a live child on /proc by its pid and start time, and watch nothing that is gone, a zombie, or not its own', () => {
    const commands: (readonly string[])[] = [];
    const live = reads({ stat: () => statLine('S', 100, '55555') }, command => commands.push(command));
    watchTiedChild(7, '/bin/sleep', live, 100);
    should(commands).have.length(1);
    should(commands[0]?.slice(-4)).deepEqual(['7', '100', '55555', '/bin/sleep']);
    // Gone, ended before the read, or never started: no watcher.
    watchTiedChild(
      7,
      '/bin/sleep',
      reads({ stat: enoent }, command => commands.push(command)),
      100,
    );
    watchTiedChild(
      7,
      '/bin/sleep',
      reads({ stat: () => statLine('Z', 100, '5') }, command => commands.push(command)),
      100,
    );
    watchTiedChild(
      7,
      '/bin/sleep',
      reads({ stat: () => statLine('X', 100, '5') }, command => commands.push(command)),
      100,
    );
    should(commands).have.length(1);
    // Anything that would leave a LIVE child unwatched is an error: an unreadable table, no start time, another parent.
    const denied = (): never => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    };
    should(() => watchTiedChild(7, '/bin/sleep', reads({ stat: denied }), 100)).throw('denied');
    should(() => watchTiedChild(7, '/bin/sleep', reads({ stat: () => '7 (sh) S 100' }), 100)).throw(/cannot be read/u);
    should(() => watchTiedChild(7, '/bin/sleep', live, 999)).throw(/not this daemon's child/u);
  });

  it('should read the same identity from /bin/ps where there is no /proc, and refuse what it cannot read', () => {
    const commands: (readonly string[])[] = [];
    const ps = (out: string, code = 0) =>
      reads({ proc: false, ps: () => ({ out, code }) }, command => commands.push(command));
    watchTiedChild(7, '/bin/sleep', ps(' 100 S Mon Dec 22 09:00:00 2026\n'), 100);
    should(commands).have.length(1);
    should(commands[0]?.slice(-4)).deepEqual(['7', '100', 'Mon Dec 22 09:00:00 2026', '/bin/sleep']);
    // Not there (empty, exit 1) or a zombie: no watcher.
    watchTiedChild(7, '/bin/sleep', ps('', 1), 100);
    watchTiedChild(7, '/bin/sleep', ps(' 100 Z+ Mon Dec 22 09:00:00 2026\n'), 100);
    should(commands).have.length(1);
    should(() => watchTiedChild(7, '/bin/sleep', ps('', 2), 100)).throw(/cannot be read/u);
    should(() => watchTiedChild(7, '/bin/sleep', ps(' 100 S\n'), 100)).throw(/cannot be read/u);
    should(() => watchTiedChild(7, '/bin/sleep', ps(' 100 S Mon Dec 22 09:00:00 2026\n'), 5)).throw(
      /not this daemon's child/u,
    );
  });

  it('should watch a real live child by the real table and a child that is already gone not at all', async () => {
    const child = Bun.spawn(['sleep', '300'], { stdout: 'ignore', stderr: 'ignore' });
    pids.push(child.pid);
    watchTiedChild(child.pid, tieHelper());
    should(await until(() => watched(child.pid), 5_000)).be.true();
    process.kill(child.pid, 'SIGKILL');
    await child.exited;
    watchTiedChild(child.pid, tieHelper());
    should(await until(() => !watched(child.pid), 6_000)).be.true();
  }, 30_000);

  it('should watch a real live child by what /bin/ps says where there is no /proc', async () => {
    const child = Bun.spawn(['sleep', '300'], { stdout: 'ignore', stderr: 'ignore' });
    pids.push(child.pid);
    const commands: (readonly string[])[] = [];
    watchTiedChild(child.pid, tieHelper(), { proc: false, stat: () => '', start: command => commands.push(command) });
    should(commands).have.length(1);
    should(commands[0]?.[commands[0].length - 3]).equal(String(process.pid));
    process.kill(child.pid, 'SIGKILL');
    await child.exited;
    watchTiedChild(child.pid, tieHelper(), { proc: false, stat: () => '', start: command => commands.push(command) });
    should(commands).have.length(1);
  }, 20_000);

  it('should be killed outright when it ignores SIGTERM', async () => {
    const started = await owner("trap '' TERM; while :; do sleep 1; done");
    process.kill(started.owner, 'SIGKILL');
    should(await until(() => !alive(started.child), 20_000)).be.true();
  }, 40_000);

  it('should keep the program’s own pid, output and exit code, and run on while its owner lives', async () => {
    const spawn = restrictSpawn('tied-test', ['sh'], bunSpawn(env));
    const child = spawn.start('sh', ['-c', 'echo "$$ $1"; sleep 5; exit 7', 'x', 'a b'], { tied: true });
    pids.push(child.pid);
    const began = Date.now();
    const said = await new Response(child.stdout).text();
    should(said.trim()).equal(`${child.pid} a b`);
    should(await child.exited).equal(7);
    should(Date.now() - began).be.above(4_000);
    // Its streams closed with it: the watcher holds neither.
    should(await until(() => !watched(child.pid), 5_000)).be.true();
  }, 40_000);

  it.skipIf(process.platform !== 'linux')(
    'should give the watcher nothing of a hostile child environment, and the child all of it',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'tied-'));
      roots.push(root);
      const marker = join(root, 'ran');
      // Stand-ins for everything a watcher might look up by name, and a file a shell might source on start.
      for (const name of ['sh', 'sleep', 'ps', 'kill', 'cat']) {
        writeFileSync(join(root, name), `#!/bin/sh\necho ${name} >> ${marker}\nexit 1\n`);
        chmodSync(join(root, name), 0o755);
      }
      writeFileSync(join(root, 'rc'), `echo rc >> ${marker}\n`);
      const hostile = {
        PATH: root,
        IFS: '0123456789',
        ENV: join(root, 'rc'),
        BASH_ENV: join(root, 'rc'),
        LD_LIBRARY_PATH: root,
        LD_PRELOAD: join(root, 'absent.so'),
      };
      // The daemon is a process of its own here, so the test can kill it: it starts the program with that environment.
      const file = join(root, 'pid');
      const daemon = Bun.spawn([process.execPath, OWNER, file, '/bin/sh', '-c', 'exec /bin/sleep 300'], {
        env: { ...process.env, TIED_CHILD_ENV: JSON.stringify(hostile) },
        stdout: 'ignore',
        stderr: 'inherit',
      });
      pids.push(daemon.pid);
      should(await until(() => numberIn(file) > 0, 10_000)).be.true();
      const child = numberIn(file);
      pids.push(child);
      should(await until(() => watcherOf(child) !== undefined, 5_000)).be.true();
      const watcher = watcherOf(child) as number;

      const names = readFileSync(`/proc/${watcher}/environ`, 'utf8')
        .split('\0')
        .filter(Boolean)
        .map(entry => entry.slice(0, entry.indexOf('=')))
        .sort();
      should(names).deepEqual(['LC_ALL', 'TZ']);
      should(readFileSync(`/proc/${child}/environ`, 'utf8')).containEql(`BASH_ENV=${hostile.BASH_ENV}`);
      // The daemon dies, and the watcher ends the child with its own helpers: no stand-in is ever run.
      process.kill(daemon.pid, 'SIGKILL');
      should(await until(() => !alive(child), 20_000)).be.true();
      should(existsSync(marker)).be.false();
    },
    60_000,
  );

  it('should refuse a program the plugin never declared, whatever the child environment says', () => {
    const spawn = restrictSpawn('tied-test', ['sleep'], bunSpawn(env));
    should(() => spawn.start('sh', ['-c', 'true'], { env: { PATH: '/tmp' }, tied: true })).throw(PermissionError);
    should(() => spawn.start('/bin/sh', ['-c', 'true'], { tied: true })).throw(PermissionError);
  });

  it('should let a supervisor finish its own escalation: the program it supervises is killed too, and nothing is left', async () => {
    const timeout = Bun.which('timeout');
    if (timeout === null)
      throw new Error('❌ no `timeout` on this host; GNU coreutils are the supervisor Browsers uses');
    const root = mkdtempSync(join(tmpdir(), 'tied-'));
    roots.push(root);
    const file = join(root, 'pid');
    // The supervised program ignores TERM, as an x11vnc that has hung would: only the supervisor's KILL ends it.
    const supervised = `trap '' TERM; echo $$ > ${file}.inner; while :; do sleep 1; done`;
    const started = Bun.spawn(
      [process.execPath, OWNER, file, timeout, '--signal=TERM', '--kill-after=3', '300', 'sh', '-c', supervised],
      { stdout: 'ignore', stderr: 'inherit' },
    );
    pids.push(started.pid);
    should(await until(() => numberIn(`${file}.inner`) > 0, 10_000)).be.true();
    const inner = numberIn(`${file}.inner`);
    pids.push(inner);

    process.kill(started.pid, 'SIGKILL');

    should(await until(() => !alive(inner), 20_000)).be.true();
  }, 60_000);
});
