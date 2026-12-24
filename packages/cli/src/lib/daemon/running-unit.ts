/**
 * Which systemd user unit the RUNNING daemon lives in, found read-only from the daemon's own pid (Linux only).
 *
 * `fy daemon restart` drives the unit it installed; a daemon started under another, hand-written unit refuses
 * (`DaemonOwnershipError`) and the person needs the restart for the unit that really holds it. The answer comes from
 * the pid in the run record, that pid's cgroup and ONE `systemctl --user show` of that unit: nothing is started,
 * stopped or written, and every miss is `undefined` so the caller falls back to the generic words.
 *
 * Sitting in a unit's cgroup is not enough to be that unit's daemon (unscoped processes live in `fyd.service` too), so
 * the unit is named only when its MainPID is the run record's pid and, when it pins an `FY_HOME`, that home is this one.
 */
import { resolve } from 'node:path';
import { parseDaemonRun } from '../address.ts';

/** The reads this takes; each says `undefined` when it cannot answer. */
export interface RunningUnitReads {
  /** The text of the daemon's run record. */
  runRecord(): Promise<string | undefined>;
  /** `/proc/<pid>/cgroup`. */
  cgroup(pid: number): Promise<string | undefined>;
  /** `systemctl --user show -p MainPID -p KillMode -p Environment -- <unit>`'s output. */
  show(unit: string): Promise<string | undefined>;
}

/** What restarting the unit does to running ferrets: `process` keeps them; `unknown` is a KillMode that could not be read. */
type UnitKillMode = 'process' | 'other' | 'unknown';

export interface RunningUnit {
  /** The unit's name: `fy5.service`. */
  readonly unit: string;
  readonly killMode: UnitKillMode;
  /** The pid the run record names, and the unit's MainPID: the one process this unit holds. */
  readonly pid: number;
}

const USER_MANAGER = /\/user@\d+\.service\//u;
/** A service name safe to hand `systemctl` and to print: no leading `-`, only the characters a unit name has. */
const UNIT_NAME = /^[A-Za-z0-9:_.\\@][A-Za-z0-9:_.\\@-]*\.service$/u;

/**
 * The user unit a cgroup file puts its process in: the last path segment of the unified entry, when it is a service
 * under a `user@<uid>.service` manager. A scope (a terminal's own) or a system unit is no unit `systemctl --user` can restart.
 */
export function unitOfCgroup(text: string): string | undefined {
  const line = text.split('\n').find(entry => entry.startsWith('0::'));
  const path = line?.slice(3).trim();
  if (path === undefined || !USER_MANAGER.test(path)) return undefined;
  const unit = path.slice(path.lastIndexOf('/') + 1);
  return UNIT_NAME.test(unit) && !/^user@\d+\.service$/u.test(unit) ? unit : undefined;
}

/** A `Key=value` line out of `systemctl show` output. */
const propertyOf = (output: string, key: string): string | undefined =>
  new RegExp(`^${key}=(.*)$`, 'mu').exec(output)?.[1]?.trim();

/** The `FY_HOME` a unit's `Environment=` line pins (a value with spaces is quoted whole), if any. */
const pinnedHome = (environment: string): string | undefined =>
  /(?:^|\s)"FY_HOME=([^"]*)"/u.exec(environment)?.[1] ?? /(?:^|\s)FY_HOME=(\S*)/u.exec(environment)?.[1];

const killModeOf = (value: string | undefined): UnitKillMode =>
  value === undefined || value === '' ? 'unknown' : value === 'process' ? 'process' : 'other';

export async function findRunningUnit(reads: RunningUnitReads, home: string): Promise<RunningUnit | undefined> {
  const run = parseDaemonRun(await reads.runRecord());
  if (run === undefined) return undefined;
  const cgroup = await reads.cgroup(run.pid);
  const unit = cgroup === undefined ? undefined : unitOfCgroup(cgroup);
  if (unit === undefined) return undefined;
  const shown = (await reads.show(unit)) ?? '';
  if (propertyOf(shown, 'MainPID') !== String(run.pid)) return undefined;
  const pinned = pinnedHome(propertyOf(shown, 'Environment') ?? '');
  if (pinned !== undefined && resolve(pinned) !== resolve(home)) return undefined;
  return { unit, killMode: killModeOf(propertyOf(shown, 'KillMode')), pid: run.pid };
}
