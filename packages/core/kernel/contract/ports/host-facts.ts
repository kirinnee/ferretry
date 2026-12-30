/**
 * Where the owner's files are, read-only (today's `homedir()`). A name, never a capability: nothing here opens,
 * resolves or reaches a path; reaching one goes through a declared root.
 */
/** A per-process file under `/proc/<pid>/` (or `/proc/self/`) that `hostFacts.procFile` reads. */
export type ProcPidFile = 'stat' | 'status' | 'comm' | 'cmdline' | 'cgroup' | 'statm';

/** A machine-wide file under `/proc/` that `hostFacts.procSystemFile` reads. */
export type ProcSystemFile =
  | 'stat'
  | 'meminfo'
  | 'sys/kernel/pid_max'
  | 'sys/kernel/random/boot_id'
  | 'net/tcp'
  | 'net/tcp6';

/** A cgroup-v2 interface file under `/sys/fs/cgroup/<path>/` that `hostFacts.cgroupFile` reads. */
export type CgroupFile =
  | 'cgroup.controllers'
  | 'cgroup.procs'
  | 'memory.events'
  | 'memory.events.local'
  | 'memory.high'
  | 'memory.max'
  | 'memory.swap.max'
  | 'pids.max'
  | 'cpu.weight'
  | 'cpu.max';

/**
 * Whether a daemon a test booted must refuse to launch a real harness, and where it looks for one. The kernel decides
 * `active` ONCE at boot (`FERRETRY_TEST=1`, or the home's real path under `os.tmpdir()`, `/tmp` or `/var/folders`)
 * and hands the daemon's `PATH`; no plugin reads the environment.
 */
export interface HostLaunchGuard {
  readonly active: boolean;
  /** The daemon's `PATH`; absent when it has none. */
  readonly searchPath?: string;
  /**
   * Where the client program this daemon belongs to would stand, as an absolute path: BESIDE the running daemon (the install's link,
   * not the store path behind it). Never one found on a `PATH`: another version's client, or a ferret's own folder, could stand
   * there. No file is looked at: whether a runnable file stands there is for the caller to ask. Absent for a daemon run from source
   * (its folder is the runtime's, not an install), and when no name or no absolute
   * program is known. Read when asked.
   */
  readonly clientProgram?: string;
}

/**
 * What the MCP neutral launch (docs/mcp-scopes.md › The neutral launch) takes from the daemon's own machine, decided by the
 * kernel so no plugin reads the environment or a file for it: the absolute `env` it started (never looked up on a PATH),
 * and the daemon's own value of each ordinary variable (user, locale and certificate settings) that is set. Never proxy values.
 */
export interface HostNeutralLaunch {
  /** The absolute path of `env` (`/usr/bin/env`, else `/bin/env`); absent when the machine has neither. */
  readonly envProgram?: string;
  readonly ordinary: Readonly<Record<string, string>>;
}

/**
 * The machine reads today's Terminals made through `node:fs` (its interim `adapters/host/fs.ts`), as narrow methods
 * that each name one kind of file: a pid is a whole number, a descriptor is digits, a cgroup path is plain segments,
 * and no method takes a free path. Each throws as the read it replaces did (a vanished process, a missing file), so
 * a caller keeps its own catch.
 */
export interface HostFactsPort {
  /** `process.platform`. */
  readonly platform: string;
  /** `os.availableParallelism()`. */
  readonly cpus: number;
  /** `os.totalmem()`. */
  readonly totalMemoryBytes: number;
  /** The numeric entries of `/proc`. */
  pids(): Promise<readonly number[]>;
  procFile(pid: number | 'self', file: ProcPidFile): Promise<string>;
  procSystemFile(file: ProcSystemFile): Promise<string>;
  /** `readdir /proc/<pid>/task`. */
  procTasks(pid: number): Promise<readonly string[]>;
  /** `/proc/<pid>/task/<task>/children`. */
  procTaskChildren(pid: number, task: number): Promise<string>;
  /** `readdir /proc/<pid>/fd`. */
  procFds(pid: number): Promise<readonly string[]>;
  /** `readlink /proc/<pid>/fd/<fd>`. */
  procFdLink(pid: number, fd: string): Promise<string>;
  /** What `stat /proc/<pid>/fd/<fd>` reaches: whether a character device, and which (`rdev`). */
  procFdReach(pid: number, fd: string): Promise<{ readonly character: boolean; readonly device: number }>;
  /** `readlink /proc/<pid>/exe`. */
  procExecutable(pid: number): Promise<string>;
  /**
   * `readlink /proc/<pid>/cwd`: the folder the process works in NOW, as the one fact the move gate uses to classify a
   * `.mcp.json` server. Read-only and values-free (a path, no environment, no arguments). `undefined` when the
   * process is gone, is another user's, has a working folder that was removed, or the host has no procfs (darwin
   * always answers `undefined`). A pid that is not a whole number refuses like every other read. It is only a read:
   * the caller proves the pid is a descendant it already holds before asking; this method reads that one `cwd` link
   * and nothing else.
   */
  procWorkingDirectory(pid: number): Promise<string | undefined>;
  /**
   * Whether the process was STARTED with a variable of this name (`/proc/<pid>/environ`): yes or no, never a value and never another
   * name, so no secret of a process leaves this read. `undefined` when it cannot be known: the process is gone or another user's, it
   * shows no environment, or the host has no procfs. A name that is not one refuses, like a pid that is not a whole number.
   */
  procHasVariable(pid: number, name: string): Promise<boolean | undefined>;
  /** `/sys/fs/cgroup/<path>/<file>`; `path` is relative (`''` is the root). */
  cgroupFile(path: string, file: CgroupFile): Promise<string>;
  /** `readdir /sys/fs/cgroup/<path>`. */
  cgroupChildren(path: string): Promise<readonly string[]>;
  /**
   * A block device's I/O scheduler (`/sys/dev/block/<major>:<minor>`, resolved; a partition reads its parent
   * disk's `queue/scheduler`): the device's name and the file's text.
   */
  blockScheduler(major: number, minor: number): Promise<{ readonly device: string; readonly scheduler: string }>;
  /**
   * `statfs` of ONE absolute folder: the bytes a writer who is not the superuser could still put on the disk that
   * holds it. A free path by design, and the one fact it gives is a number: it opens, lists and reads nothing. `undefined`
   * when the folder is not there (a first install has no models folder yet) or the host cannot say.
   */
  diskFreeBytes(folder: string): Promise<number | undefined>;
  /** One statfs snapshot for a ratio: available and total bytes must never come from different samples. */
  diskSpace(folder: string): Promise<{ readonly freeBytes: number; readonly totalBytes: number } | undefined>;
  /** The launch-guard fact (see {@link HostLaunchGuard}); like every host fact, refused to a plugin without `permissions.hostFacts`. */
  launchGuard(): HostLaunchGuard;
  /** The neutral-launch fact (see {@link HostNeutralLaunch}); like every host fact, refused to a plugin without `permissions.hostFacts`. */
  neutralLaunch(): Promise<HostNeutralLaunch>;
  /**
   * The client program this daemon belongs to, as an absolute path, when a regular file this user may run stands BESIDE the running
   * compiled daemon (the install's link, not the store path behind it): what {@link HostLaunchGuard.clientProgram} names, looked at
   * on the disk (links followed, never run, never opened). `undefined` when none stands there, for a daemon run from source and when
   * the host was not told. Never one found on a `PATH`. Read when asked.
   */
  launchedClient(): Promise<string | undefined>;
}
