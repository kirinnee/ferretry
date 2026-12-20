/**
 * The promise `SpawnOptions.tied` makes, over REAL processes: a program started tied ends when the process that started
 * it is killed with no chance to clean up, and the watcher it needs never outlives the program. Stand-ins only, never a
 * Chrome, and every process here is signalled by the pid this file was told.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { bunSpawn } from '../../../host/adapters/process.ts';
import { restrictSpawn } from '../../../host/permissions.ts';
import { startTied } from '../../../host/tied-start.ts';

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

  it('should not start a program for an owner that is already gone', async () => {
    const child = startTied(bunSpawn(env), 'sh', ['-c', 'echo started'], {}, 999_999_999);
    should(await new Response(child.stdout).text()).equal('');
    should(await child.exited).equal(125);
    should(await new Response(child.stderr).text()).match(/is gone; it was not started/u);
  }, 20_000);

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
