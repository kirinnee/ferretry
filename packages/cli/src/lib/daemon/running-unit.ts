/**
 * Which systemd user unit the RUNNING daemon lives in, found read-only from the daemon's own pid (Linux only).
 *
 * `fy daemon restart` drives the unit it installed; a daemon started under another, hand-written unit refuses
 * (`DaemonOwnershipError`) and the person needs the restart for the unit that really holds it. The answer comes from
 * the pid in the run record and that pid's cgroup: nothing is started, stopped or written, and every miss is
 * `undefined` so the caller falls back to the generic words.
 */
import { parseDaemonRun } from '../address.ts';

/** The three reads this takes; each says `undefined` when it cannot answer. */
export interface RunningUnitReads {
  /** The text of the daemon's run record. */
  runRecord(): Promise<string | undefined>;
  /** `/proc/<pid>/cgroup`. */
  cgroup(pid: number): Promise<string | undefined>;
  /** `systemctl --user show -p KillMode <unit>`'s output. */
  killMode(unit: string): Promise<string | undefined>;
}

export interface RunningUnit {
  /** The unit's name: `fy5.service`. */
  readonly unit: string;
  /** Whether restarting it leaves the ferrets alone: `KillMode=process`. */
  readonly keepsFerrets: boolean;
}

const USER_MANAGER = /\/user@\d+\.service\//u;

/**
 * The user unit a cgroup file puts its process in: the last path segment of the unified entry, when it is a service
 * under a `user@<uid>.service` manager. A scope (a terminal's own) or a system unit is no unit `systemctl --user` can restart.
 */
export function unitOfCgroup(text: string): string | undefined {
  const line = text.split('\n').find(entry => entry.startsWith('0::'));
  const path = line?.slice(3).trim();
  if (path === undefined || !USER_MANAGER.test(path)) return undefined;
  const unit = path.slice(path.lastIndexOf('/') + 1);
  return unit.endsWith('.service') && !/^user@\d+\.service$/u.test(unit) ? unit : undefined;
}

/** `KillMode=` out of `systemctl show` output. */
const killModeOf = (output: string): string | undefined => /^KillMode=(.*)$/mu.exec(output)?.[1]?.trim();

export async function findRunningUnit(reads: RunningUnitReads): Promise<RunningUnit | undefined> {
  const run = parseDaemonRun(await reads.runRecord());
  if (run === undefined) return undefined;
  const cgroup = await reads.cgroup(run.pid);
  const unit = cgroup === undefined ? undefined : unitOfCgroup(cgroup);
  if (unit === undefined) return undefined;
  return { unit, keepsFerrets: killModeOf((await reads.killMode(unit)) ?? '') === 'process' };
}
