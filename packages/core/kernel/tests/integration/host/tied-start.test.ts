/**
 * The promise `SpawnOptions.tied` makes, over REAL processes: a program started tied ends when the process that started it is killed with no chance to clean up, and the watcher never outlives the program (the fast cases; the slow escalations are in tied-start-escalation.test.ts and the long-running ones in tied-start-live.test.ts, split so each file stays inside the 30 s a test file may take).
 */
import { afterEach, describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { bunSpawn } from '../../../host/adapters/process.ts';
import { type ProcessReads, tieHelper, watchTiedChild } from '../../../host/adapters/tied-watch.ts';
import { watcherArguments } from '../../../host/tied-start.ts';
import { PermissionError, restrictSpawn } from '../../../host/permissions.ts';
import { cleanUp, pids, alive, until, watched, env, owner } from './fixtures/tied-support.ts';

describe('a child started tied to the process that started it', () => {
  afterEach(cleanUp);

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

  it('should refuse a program the plugin never declared, whatever the child environment says', () => {
    const spawn = restrictSpawn('tied-test', ['sleep'], bunSpawn(env));
    should(() => spawn.start('sh', ['-c', 'true'], { env: { PATH: '/tmp' }, tied: true })).throw(PermissionError);
    should(() => spawn.start('/bin/sh', ['-c', 'true'], { tied: true })).throw(PermissionError);
  });
});
