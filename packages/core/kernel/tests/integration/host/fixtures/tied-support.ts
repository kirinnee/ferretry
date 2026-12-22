/**
 * What the tied-start integration files share: the fixture owner, the process probes (a pid is alive, a watcher runs), and
 * the clean-up every file runs after each case. Real processes only; stand-ins never a Chrome.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';

export const OWNER = join(import.meta.dir, 'tied-owner.ts');
export const roots: string[] = [];
export const pids: number[] = [];

export const alive = (pid: number): boolean => {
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

export const until = async (what: () => boolean, withinMs: number): Promise<boolean> => {
  for (const end = Date.now() + withinMs; Date.now() < end; ) {
    if (what()) return true;
    await Bun.sleep(50);
  }
  return what();
};

/** The number a file holds, or 0 while it is not there yet. */
export const numberIn = (file: string): number => {
  try {
    return Number(readFileSync(file, 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
};

/** Whether the watcher of `pid` runs: the one shell whose arguments are `tied-watch <pid> …`. */
export const watched = (pid: number): boolean =>
  Bun.spawnSync(['ps', '-A', '-ww', '-o', 'args=']).stdout.toString().includes(`tied-watch ${pid} `);

/** The pid of the watcher of `pid`, from `/proc`: the process whose argument list is `… tied-watch <pid> …`. */
export const watcherOf = (pid: number): number | undefined =>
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

export const env = process.env as Record<string, string>;

/** A process that starts `sh -c <program>` tied to itself, and the program's pid. */
export async function owner(program: string): Promise<{ readonly owner: number; readonly child: number }> {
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

/** Ends every process a case started (by the pid it was told) and removes its folders: run after each case. */
export function cleanUp(): void {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}
