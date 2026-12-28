/**
 * How much of the last ten seconds some task spent STALLED waiting for the machine, each 0 to 100, from Linux's pressure-stall
 * files (`/proc/pressure/{cpu,memory,io}`). A key is ABSENT when the platform or kernel gives no such reading (macOS, no PSI, a
 * container that hides it): that signal is off, never "zero stalled". `io` is the share ALL tasks were stalled (`full`).
 */
export interface MachineStalls {
  readonly cpu?: number;
  readonly memory?: number;
  readonly io?: number;
}

/** Numeric machine counters without process identities or paths. */
export interface MachinePressure {
  readonly loadPerCpu: number;
  /** The pressure-stall readings, whole machine (every project's work on it, not only this daemon's ferrets). Absent: none read. */
  readonly stalls?: MachineStalls;
  /** Absent when the platform supplies no supported available-memory opinion. */
  readonly freeMemoryRatio?: number;
  readonly daemonRssBytes: number;
}

/** A disk in bytes: free and total from one snapshot. */
export interface DiskSpace {
  readonly freeBytes: number;
  readonly totalBytes: number;
}

/** What a disk that holds new starts has free, and how much of it has to be free before they go on. */
export interface MachineDiskHold {
  readonly freeBytes: number;
  readonly wantBytes: number;
}

/**
 * The shared decision, updated at most once a second. Missing CPU/memory sheds optional work; a known nearly-full
 * disk can still hold starts. CPU/memory recovery releases their holds immediately; the disk
 * holds while BOTH under 5 % and under 20 GB of it are free, and releases at 6 % or 24 GB.
 */
export interface MachineHold {
  /** CPU/memory is still unreadable while a separate known disk opinion holds starts. Keep its missing-reading notice open. */
  readonly pressureMissing?: true;
  readonly shedOptional: boolean;
  readonly holdStarts: boolean;
  /**
   * Starts are held ONLY because the machine's CPU is busy (the load average or the CPU stall) and nothing else holds: free
   * memory is readable and above its line, the disk is readable and has room, the daemon's own memory and loop are fine, and
   * neither the memory stall nor the IO stall is closed. The hold's `reason` names one cause only, so this is the one fact a
   * start line may let a long-waiting start through on. Internal: no daemon answer carries it.
   */
  readonly cpuOnly?: true;
  readonly reason: 'healthy' | 'delay' | 'memory' | 'daemon-memory' | 'load' | 'disk' | 'unknown';
  /** While the disk holds starts, whichever reason wins: the numbers a sentence about it says. */
  readonly disk?: MachineDiskHold;
}

/**
 * WHICH pressures the shared decision stands on right now, and how full each is. The hold names only the winning reason
 * (memory beats disk); this names every one that is active, so a notice can say all of them. Absent key = not strained.
 * Numbers only, read from the guard's own last sample, never guessed.
 */
export interface MachineStrain {
  /** Free share (0..1) of the disk while its start hold stands. */
  readonly disk?: number;
  /** Free share (0..1) of the machine's available memory while it is under its line. */
  readonly memory?: number;
  /** The daemon's own resident memory, in bytes, while it is over its line. */
  readonly daemonMemoryBytes?: number;
  /** This sample had no usable disk reading: no opinion about the disk (not "the disk is fine"), so a consumer must not end anything on it. */
  readonly diskUnread?: true;
  /** The machine's load per core while it is over its line (the load hold). */
  readonly load?: number;
  /** The loop is answering late enough to hold starts, or has been slow long enough to shed optional work. */
  readonly delayed?: true;
}

/**
 * How the daemon is keeping up, as numbers: the loop's own lateness and the free space of the disk Ferretry's state lives
 * on. The same figures `/healthz` and the machine decision hold, with no folder, path or process name in them.
 */
export interface MachineHealth {
  /** The 99th-percentile lateness of the recent loop ticks, in ms. */
  readonly p99Ms: number;
  /** How many CPU cores and how much memory the machine has, as the host reports them; absent when it cannot say (never zero). */
  readonly cpus?: number;
  readonly totalMemoryBytes?: number;
  /** The state folder's disk, one snapshot at most two minutes old; absent when it was never read, is older, or the host cannot say (never zero). */
  readonly disk?: { readonly freeBytes: number; readonly totalBytes: number };
}

/** The event loop's read-only account of its lateness and sampled machine pressure. No write or restart lever. */
export interface LoopPort extends WorkPort {
  /**
   * Last sampled, validated numeric pressure, read-only. Total: undefined explicitly means the sample is missing
   * or invalid, never a zero-load reading. Absent on older test hosts. No process identities or paths.
   */
  pressure?(): MachinePressure | undefined;
  /**
   * Kernel's single pressure decision: Warden sheds optional investigations, Ferrets/Conversation hold new starts
   * and low-priority turns. Consumers defer or refuse retryably, never kill or discard work. No write/restart authority. Absent only
   * on a host without metrics (older test doubles). An unreadable real sample answers reason `unknown`,
   * shedOptional true; holdStarts is false unless the independent disk snapshot is nearly full (reason disk and
   * pressureMissing true). Warden names the missing CPU/memory reading once as a machine notice.
   */
  machineHold?(): MachineHold;
  /** What {@link machineHold} stands on, with how full each is ({@link MachineStrain}). Read-only; absent where `machineHold` is. */
  machineStrain?(): MachineStrain;
  /**
   * How the loop and the state disk are doing right now ({@link MachineHealth}), for a page that says what slows the
   * daemon down. Read-only, synchronous and awaiting no disk (the meter's own window and the last disk reading the kernel took); absent on a host without metrics. It
   * does not check who asks: the route that hands it out decides that.
   */
  machineHealth?(): MachineHealth;
  /**
   * The total milliseconds the loop has been unable to run anything since this daemon started, through NOW (a late tick
   * that has not fired yet is counted). Never decreasing, so the blocked time over a window is the difference of two
   * readings. `0` on a host whose composition root does not run the tick (a suite).
   */
  blockedMs(): number;
  /**
   * Hears every tick (a quarter second apart) with how late it fired in ms, the epoch ms it fired at, and a function that
   * names the work in flight (the boot step, or the jobs still running) when the late tick finally ran. Hearing a tick
   * costs no allocation: the observer is called with shared values, and `during` builds its labels only when called. Read
   * only, like `blockedMs`. The function it returns stops the hearing. Nothing is heard on a host whose composition root
   * does not run the tick (a suite), and it is called with no argument that could name a path, a value or a secret.
   */
  observe(observer: (lagMs: number, atMs: number, during: () => readonly string[]) => void): () => void;
}

/**
 * What the kernel tells a work observer: names, counts and durations, never an argument, a path, a body or a value.
 * A route is named by its declared method and template (`GET /v1/ferrets/:ferretId`) or `unrouted`, never by the caller's
 * method or path; a child by the name of a program Ferretry launches, or `other`; a file operation by the host filesystem method that ran.
 */
export interface WorkObserver {
  route(route: string, wallMs: number, status: number, bytes: number): void;
  childStarted(program: string): void;
  /** Only for a child the daemon waits on; a detached one is never waited on, so it has no exit. */
  childExited(program: string, wallMs: number): void;
  file(operation: string, wallMs: number): void;
}

/** Whether anyone is listening, then who: the kernel measures only while an observer is attached. */
export interface WorkPort {
  /**
   * Hears every route the dispatcher served, every child the host's spawn adapter ran and every call on the host
   * filesystem seam (`node:fs` is used nowhere else), each with its wall time. Read only, open to every plugin like
   * {@link LoopPort.observe}; nothing is measured while no observer is attached. Calls made through a held directory
   * descriptor are not counted. The function it returns stops the hearing.
   */
  observeWork(observer: WorkObserver): () => void;
}
