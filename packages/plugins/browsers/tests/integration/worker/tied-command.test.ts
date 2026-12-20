/**
 * The promise `tiedSpawn` makes, over REAL processes: a program it starts ends when the process that started it is
 * killed with no chance to clean up, and the watcher it needs never outlives the program. Stand-ins only, never a
 * Chrome, and every process here is signalled by the pid this file was told.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle, SpawnOptions } from '@ferretry/kernel/contract';
import should from 'should';
import { tiedSpawn } from '../../../daemon/worker/tied-command.ts';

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

/** Whether the watcher of `pid` runs: the one shell whose arguments are `tied-watch <pid> …`. */
const watched = (pid: number): boolean =>
  Bun.spawnSync(['ps', '-A', '-ww', '-o', 'args=']).stdout.toString().includes(`tied-watch ${pid} `);

const realSpawn = {
  run: async () => {
    throw new Error('not used');
  },
  start: (program: string, args: readonly string[], options?: SpawnOptions): ChildHandle => {
    const child = Bun.spawn([program, ...args], {
      env: { ...process.env, ...(options?.env as Record<string, string> | undefined) },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    pids.push(child.pid);
    return {
      pid: child.pid,
      pipes: [],
      closePipes: () => undefined,
      stdout: child.stdout,
      stderr: child.stderr,
      write: () => undefined,
      kill: signal => child.kill(signal as NodeJS.Signals),
      exited: child.exited,
    };
  },
};

/** A process that starts `sh -c <program>` tied to itself, and the program's pid. */
async function owner(program: string): Promise<{ readonly owner: number; readonly child: number }> {
  const root = mkdtempSync(join(tmpdir(), 'tied-'));
  roots.push(root);
  const file = join(root, 'pid');
  const started = Bun.spawn([process.execPath, OWNER, file, program], { stdout: 'ignore', stderr: 'inherit' });
  pids.push(started.pid);
  const read = (): number => {
    try {
      return Number(readFileSync(file, 'utf8'));
    } catch {
      return 0;
    }
  };
  should(await until(() => read() > 0, 10_000)).be.true();
  pids.push(read());
  return { owner: started.pid, child: read() };
}

describe('a child tied to the process that started it', () => {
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
    const child = tiedSpawn(realSpawn, process.pid).start('sh', ['-c', 'echo "$$ $1"; sleep 5; exit 7', 'x', 'a b']);
    const began = Date.now();
    const said = await new Response(child.stdout).text();
    should(said.trim()).equal(`${child.pid} a b`);
    should(await child.exited).equal(7);
    should(Date.now() - began).be.above(4_000);
    // Its streams closed with it: the watcher holds neither.
    should(await until(() => !watched(child.pid), 5_000)).be.true();
  }, 40_000);

  it('should not start a program for an owner that is already gone', async () => {
    const child = tiedSpawn(realSpawn, 999_999_999).start('sh', ['-c', 'echo started']);
    should(await new Response(child.stdout).text()).equal('');
    should(await child.exited).equal(125);
    should(await new Response(child.stderr).text()).match(/is gone; it was not started/u);
  }, 20_000);
});
