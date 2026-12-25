/**
 * What the daemon reads about one process before it may end it: the number AND its start (a number alone can be used again),
 * its parent, its kernel short name, its cgroup, the program file it runs and who owns it. NEVER the command line, the
 * environment or a path inside the process: a ferret's own hold its whole brief, and a card never shows them.
 *
 * Pure over a {@link ProcSource}: the real one (commit 3) pins `/proc/<pid>` by an open directory handle so every read of one
 * process is of the SAME incarnation; a test hands a directory of made-up files. Nothing here signals anything.
 */
import { unifiedCgroupPath } from '../cgroups/scope.ts';

/** One process's pinned directory. `file` is undefined when it cannot be read (gone, or not ours). */
export interface ProcHandle {
  file(name: 'stat' | 'cgroup' | 'status'): Promise<string | undefined>;
  /** The program file's path (`/proc/<pid>/exe`), when readable. */
  exe(): Promise<string | undefined>;
  close(): Promise<void>;
}

/**
 * Where processes are read from. A source answers `undefined` ONLY for "that process is gone" (no such file, no such process) and,
 * for a program file, "the kernel will not tell it". EVERY OTHER failure (no free file handles, a busy computer, a refused
 * read) is a THROWN error: a failed read is never taken for a process that is gone, because a process missing from a table is a
 * process whose parents and group lose their protection.
 */
export interface ProcSource {
  /** Every process number now, in no order. Throws when the list cannot be read. */
  list(): Promise<readonly number[]>;
  /** The pinned directory of one process; undefined when it is already gone. Throws on any other failure. */
  open(pid: number): Promise<ProcHandle | undefined>;
}

export interface ProcFacts {
  readonly pid: number;
  /** The start as the kernel counts it (`stat` field 22), decimal. A check only: never shown. */
  readonly start: string;
  readonly ppid: number;
  /** The kernel's short name: at most 15 letters, control signs taken out. Never a command line. */
  readonly comm: string;
  readonly state: string;
  /** The unified cgroup path (`/user.slice/…`), or undefined where none can be read (no groups, a Mac). */
  readonly cgroup: string | undefined;
  /** The program file, or undefined. */
  readonly exe: string | undefined;
  readonly uid: number | undefined;
}

export type ProcTable = ReadonlyMap<number, ProcFacts>;

interface Stat {
  readonly comm: string;
  readonly state: string;
  readonly ppid: number;
  readonly start: string;
}

const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** `/proc/<pid>/stat`: the name sits in brackets and may hold spaces and brackets, so fields count from the LAST `)`. */
export function parseStat(text: string): Stat | undefined {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return undefined;
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/u);
  const ppid = Number(fields[1]);
  const start = fields[19];
  if (!Number.isSafeInteger(ppid) || start === undefined || !/^[0-9]{1,20}$/u.test(start)) return undefined;
  return {
    comm: text
      .slice(open + 1, close)
      .replace(CONTROL, '')
      .slice(0, 15),
    state: fields[0] ?? '?',
    ppid,
    start,
  };
}

/** The owner from `/proc/<pid>/status`: the first (real) id of its `Uid:` line. */
export function uidOf(status: string | undefined): number | undefined {
  const match = status === undefined ? null : /^Uid:\s+(\d+)/mu.exec(status);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * One process, read from one pinned directory: the start is read before and after the rest, and a process whose start moved
 * in between (a number used again) or that is a zombie is not here. Gone is `undefined`; a read that FAILS throws (see
 * {@link ProcSource}) and is never taken for gone.
 */
export async function readProcFacts(source: ProcSource, pid: number): Promise<ProcFacts | undefined> {
  if (!Number.isSafeInteger(pid) || pid < 1) return undefined;
  const handle = await source.open(pid);
  if (handle === undefined) return undefined;
  try {
    const firstText = await handle.file('stat');
    // No file is a process that is gone; a text that cannot be read as a stat line is NOT, and throws (no hole in the table).
    if (firstText === undefined) return undefined;
    const first = parseStat(firstText);
    if (first === undefined) throw new Error(`the stat of process ${pid} cannot be read`);
    if (first.state === 'Z' || first.state === 'X') return undefined;
    const cgroupText = await handle.file('cgroup');
    const uid = uidOf(await handle.file('status'));
    const exe = await handle.exe();
    const againText = await handle.file('stat');
    if (againText === undefined) return undefined;
    const again = parseStat(againText);
    if (again === undefined) throw new Error(`the stat of process ${pid} cannot be read`);
    if (again.start !== first.start) return undefined;
    return {
      pid,
      start: first.start,
      ppid: first.ppid,
      comm: first.comm,
      state: first.state,
      cgroup: cgroupText === undefined ? undefined : unifiedCgroupPath(cgroupText),
      exe,
      uid,
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Every process now, as a table by number. A process that LEAVES during the read is simply not in it; a read that FAILS makes the
 * whole table fail (it throws): a table with a hole where a daemon, tmux or an SSH login should be would leave their parents
 * and groups unprotected, so there is no such thing as a partial table.
 */
export async function readProcTable(source: ProcSource, concurrency = 64): Promise<ProcTable> {
  const pids = await source.list();
  const table = new Map<number, ProcFacts>();
  let next = 0;
  let failure: unknown;
  let failed = false;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < pids.length && !failed; index = next++) {
      try {
        const facts = await readProcFacts(source, pids[index] as number);
        if (facts !== undefined) table.set(facts.pid, facts);
      } catch (error) {
        if (!failed) failure = error;
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pids.length) }, worker));
  if (failed) throw failure instanceof Error ? failure : new Error('a process could not be read');
  return table;
}

/** The last step of a path: `/usr/bin/fyd` → `fyd`. A program file the kernel marks deleted loses that suffix. */
export function baseName(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const last = path
    .replace(/ \(deleted\)$/u, '')
    .split('/')
    .pop();
  return last === undefined || last === '' ? undefined : last;
}

/**
 * The program a file IS, whichever way it was installed: a Nix wrapper runs the real program as `.fyd-wrapped` (a leading dot and
 * a `-wrapped` or `-unwrapped` tail), a plain install as `fyd`. Every comparison of a program (a daemon, tmux, the tunnel) goes
 * through this, so the wrapped form is never a way past the list.
 */
export function programOf(path: string | undefined): string | undefined {
  const name = baseName(path);
  if (name === undefined) return undefined;
  const bare = name.replace(/^\.+/u, '').replace(/-(?:un)?wrapped_*$/u, '');
  return bare === '' ? undefined : bare;
}

/** A cgroup path's steps, outermost first. */
export function cgroupSteps(cgroup: string | undefined): readonly string[] {
  return cgroup === undefined ? [] : cgroup.split('/').filter(step => step !== '');
}
