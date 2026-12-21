/**
 * Who a process IS, not only which number it holds: its pid AND the time it started, read from the host, and the process
 * table (pid namespace, boot) the pid belongs to. Every sweep and watcher of a test run signals through here.
 *
 * WHY. A pid is reused. The sweeps keep targets across a grace period (seconds), so a number found at the start can
 * name a different process by the time it is signalled; a watcher that cannot read its owner must not call it dead.
 *
 * WHAT IT GIVES.
 * - {@link lookup}: `running` (with its start), `gone`, or `unknown` (the table could not be read: a permission error, no
 *   `/bin/ps`, a table that is not this one). Never `gone` for anything it could not prove.
 * - {@link signalIfSame}: reads the identity again, right before the signal, and sends it only to the process it was
 *   found as. GAP (declared): between that read and the `kill` there is a window of microseconds in which the process
 *   could exit and its pid be reused; Node and Bun have no `pidfd`, so nothing closes it. The window is one syscall wide.
 * - {@link namespaceToken}: the process table a pid is meaningful in (pid namespace and boot id on Linux; `darwin` and
 *   the boot session on macOS), or nothing when either cannot be read: there is no stand-in value two unreadable tables
 *   could share. A record made in another table says nothing about a pid here.
 * - {@link ownerStatus}: the ONE rule for whether a recorded owner is gone. `leak-watch.ts`'s scan calls it and its shell
 *   watcher asks it by command line (`process-identity.ts status <pid> <start> <table>`).
 */
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export type Lookup =
  | { readonly state: 'running'; readonly start: string; readonly parent?: number }
  | { readonly state: 'gone' }
  | { readonly state: 'unknown' };

const procfs = (): boolean => existsSync('/proc/self/stat');

/** `ps` writes a start time in the reader's language and zone; every reader of one must write it the same way. */
const psEnv = (): NodeJS.ProcessEnv => ({ ...process.env, LC_ALL: 'C', TZ: 'UTC0' });

/** The state and start time of the process under `pid`. */
export function lookup(pid: number): Lookup {
  if (!Number.isInteger(pid) || pid <= 0) return { state: 'gone' };
  if (procfs()) {
    let stat: string;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
    } catch (error) {
      // ENOENT/ESRCH: this table has no such process. Anything else (EACCES, EMFILE, EIO) proves nothing.
      const code = (error as NodeJS.ErrnoException).code;
      return code === 'ENOENT' || code === 'ESRCH' ? { state: 'gone' } : { state: 'unknown' };
    }
    // Fields after the parenthesised command name: state, then 21 more; the start time is field 22.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = fields[19];
    if (start === undefined || start === '') return { state: 'unknown' };
    return fields[0] === 'Z' || fields[0] === 'X'
      ? { state: 'gone' }
      : { state: 'running', start, parent: Number(fields[1]) };
  }
  const listed = spawnSync('/bin/ps', ['-o', 'ppid=', '-o', 'stat=', '-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: psEnv(),
  });
  if (listed.error !== undefined || listed.status === null) return { state: 'unknown' };
  const words = (listed.stdout ?? '').trim().split(/\s+/u).filter(Boolean);
  // `ps` answers 1 with nothing for a pid that is not there.
  if (words.length === 0) return listed.status === 1 ? { state: 'gone' } : { state: 'unknown' };
  if (listed.status !== 0) return { state: 'unknown' };
  if ((words[1] ?? '').startsWith('Z')) return { state: 'gone' };
  return words.length > 2
    ? { state: 'running', start: words.slice(2).join('_'), parent: Number(words[0]) }
    : { state: 'unknown' };
}

/** One process of a snapshot: who it is, whose child it was and what it runs, all read together. */
export interface TableRow extends Identified {
  readonly ppid: number;
  /** The argument list with its boundaries, where the host has a native source for it (`/proc`); absent elsewhere. */
  readonly words?: readonly string[];
  /** The command line as one string, for a message and for the hosts with no argument list. */
  readonly args: string;
}

/** Thrown when the process table cannot be listed: a sweep that saw nothing has not swept. */
export class UnreadableTableError extends Error {}

/** One row, its identity read on both sides of its command line so a pid reused between them is no row at all. */
function procRow(pid: number): TableRow | undefined {
  const before = lookup(pid);
  if (before.state !== 'running' || before.parent === undefined) return undefined;
  let words: string[];
  try {
    words = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
  } catch {
    return undefined;
  }
  if (words.at(-1) === '') words.pop();
  const after = lookup(pid);
  if (after.state !== 'running' || after.start !== before.start || after.parent !== before.parent) return undefined;
  return { pid, ppid: before.parent, start: before.start, words, args: words.join(' ') };
}

/** Every process with its identity, parent and command line, taken in one pass. */
export function processTable(): readonly TableRow[] {
  if (procfs())
    return readdirSync('/proc')
      .filter(entry => /^\d+$/u.test(entry))
      .flatMap(entry => procRow(Number(entry)) ?? []);
  const listed = spawnSync('/bin/ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'args='], {
    encoding: 'utf8',
    env: psEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (listed.error !== undefined || listed.status !== 0) throw new UnreadableTableError('ps could not list processes');
  // `lstart` is five words ("Mon Dec 20 10:00:00 2026"), joined as `lookup` joins them.
  return listed.stdout.split('\n').flatMap(line => {
    const [, pid, ppid, start, args = ''] =
      /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/u.exec(line) ?? [];
    return pid === undefined || ppid === undefined || start === undefined
      ? []
      : [{ pid: Number(pid), ppid: Number(ppid), start: start.split(/\s+/u).join('_'), args }];
  });
}

/**
 * The processes of `table` that descend from `top`, proven. A row's `ppid` is a number, and a number is reused, so each
 * child is read AGAIN (same start, same parent) and its parent is then read again too: the parent held that pid on both
 * sides of the read that named it. Any change drops that process and everything under it, and a `top` that changed
 * drops them all.
 */
export function provenDescendants(
  table: readonly TableRow[],
  top: Identified,
  look: (pid: number) => Lookup = lookup,
): readonly Identified[] {
  if (!stillRuns(top, look)) return [];
  const found: Identified[] = [];
  const seen = new Set([top.pid]);
  const parents: Identified[] = [top];
  for (const parent of parents) {
    for (const row of table) {
      if (row.ppid !== parent.pid || seen.has(row.pid)) continue;
      const now = look(row.pid);
      if (now.state !== 'running' || now.start !== row.start || now.parent !== parent.pid) continue;
      if (!stillRuns(parent, look)) break;
      seen.add(row.pid);
      const child = { pid: row.pid, start: row.start };
      found.push(child);
      parents.push(child);
    }
  }
  return stillRuns(top, look) ? found : [];
}

/** When the process under `pid` started, or `undefined` when it is not running (or cannot be told). */
export function startOf(pid: number): string | undefined {
  const found = lookup(pid);
  return found.state === 'running' ? found.start : undefined;
}

/** `<table>/<boot>`, each positively read: a Linux pid namespace or `darwin`, and a boot's own id. */
const TOKEN = /^(pid:\[\d+\]|darwin)\/([0-9A-Fa-f][0-9A-Za-z-]+)$/u;

/** What the token is read from; the real host by default. */
export interface TableFacts {
  readonly platform: string;
  readonly namespace: () => string;
  readonly boot: () => string;
}

const hostFacts: TableFacts = {
  platform: process.platform,
  namespace: () => readlinkSync('/proc/self/ns/pid'),
  boot: () => {
    if (process.platform === 'linux') return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const asked = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8' });
    return asked.status === 0 ? asked.stdout.trim() : '';
  },
};

/**
 * The process table this process's pids belong to, or `undefined` when it cannot be established (another platform, a
 * sandbox that hides the namespace, no boot id): then no record is made and no record is judged.
 */
export function namespaceToken(facts: TableFacts = hostFacts): string | undefined {
  try {
    const space = facts.platform === 'linux' ? facts.namespace() : facts.platform === 'darwin' ? 'darwin' : '';
    const token = `${space}/${facts.boot()}`;
    return TOKEN.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

/** What a record made in `recorded`'s table says about its owner, read from the table `current` names. */
export type OwnerStatus = 'running' | 'gone' | 'unknown';

/**
 * Whether the owner a record names still runs. `gone` only when it can be PROVEN: the record's boot is over, or this very
 * table answered "no such process" (or a process with another start time). Either table not established, another
 * namespace of this boot, or a pid that cannot be read, is `unknown`, and an `unknown` owner's root is left alone.
 */
export function ownerStatus(
  owner: { readonly pid: number; readonly start: string; readonly space: string },
  look: (pid: number) => Lookup = lookup,
  current: string = namespaceToken() ?? '',
): OwnerStatus {
  const recorded = TOKEN.exec(owner.space);
  const read = TOKEN.exec(current);
  if (recorded === null || read === null) return 'unknown';
  // Another boot: nothing from that boot runs now, so its owner is certainly gone.
  if (recorded[2] !== read[2]) return 'gone';
  if (recorded[1] !== read[1]) return 'unknown';
  const found = look(owner.pid);
  if (found.state === 'unknown') return 'unknown';
  return found.state === 'running' && found.start === owner.start ? 'running' : 'gone';
}

/** A process as it was found: the number and the start time it had then. */
export interface Identified {
  readonly pid: number;
  readonly start: string;
}

/** Whether the process found as `target` still runs as the same process. */
export const stillRuns = (target: Identified, look: (pid: number) => Lookup = lookup): boolean => {
  const found = look(target.pid);
  return found.state === 'running' && found.start === target.start;
};

/**
 * Sends `signal` to `target` only if it is still the process it was found as, read again just before the signal.
 * `sent`; `changed` (another process holds the pid now, or it is gone); or `unknown` (the table could not be read: not signalled).
 */
export function signalIfSame(
  target: Identified,
  signal: NodeJS.Signals,
  look: (pid: number) => Lookup = lookup,
  send: (pid: number, signal: NodeJS.Signals) => void = (pid, name) => process.kill(pid, name),
): 'sent' | 'changed' | 'unknown' {
  // Never init, never a group (`kill(0)`, `kill(-n)`): a target is one process that is not pid 1.
  if (!Number.isInteger(target.pid) || target.pid <= 1) return 'changed';
  const found = look(target.pid);
  if (found.state === 'unknown') return 'unknown';
  if (found.state !== 'running' || found.start !== target.start) return 'changed';
  try {
    send(target.pid, signal);
    return 'sent';
  } catch {
    return 'changed';
  }
}

if (import.meta.main) {
  const [command, pid, start, space] = process.argv.slice(2);
  if (command !== 'status' || pid === undefined || start === undefined || space === undefined) {
    console.error('usage: process-identity.ts status <pid> <start time> <process table>');
    process.exit(2);
  }
  console.log(ownerStatus({ pid: Number(pid), start, space }));
}
