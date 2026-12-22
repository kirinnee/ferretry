/**
 * Starts the watcher of a tied child (`../tied-start.ts`, which owns the script and says why). Everything the watcher is
 * given comes from here: its shell and `sleep` from fixed system folders, its environment from the kernel, and the
 * child's start time from the host's own process table.
 */
import { readFileSync, statSync } from 'node:fs';
import { TIED_SHELL, watcherArguments, WATCHER_ENVIRONMENT } from '../tied-start.ts';

/** Where `sleep` is looked for, in order. Never a `PATH`: the child's is the caller's to choose. */
const HELPER_FOLDERS = ['/usr/bin', '/bin', '/run/current-system/sw/bin', '/nix/var/nix/profiles/default/bin'] as const;

/** Whether a file is there and anybody may run it. */
const runs = (path: string): boolean => ((statSync(path, { throwIfNoEntry: false })?.mode ?? 0) & 0o111) !== 0;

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

/** What the host's process table says, so that each way it can answer is tried on its own (the real ones are the defaults). */
export interface ProcessReads {
  /** `/proc` is there: Linux. Otherwise `/bin/ps` is asked. */
  readonly proc: boolean;
  /** `/proc/<pid>/stat`, whole; throws with a `code` when it cannot be read. */
  readonly stat: (pid: number) => string;
  /** `ps -o ppid= -o stat= -o lstart= -p <pid>` with the watcher's environment; absent, the real `/bin/ps`. */
  readonly ps?: (pid: number) => { readonly out: string; readonly code: number };
  /** Starts the watcher: a shell of its own, in a session of its own, that outlives nothing it should not. */
  readonly start: (command: readonly string[]) => void;
}

const REAL_READS: ProcessReads = {
  proc: process.platform === 'linux',
  stat: pid => readFileSync(`/proc/${pid}/stat`, 'latin1'),
  start: command => {
    // A session of its own, so a signal to the daemon's process group does not take the watcher with it.
    Bun.spawn([...command], {
      cwd: '/',
      env: { ...WATCHER_ENVIRONMENT },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      detached: true,
    }).unref();
  },
};

/** What `/bin/ps` says of one process. */
const psOf = (pid: number): { readonly out: string; readonly code: number } => {
  const listed = Bun.spawnSync(['/bin/ps', '-o', 'ppid=', '-o', 'stat=', '-o', 'lstart=', '-p', String(pid)], {
    env: { ...WATCHER_ENVIRONMENT },
  });
  return { out: listed.stdout.toString(), code: listed.exitCode ?? 1 };
};

/** Read at once after the start, in the same turn, so the daemon has not yet reaped the child. Throws when unreadable. */
function childIdentity(pid: number, reads: ProcessReads): ChildRead {
  if (reads.proc) {
    let stat: string;
    try {
      stat = reads.stat(pid);
    } catch (error) {
      if (['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) return 'ended';
      throw error;
    }
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = fields[19];
    if (fields[0] === 'Z' || fields[0] === 'X') return 'ended';
    if (start === undefined || start === '') throw new Error(`the start time of process ${pid} cannot be read`);
    return { parent: Number(fields[1]), start };
  }
  const listed = (reads.ps ?? psOf)(pid);
  const words = listed.out.trim().split(/\s+/u).filter(Boolean);
  if ((words.length === 0 && listed.code === 1) || (words[1] ?? '').startsWith('Z')) return 'ended';
  if (listed.code !== 0 || words.length < 3) throw new Error(`the start time of process ${pid} cannot be read`);
  // As the watcher's own shell joins them.
  return { parent: Number(words[0]), start: words.slice(2).join(' ') };
}

/**
 * Watches the child `pid` this daemon has just started. A child that already ended needs no watcher. Anything that leaves
 * a LIVE child unwatched throws, and the caller ends the child: tied or not at all.
 */
export function watchTiedChild(
  pid: number,
  sleep: string,
  reads: ProcessReads = REAL_READS,
  owner: number = process.pid,
): void {
  const child = childIdentity(pid, reads);
  if (child === 'ended') return;
  if (child.parent !== owner) throw new Error(`process ${pid} is not this daemon's child; it cannot be tied`);
  reads.start(watcherArguments({ pid, owner, start: child.start }, sleep));
}
