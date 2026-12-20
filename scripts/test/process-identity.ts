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
 * - {@link namespaceToken}: the process table a pid is meaningful in (`/proc/self/ns/pid` and the boot id on Linux; one
 *   host-wide token elsewhere). A record made in another table says nothing about a pid here.
 */
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export type Lookup =
  | { readonly state: 'running'; readonly start: string }
  | { readonly state: 'gone' }
  | { readonly state: 'unknown' };

const procfs = (): boolean => existsSync('/proc/self/stat');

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
    return fields[0] === 'Z' || fields[0] === 'X' ? { state: 'gone' } : { state: 'running', start };
  }
  const listed = spawnSync('/bin/ps', ['-o', 'stat=', '-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' });
  if (listed.error !== undefined || listed.status === null) return { state: 'unknown' };
  const words = (listed.stdout ?? '').trim().split(/\s+/u).filter(Boolean);
  // `ps` answers 1 with nothing for a pid that is not there.
  if (words.length === 0) return listed.status === 1 ? { state: 'gone' } : { state: 'unknown' };
  if (listed.status !== 0) return { state: 'unknown' };
  if ((words[0] ?? '').startsWith('Z')) return { state: 'gone' };
  return words.length > 1 ? { state: 'running', start: words.slice(1).join('_') } : { state: 'unknown' };
}

/** When the process under `pid` started, or `undefined` when it is not running (or cannot be told). */
export function startOf(pid: number): string | undefined {
  const found = lookup(pid);
  return found.state === 'running' ? found.start : undefined;
}

/** The process table this process's pids belong to: pid namespace and boot on Linux, one token for the host elsewhere. */
export function namespaceToken(): string {
  if (!procfs()) return 'host';
  let space = 'none';
  let boot = 'none';
  try {
    space = readlinkSync('/proc/self/ns/pid');
  } catch {
    // A sandbox that hides it: every reader in it sees the same table, so 'none' still compares equal.
  }
  try {
    boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || 'none';
  } catch {
    // No boot id: the namespace alone is the token.
  }
  return `${space}/${boot}`;
}

/** What a record made in `recorded`'s table says about its owner, read from the table `current` names. */
export type OwnerStatus = 'running' | 'gone' | 'unknown';

/**
 * Whether the owner a record names still runs. `gone` only when this table can PROVE it: the same table answered "no such
 * process" (or a process with another start time). A record from another table, or a table that cannot be read, is
 * `unknown`, and an `unknown` owner's root is left alone.
 */
export function ownerStatus(
  owner: { readonly pid: number; readonly start: string; readonly space: string },
  look: (pid: number) => Lookup = lookup,
  current: string = namespaceToken(),
): OwnerStatus {
  if (owner.space !== current) {
    // Another boot: nothing from that boot runs now, so its owner is certainly gone. Another namespace of this boot proves nothing.
    const [, was = ''] = splitToken(owner.space);
    const [, now = ''] = splitToken(current);
    return was !== '' && now !== '' && was !== 'none' && now !== 'none' && was !== now ? 'gone' : 'unknown';
  }
  const found = look(owner.pid);
  if (found.state === 'unknown') return 'unknown';
  return found.state === 'running' && found.start === owner.start ? 'running' : 'gone';
}

const splitToken = (token: string): readonly [string, string] => {
  const at = token.lastIndexOf('/');
  return at === -1 ? [token, ''] : [token.slice(0, at), token.slice(at + 1)];
};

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
