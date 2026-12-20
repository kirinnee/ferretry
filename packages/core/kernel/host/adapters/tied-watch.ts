/**
 * Starts the watcher of a tied child (`../tied-start.ts`, which owns the script and says why). Everything the watcher is
 * given comes from here: its shell and `sleep` from fixed system folders, its environment from the kernel, and the
 * child's start time from the host's own process table.
 */
import { accessSync, constants, readFileSync } from 'node:fs';
import { TIED_SHELL, watcherArguments, WATCHER_ENVIRONMENT } from '../tied-start.ts';

/** Where `sleep` is looked for, in order. Never a `PATH`: the child's is the caller's to choose. */
const HELPER_FOLDERS = ['/usr/bin', '/bin', '/run/current-system/sw/bin', '/nix/var/nix/profiles/default/bin'] as const;

const runs = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The `sleep` a watcher waits with. A host that has no shell or no `sleep` where one belongs starts no tied child. */
export function tieHelper(exists: (path: string) => boolean = runs): string {
  const sleep = HELPER_FOLDERS.map(folder => `${folder}/sleep`).find(exists);
  if (!exists(TIED_SHELL) || sleep === undefined)
    throw new Error(
      `a child cannot be tied to the daemon on this host: ${TIED_SHELL} and a sleep in ${HELPER_FOLDERS.join(', ')} are needed; nothing was started`,
    );
  return sleep;
}

/** A child as the process table has it: its parent and start time, or that it has already ended. */
type ChildRead = { readonly parent: number; readonly start: string } | 'ended';

/** Read at once after the start, in the same turn, so the daemon has not yet reaped the child. Throws when unreadable. */
export function childIdentity(pid: number): ChildRead {
  if (process.platform === 'linux') {
    let stat: string;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ESRCH') return 'ended';
      throw error;
    }
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = fields[19];
    if (fields[0] === 'Z' || fields[0] === 'X') return 'ended';
    if (start === undefined || start === '') throw new Error(`the start time of process ${pid} cannot be read`);
    return { parent: Number(fields[1]), start };
  }
  const listed = Bun.spawnSync(['/bin/ps', '-o', 'ppid=', '-o', 'stat=', '-o', 'lstart=', '-p', String(pid)], {
    env: { ...WATCHER_ENVIRONMENT },
  });
  const words = listed.stdout.toString().trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0 && listed.exitCode === 1) return 'ended';
  if ((words[1] ?? '').startsWith('Z')) return 'ended';
  if (listed.exitCode !== 0 || words.length < 3) throw new Error(`the start time of process ${pid} cannot be read`);
  // As the watcher's own shell joins them.
  return { parent: Number(words[0]), start: words.slice(2).join(' ') };
}

/**
 * Watches the child `pid` this daemon has just started. A child that already ended needs no watcher. Anything that leaves
 * a LIVE child unwatched throws, and the caller ends the child: tied or not at all.
 */
export function watchTiedChild(pid: number, sleep: string): void {
  const child = childIdentity(pid);
  if (child === 'ended') return;
  if (child.parent !== process.pid) throw new Error(`process ${pid} is not this daemon's child; it cannot be tied`);
  // A session of its own, so a signal to the daemon's process group does not take the watcher with it.
  Bun.spawn([...watcherArguments({ pid, owner: process.pid, start: child.start }, sleep)], {
    cwd: '/',
    env: { ...WATCHER_ENVIRONMENT },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    detached: true,
  }).unref();
}
