import type { LosingFerret } from '@ferretry/std';
import type { DaemonManagerKind } from './layout.ts';
/** What `GET /healthz` says about the serving daemon. `protocol` is any integer: process control never judges it. */
export interface LocalUpdateHealth {
  readonly protocol: number;
  readonly version: string;
  readonly pid: number;
}
/** The result of one external command. */
export interface CommandOutcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** How the daemon is launched when no service manager owns it. */
export interface DetachedLaunch {
  readonly argv: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  /** Both streams are appended here, so a crash before the daemon opens its own log is still visible. */
  readonly logFile: string;
}

/** What a direct start adds to the daemon's environment and command line (the port and host a restart keeps). */
export interface DaemonLaunchChoice {
  readonly environment?: Readonly<Record<string, string>>;
  readonly argv?: readonly string[];
}

/** A process this CLI started, so a readiness wait can watch that exact child rather than a pid file. */
export interface DaemonStartHandle {
  readonly pid?: number | undefined;
  /** The start identity (`identify`) the process had when this handle was made; a pid now answering with another one is not it. */
  readonly identity?: string | undefined;
}

/** Every process touch the daemon-control commands make, behind one interface. */
export interface IDaemonProcessPort {
  /** Run a service-manager command and capture it. */
  run(argv: readonly string[]): Promise<CommandOutcome>;
  /** Start the daemon detached from this CLI, surviving our exit. */
  spawnDetached(launch: DetachedLaunch): Promise<DaemonStartHandle>;
  /** Send a signal; `false` when the process was already gone. */
  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): boolean;
  /** Does this pid still name a process that can do anything? An exited, unreaped one (a zombie) does not. */
  alive(pid: number): boolean;
  /**
   * Which process `pid` is right now: a token that changes when the number is reused (Linux `/proc/<pid>/stat` start
   * time, macOS `ps -o lstart=`). `undefined` when no such process is running (a zombie is not running) or this host cannot
   * say. Every signal is tied to the identity seen BEFORE the stop began, so a reused pid is never signalled.
   */
  identify(pid: number): Promise<string | undefined>;
  /**
   * Does process `pid` hold `path` open right now?
   *
   * `undefined` when this host offers no way to ask — never a guess in either direction, because the
   * one caller uses a `true` to decide that a pid is safe to signal.
   */
  holdsOpen(pid: number, path: string): Promise<boolean | undefined>;
}

/**
 * Claiming the state home before this CLI creates anything inside it.
 *
 * The supervisor holds one because `<state home>/logs` is state INSIDE the daemon's home, and
 * creating state there without claiming the layout is what made a fresh install refuse to boot. The
 * port is the narrowest possible statement of that: "make this home ours, or refuse".
 */
export interface IStateHomeClaimPort {
  claim(home: string): Promise<unknown>;
  /**
   * Whether the home exists and carries the Ferretry marker; reads only, never claims. `empty` is a directory with
   * nothing in it, or only what a killed first boot left (the kernel's `decideHome` says which), which the daemon's
   * first start makes into a home.
   */
  inspect(home: string): Promise<'absent' | 'empty' | 'claimed' | 'unclaimed'>;
}

/**
 * Filesystem access, restricted to the artifacts this CLI itself creates: the service definition and
 * the log directory it points the service manager at. It never reads anything the daemon owns.
 */
export interface IServiceFilePort {
  exists(path: string): Promise<boolean>;
  /** Create the parent directory and write the file readable only by its owner. */
  writePrivate(path: string, contents: string): Promise<void>;
  /** Remove the file; absent is success. */
  remove(path: string): Promise<void>;
  ensureDirectory(path: string): Promise<void>;
  /** The file's text, or `undefined` when there is none — only ever a definition this CLI wrote. */
  read(path: string): Promise<string | undefined>;
}

/**
 * Serializing this daemon's mutating lifecycle commands across separate invocations.
 *
 * Two `fy daemon` invocations are unrelated to each other, so an in-object queue orders nothing: one
 * could write the service definition between another's garbage-collection root update and its own
 * definition write, leaving a unit that names one executable while the root holds a different one's
 * closure. The daemon they contend for is identified by a path, so the claim lives at a path too.
 *
 * `acquire` throws when the claim cannot be taken; refusing a lifecycle command is safe, whereas
 * proceeding without exclusion is what produces the mismatch above.
 */
export interface IDaemonLifecycleLockPort {
  acquire(request: DaemonLifecycleClaimRequest): Promise<IDaemonLifecycleClaim>;
}

/** The mutating daemon-lifecycle commands, named in a claim so a refusal can say what is running. */
export type DaemonLifecycleVerb = 'install' | 'uninstall' | 'start' | 'stop' | 'restart' | 'reset';

/** What a lifecycle claim is asked for, so the wait bound stays the caller's policy rather than the adapter's. */
export interface DaemonLifecycleClaimRequest {
  readonly lockPath: string;
  readonly verb: DaemonLifecycleVerb;
  /** How long this caller is willing to wait for this individual claim; the adapter owns no budget policy. */
  readonly waitMs: number;
  /** Called once when a peer holds the claim, so a wait of that length is visible rather than a hang. */
  readonly waiting: (holder: string) => void;
  /**
   * Called when the claim on the name was left by a holder that has PROVABLY exited — killed, crashed
   * or out of memory — and was removed so this command could run. Said out loud because a claim that
   * vanished silently would read, to the next person debugging a lifecycle, as one that never existed.
   */
  readonly reclaimed: (holder: string) => void;
}

/** A held lifecycle claim. Released exactly once, by the holder that took it. */
export interface IDaemonLifecycleClaim {
  /**
   * Give the claim up.
   *
   * Never throws — it runs after the work it protected, and a tidy-up failure must not replace that
   * work's own outcome. Anything left behind travels back as the path a person has to look at.
   */
  release(): Promise<string | undefined>;
}

/** What the service manager believes about the daemon right now. */
export interface DaemonSupervisorReport {
  readonly manager: DaemonManagerKind;
  /** `absent`: no service definition. `stopped`: defined, not running. `failed`: it exited badly. */
  readonly state: 'absent' | 'stopped' | 'running' | 'failed';
  readonly pid?: number | undefined;
  /** Whatever the manager said, for a human reading a surprising verdict. */
  readonly detail?: string | undefined;
  /**
   * launchd only, and only when the plist is on disk: the `ProcessType` it declares, `null` when it
   * declares none. `null` is the throttled default — see `LAUNCHD_PROCESS_TYPE`.
   */
  readonly processType?: string | null | undefined;
  /** launchd only: is the job loaded into the user domain (`launchctl print` found it)? */
  readonly loaded?: boolean | undefined;
  /** launchd only: the job's last exit status, when launchd names one. */
  readonly lastExit?: number | undefined;
  /** launchd only: the signal that last killed the job (`SIGABRT`), when launchd names one. */
  readonly lastSignal?: string | undefined;
  /** launchd only: the plist path, when the file is on disk. */
  readonly definition?: string | undefined;
  /** launchd only: why launchd could not be read (launchctl missing, refused, or unintelligible); the verdict above is then a guess. */
  readonly unreadable?: string | undefined;
}

/** How a stop is pressed: politely first, then harder. */
export interface StopRequest {
  /** The pid the daemon reported for itself, when it was still answering. */
  readonly pidHint?: number | undefined;
  /** What `identify` said of `pidHint` before this stop began. Present: signal only a process that still has it; gone or changed means the daemon is gone. */
  readonly identity?: string | undefined;
  /** Escalate to an unconditional kill — only after a polite stop was given time to work. */
  readonly escalate: boolean;
}

/** One way of owning the daemon process: a service manager, or a plain detached child. */
export interface IDaemonSupervisor {
  readonly manager: DaemonManagerKind;
  /** Is a service definition installed for this host? */
  installed(): Promise<boolean>;
  /** Install supervision and launch this exact absolute executable. */
  install(executable: string): Promise<void>;
  uninstall(): Promise<void>;
  /**
   * Bring this exact absolute executable up; the controller guards healthy incumbents. `launch` is what a daemon this
   * CLI starts itself is handed beyond its usual environment and arguments; a service manager's definition decides
   * for its daemon, so it ignores it.
   */
  start(executable: string, launch?: DaemonLaunchChoice): Promise<DaemonStartHandle>;
  stop(request: StopRequest): Promise<void>;
  /** `handle` lets the direct supervisor watch the child it just started. */
  inspect(handle?: DaemonStartHandle): Promise<DaemonSupervisorReport>;
  /** The start identity of the process `pid` names now (`IDaemonProcessPort.identify`), taken before a stop begins. */
  identify(pid: number): Promise<string | undefined>;
  /**
   * Throw unless what this supervisor would act on belongs to THIS layout's state home.
   *
   * `pidHint` is the pid an answering daemon reported for itself. The answer arrives over HTTP, so it
   * can be any process's number — a forwarded port, a container, a second installation — and a verb
   * that stops, restarts or resets must not act on a daemon it cannot tie to the state home it was
   * asked about.
   */
  assertServes(pidHint: number | undefined): Promise<void>;
}

/**
 * A supervisor backed by an on-disk service definition.
 *
 * Separating this from `IDaemonSupervisor` is what lets `install` name the file it wrote without a
 * `?? somewhere-else` fallback that no reachable input could ever take.
 */
export interface IServiceDefinitionSupervisor extends IDaemonSupervisor {
  readonly definitionPath: string;
  /**
   * Rewrite the definition for this exact executable and have the manager restart it in ONE command.
   *
   * Present only where the manager has such a command that also picks up a rewritten definition:
   * systemd's `restart` after a `daemon-reload` does, and stops, escalates and starts under its own
   * timeouts. launchd caches `ProgramArguments` at bootstrap, so it has no equivalent and leaves this
   * out; its restart stays stop, wait until down, reload.
   */
  readonly restartInPlace?: (executable: string) => Promise<void>;
  /**
   * Why the manager cannot be driven right now (it does not answer, e.g. no session bus), or `undefined` when it can.
   * Asked BEFORE an install stops or rewrites anything: a daemon stopped to hand it to a manager that then cannot take
   * it is left down. Absent where the manager has no such failure to see.
   */
  readonly unreachableBecause?: () => Promise<string | undefined>;
}
export interface INixGcRootPort {
  /** Resolve symbolic links, so a profile or shim path is classified by what it actually points at. */
  realPath(path: string): Promise<string>;
  /**
   * Register an indirect GC root at `rootPath` for `storePath`.
   *
   * `undefined` on success; otherwise the reason it could not, for the caller to warn with.
   */
  pin(storePath: string, rootPath: string): Promise<string | undefined>;
  /** Drop a root. An absent root is success — releasing must retire the store path, not fail. */
  release(rootPath: string): Promise<void>;
}

export type { IClockPort } from '../update/machine.ts';

/**
 * Whether the daemon of this state home is answering, and which process it is.
 *
 * The pid is the daemon's own account of itself (`GET /healthz`) at the address its run record names. It is never
 * trusted alone: every signal sent to it first passes `assertServes`, which proves the pid holds this state home's
 * lifetime lock. `undefined` is "did not answer", a fact to report and not an error to raise.
 */
export interface IDaemonHealthPort {
  probe(): Promise<LocalUpdateHealth | undefined>;
}

/** Showing the daemon log: the one-shot read, or following it as it grows. */
export interface IDaemonLogPort {
  exists(logFile: string): Promise<boolean>;
  /** Where the log ends now, so a later read can be of only what a start wrote. */
  mark?(logFile: string): Promise<number>;
  /** What was appended since `mark`, or `undefined` when it cannot be read. */
  since?(logFile: string, mark: number): Promise<string | undefined>;
  /** Streams the log to this terminal; the exit code of the reader. */
  show(logFile: string, follow: boolean): Promise<number>;
}

/** What one tree holds, measured or removed. */
export type ResetTreeMeasure =
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'measured';
      readonly files: number;
      readonly bytes: number;
      /** `<path relative to the tree> -> <target>` for every link that points out of the tree. */
      readonly escapingLinks: readonly string[];
    };

/** The trees a reset destroys, measured and then removed. Every failure throws. */
export interface IResetTreePort {
  measure(root: string): Promise<ResetTreeMeasure>;
  remove(root: string): Promise<ResetTreeMeasure>;
}

/** What a reset destroys that nothing brings back, counted from the daemon that still holds it. */
export interface ResetCounts {
  readonly secrets: number;
  readonly devices: number;
  readonly ferrets: number;
}

export interface IResetInventoryPort {
  /** `undefined` when the daemon cannot be asked: a reset must never depend on the thing it recovers from. */
  count(): Promise<ResetCounts | undefined>;
}

export type SessionTerminalEnding =
  | { readonly kind: 'ended' }
  | { readonly kind: 'none' }
  | { readonly kind: 'failed'; readonly reason: string };

/** The private terminal server every ferret's agent runs under; it outlives a daemon stop. */
export interface ISessionTerminalServerPort {
  end(socket: string): Promise<SessionTerminalEnding>;
}

/** How many ferrets are mid-turn, for the line a restart says and for `--when-idle`: 0 while the daemon is down, and `MidTurnUnreadableError` while it answers but the count cannot be read. */
export interface IDaemonTurnsPort {
  midTurn(): Promise<number>;
  /** The running ferrets a restart would cut in their answer; `undefined` when the daemon does not say (an older build). */
  losing?(): Promise<readonly LosingFerret[] | undefined>;
}
