import { existsSync } from 'node:fs';
import { chmod, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, createConnection } from 'node:net';
import { hostname as osHostname, userInfo } from 'node:os';
import { join } from 'node:path';
import type { Clock, SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { BROWSER_MAX_HEIGHT, BROWSER_MAX_WIDTH, type BrowserViewport } from '../../../../contract/wire/browser.ts';
import { DEFAULT_BROWSER_IDENTITY } from '../../../../contract/wire.ts';
import { type ResolvedBrowserPorts } from '../../../proxy/wire/ports.ts';
import {
  BrowserControlError,
  generateXCookie,
  listenerHeldRefusal,
  selectChromeExecutable,
  xauthorityEntry,
  xvfbLaunchArguments,
} from '../index.ts';
import type { ListenerProverPort, ProcessTreePort } from './listener-prover.ts';
import type { BrowserLoginChild, BrowserLoginRuntime } from './login-window.ts';
import { processIsAlive, readSingletonLock } from './profile-store.ts';

// Permanent per-file exemption (DECISIONS-2 #20): the display cookie and the one-shot VNC password are private files
// (0600 in a 0700 folder, written by rename) that Xvfb and x11vnc read by path, which no kernel port writes; spawns and time already go through
// `kernel.spawn` and the clock (`LoginProcesses`).

/**
 * The host effects `BrowserLoginWindowService` was written against, and the X display it renders on.
 *
 * WHY THIS FILE IS THE WHOLE BLOCKER. `BrowserLoginWindowService` has been built, tested and
 * unreachable since PR #15, and the reachability allowlist recorded the reason precisely: the service
 * is a pure coordinator over `BrowserLoginRuntime`, and nothing in this repository implemented that
 * port. Every effect the window needs is named by the interface — a display, three executables, a
 * spawn, a free port, a 0600 secret file, two readiness waits and two terminations — so this is a
 * PORT of the one missing adapter rather than a design.
 *
 * TWO CLASSES, ONE FILE, because the display is not a collaborator the runtime merely calls: the
 * `BrowserLoginRuntime` contract has a `display()` and NO release, so whoever answers it owns that X
 * server's whole lifetime. Splitting them would hide that ownership behind an import.
 *
 * THE DISPLAY IS OWNED, NEVER INHERITED, and that is the security decision in this file. `$DISPLAY`
 * on the host is the operator's own desktop, and this window's entire purpose is to serve a display
 * over VNC to whoever holds the password. Attaching x11vnc to an ambient display would publish the
 * operator's real session; attaching it to an Xvfb this daemon started publishes a virtual screen
 * with nothing on it but the Chrome the window launched.
 *
 * NO TIMERS. Every wait here is `sleep` + `now` against a deadline rather than a `setTimeout` race,
 * so a test drives readiness, expiry and termination by advancing an injected clock instead of
 * waiting for wall-clock milliseconds — and a resolved wait leaves no armed timer behind to keep a
 * shutting-down daemon's event loop alive.
 */

/**
 * How the window reaches the host's processes and time: `kernel.spawn` (Xvfb, x11vnc, `timeout` and the window's
 * Chrome, each a name `permissions.spawn` declares) and the kernel clock, bound by the daemon half; a test hands in
 * real ones over the host's adapters. The platform and environment are host facts of the operating system itself
 * (`../../../adapters/host.ts`, a permanent per-file exemption, DECISIONS-2 #20).
 */
export interface LoginProcesses {
  readonly spawn: Pick<SpawnPort, 'start' | 'run'>;
  readonly clock: Pick<Clock, 'nowMs' | 'sleep'>;
  readonly platform: NodeJS.Platform;
  readonly environment: Readonly<Record<string, string | undefined>>;
}

/** Drains a stream for the child's whole life: the kernel pipes stdout and stderr, and a full pipe blocks a child. */
async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
  try {
    for await (const _chunk of stream) {
      // discarded
    }
  } catch {
    // The pipe closing with the child is the normal end of this drain.
  }
}

/** A child's exit as the window reads it: a signal (no code) is -1, never a clean 0. */
const exitCode = (exited: Promise<number | null>): Promise<number> => exited.then(code => code ?? -1);

/** A spawned program the runtime only starts, watches and signals. */
export type BrowserLoginSpawner = (
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
) => BrowserLoginChild;

/** A spawned program the runtime runs to completion for its output — `chrome --version`, and nothing
 *  else. Separate from the spawner because the two differ in what they do with stdio, and a window
 *  that captured its Chrome's output would hold a pipe nobody drains for the life of the window. */
export type BrowserLoginProgramReader = (argv: readonly string[]) => Promise<{
  readonly code: number;
  readonly stdout: string;
}>;

/** An Xvfb child, which unlike every other child is read from: `-displayfd` is how it reports both
 *  the display it took and the fact that it is ready to serve it. */
export interface XvfbChild extends BrowserLoginChild {
  readonly stdout: ReadableStream<Uint8Array>;
}

/** The X display the login window renders on, and the release the runtime performs at shutdown. */
export interface BrowserDisplayPort {
  /** The `:N` an X client connects to. Idempotent: the same display for every caller. */
  display(): Promise<string>;
  /**
   * The Xauthority file every client of that display must name in `XAUTHORITY`, or `undefined` for a
   * display that demands no cookie. Meaningful once `display()` has resolved; a client that does not
   * carry it is refused by the server.
   */
  authority(): string | undefined;
  /** Releases the display. Safe to call when none was ever taken. */
  close(): Promise<void>;
}

/** How long a readiness wait may take, and how often it looks. Both are injected so a test can drive
 *  the deadline with a fake clock rather than sleeping through it. */
interface BrowserLoginTiming {
  readonly readinessTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  /** How long a terminated child is given to exit on SIGTERM before it is killed. */
  readonly terminateGraceMs?: number;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

const DEFAULT_TIMING = {
  readinessTimeoutMs: 20_000,
  pollIntervalMs: 100,
  terminateGraceMs: 3_000,
} as const;

/** The file x11vnc reads its password out of and then deletes (`-passwdfile rm:`). */
const vncPasswordName = 'vnc-password';

/**
 * A wait that is resolved by a predicate, cancelled by the child dying, and bounded by a deadline.
 *
 * Shared by both classes below because all four waits in this file are the same shape, and the child
 * check is the part that must not be forgotten: without it, a Chrome that failed to start is
 * indistinguishable from a Chrome that is merely slow, and the window reports a timeout twenty
 * seconds later instead of the launch failure it already had.
 */
async function awaitReady(options: {
  readonly what: string;
  readonly child: BrowserLoginChild;
  readonly ready: () => boolean | Promise<boolean>;
  readonly timing: Required<Pick<BrowserLoginTiming, 'readinessTimeoutMs' | 'pollIntervalMs' | 'now' | 'sleep'>>;
  /** A better sentence than "not ready in time", when the caller learned WHY while waiting. A child
   *  that answered unusably is still alive, so the deadline is the only thing that ends its wait — and
   *  reporting the elapsed milliseconds would hide the answer that was already in hand. */
  readonly stalled?: () => string | undefined;
}): Promise<void> {
  const { what, child, ready, timing } = options;
  let exitCode: number | undefined;
  // Observed rather than awaited: the loop must be able to see a dead child without blocking on one
  // that is alive. The rejection handler is deliberately present — a child whose `exited` rejects is
  // still a child that is not running, and an unhandled rejection would take the daemon down.
  void child.exited.then(
    code => {
      exitCode = code;
    },
    () => {
      exitCode = -1;
    },
  );
  const deadline = timing.now() + timing.readinessTimeoutMs;
  for (;;) {
    if (await ready()) return;
    if (exitCode !== undefined) {
      throw new BrowserControlError('launch_failed', `${what} exited with status ${exitCode} before it was ready`);
    }
    if (timing.now() >= deadline) {
      throw new BrowserControlError(
        'launch_failed',
        options.stalled?.() ?? `${what} was not ready within ${timing.readinessTimeoutMs}ms`,
      );
    }
    await timing.sleep(timing.pollIntervalMs);
  }
}

/** Drops the keys Bun refuses so an absent optional variable is absent rather than the string
 *  `"undefined"` — `browserEnvironment` deliberately produces a sparse record. */
function definedEnvironment(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) if (value !== undefined) result[key] = value;
  return result;
}

/** The timing block with every field resolved, so no wait has to defend against a missing default. */
function resolveTiming(
  timing: BrowserLoginTiming,
  clock: LoginProcesses['clock'],
): Required<Pick<BrowserLoginTiming, 'readinessTimeoutMs' | 'pollIntervalMs' | 'now' | 'sleep'>> {
  return {
    readinessTimeoutMs: timing.readinessTimeoutMs ?? DEFAULT_TIMING.readinessTimeoutMs,
    pollIntervalMs: timing.pollIntervalMs ?? DEFAULT_TIMING.pollIntervalMs,
    now: timing.now ?? (() => clock.nowMs()),
    sleep: timing.sleep ?? (async ms => await clock.sleep(milliseconds(ms))),
  };
}

export interface XvfbDisplayOptions extends BrowserLoginTiming {
  /**
   * Absolute path to Xvfb, or `undefined` on a host without one — in which case the first `start`
   * refuses with a sentence naming what to install.
   *
   * A LOOKUP rather than a value, resolved at the moment the display is taken. `PATH` is read at the
   * point of use everywhere else in this composition root for the same reason: a daemon whose
   * environment gains a package directory after it booted must find what the operator installed, not
   * what its startup environment happened to hold.
   */
  readonly executable: () => string | undefined;
  readonly screen?: BrowserViewport;
  /** `kernel.spawn` and the clock (the platform and environment are not read here). */
  readonly processes: Pick<LoginProcesses, 'spawn' | 'clock'>;
  readonly spawn?: (argv: readonly string[]) => XvfbChild;
  /**
   * A directory this process owns where the display's cookie file lives — the daemon's own state
   * home, never a shared temp path. It is created `0700` if absent and forced to `0700` if not.
   */
  readonly authorityDirectory: string;
  /** The refusal on a host with no Xvfb, when this display serves something other than the login window. */
  readonly missing?: () => string;
}

/**
 * A private X display, from an Xvfb this daemon started and closes.
 *
 * `-displayfd` rather than a display number this adapter picks. Xvfb takes a free display itself and
 * writes the number it took to that descriptor once it is ACCEPTING CONNECTIONS, so one mechanism
 * answers both questions the caller has — which display, and is it up — and there is no window in
 * which two daemons on one host can choose the same number.
 *
 * `-nolisten tcp` because nothing off this machine may reach the screen. The VNC server is the only
 * published door, and it binds loopback under a one-shot password.
 *
 * `-auth` because the unix socket `/tmp/.X11-unix/X<n>` is reachable by EVERY local user, and an X
 * server with no authorization admits all of them: they could screenshot the login window, where the
 * owner types passwords, or inject keystrokes into the window-mode agent browser. So the daemon mints
 * a random 16-byte MIT-MAGIC-COOKIE-1 into an Xauthority file (`0600`, created exclusively, in a
 * `0700` directory) and the server admits only a client that presents it. Every X client the daemon
 * starts on this display — Chrome, x11vnc — is handed that file through `XAUTHORITY` (`authority()`).
 * The server reads the cookie at start and ignores the address and display number beside it, but its
 * CLIENTS match on them, so once `-displayfd` reports the number the file is rewritten for that number
 * (atomically, so a server that re-reads it on reset never sees a half-written file). The file is
 * removed on `close()`.
 *
 * The machine's own display (the built-in `agent` identity's window) is created ONCE and lives until the
 * daemon stops, not until the window closes: it has no per-window release, so one torn down per window
 * would either leak on every failed open — `display()` succeeds before the spawns that can throw — or
 * need a refcount nothing can express. One long-lived virtual screen with nothing on it is the cheaper
 * and more honest of the two, and the composition root registers `close` beside every other acquisition.
 * Any other identity's window takes a private display of its own, and the runtime's `releaseDisplay` hook
 * gives it back when that window closes (see `releaseDisplay` below).
 */
export class XvfbDisplay implements BrowserDisplayPort {
  private readonly timing: ReturnType<typeof resolveTiming>;
  private readonly terminateGraceMs: number;
  private readonly spawn: (argv: readonly string[]) => XvfbChild;
  private taken: Promise<string> | undefined;
  private child: XvfbChild | undefined;
  private authorityFile: string | undefined;

  constructor(private readonly options: XvfbDisplayOptions) {
    this.timing = resolveTiming(options, options.processes.clock);
    this.terminateGraceMs = options.terminateGraceMs ?? DEFAULT_TIMING.terminateGraceMs;
    this.spawn =
      options.spawn ??
      (([program, ...args]) => {
        if (program === undefined) throw new BrowserControlError('launch_failed', 'no Xvfb command to run');
        const child = options.processes.spawn.start(program, args);
        // Stdout is read (`-displayfd`); stderr was ignored today, and is drained here.
        void drain(child.stderr);
        return {
          pid: child.pid,
          exited: exitCode(child.exited),
          stdout: child.stdout,
          kill: signal => child.kill(signal),
        };
      });
  }

  async display(): Promise<string> {
    // Memoized on the PROMISE, so two concurrent opens share one X server rather than racing two.
    // A failure clears the memo: the next `start` should try again, not replay the old error.
    this.taken ??= this.take();
    try {
      return await this.taken;
    } catch (error) {
      this.taken = undefined;
      throw error;
    }
  }

  authority(): string | undefined {
    return this.authorityFile;
  }

  async close(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    this.taken = undefined;
    await this.discardAuthority();
    if (child === undefined) return;
    // Resolved only once the server has really exited, so a caller that waits for `close()` — an identity's
    // slot, a daemon shutdown — is never left with an X server still running behind it. SIGTERM, a grace,
    // then SIGKILL and one more bounded wait: an unreapable process must not hang the caller forever.
    const watch = watchExit(child);
    child.kill('SIGTERM');
    if (await awaitExit(watch, this.timing, this.terminateGraceMs)) return;
    child.kill('SIGKILL');
    await awaitExit(watch, this.timing, this.terminateGraceMs);
  }

  private async take(): Promise<string> {
    const executable = this.options.executable();
    if (executable === undefined) {
      throw new BrowserControlError(
        'launch_failed',
        this.options.missing?.() ??
          'Xvfb was not found on this host; the login window renders on a private X display rather than the operator’s own',
      );
    }
    const screen = this.options.screen ?? { width: BROWSER_MAX_WIDTH, height: BROWSER_MAX_HEIGHT };
    const cookie = generateXCookie(buffer => crypto.getRandomValues(buffer));
    // Display 0 is a placeholder the server never reads (see the class comment); the real number
    // is written below, once it has been reported.
    const authorityFile = await this.createAuthority(cookie);
    const child = this.spawn(xvfbLaunchArguments(executable, screen, authorityFile));
    this.child = child;
    let announced: string | undefined;
    // Read in the background so the wait below stays one uniform deadline-bounded poll: a stream read
    // cannot be raced against a fake clock, but a variable it fills can be polled by one. A rejection
    // is recorded as an ANSWER rather than swallowed — a broken pipe is Xvfb failing to report, not a
    // reason to keep waiting for a report that can no longer arrive.
    const reading = this.firstLine(child).then(
      line => {
        announced = line.trim();
      },
      () => {
        announced = '';
      },
    );
    try {
      // Readiness is a USABLE number, not merely an answer: an Xvfb that closed its report without one
      // has almost always just died, and the exit status below is the diagnostic worth reporting.
      await awaitReady({
        what: 'Xvfb',
        child,
        ready: () => announced !== undefined && /^\d+$/.test(announced),
        timing: this.timing,
        stalled: () => (announced === undefined ? undefined : 'Xvfb did not report the display number it took'),
      });
      await reading;
      // Only now is the number known, and it is what the clients match the cookie on.
      await this.replaceAuthority(authorityFile, xauthorityEntry(announced ?? '', cookie));
    } catch (error) {
      this.child = undefined;
      child.kill('SIGKILL');
      await this.discardAuthority();
      throw error;
    }
    return `:${announced ?? ''}`;
  }

  /**
   * Creates the cookie file: `0700` directory, then `0600` file opened EXCLUSIVELY under an
   * unguessable name, so it can neither be pre-planted by another user nor be a symlink followed to
   * somewhere else, and is never readable by anyone but this daemon's user at any instant.
   */
  private async createAuthority(cookie: Uint8Array): Promise<string> {
    const directory = this.options.authorityDirectory;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const file = join(directory, `xauthority-${crypto.randomUUID()}`);
    const handle = await open(file, 'wx', 0o600);
    try {
      await handle.writeFile(xauthorityEntry('0', cookie));
    } finally {
      await handle.close();
    }
    this.authorityFile = file;
    return file;
  }

  /** Swaps the file's content for `entry` without ever exposing a partial or looser-mode file. */
  private async replaceAuthority(file: string, entry: Uint8Array): Promise<void> {
    const replacement = `${file}.next`;
    const handle = await open(replacement, 'wx', 0o600);
    try {
      await handle.writeFile(entry);
    } finally {
      await handle.close();
    }
    await rename(replacement, file);
  }

  private async discardAuthority(): Promise<void> {
    const file = this.authorityFile;
    this.authorityFile = undefined;
    if (file === undefined) return;
    await rm(file, { force: true });
    await rm(`${file}.next`, { force: true });
  }

  /** The first newline-terminated line Xvfb writes, or `''` if it closed the stream without one. */
  private async firstLine(child: XvfbChild): Promise<string> {
    const decoder = new TextDecoder();
    const reader = child.stdout.getReader();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (value !== undefined) buffer += decoder.decode(value, { stream: true });
        const newline = buffer.indexOf('\n');
        if (newline >= 0) return buffer.slice(0, newline);
        if (done) return '';
      }
    } finally {
      reader.releaseLock();
    }
  }
}

export interface BrowserLoginRuntimeOptions extends BrowserLoginTiming {
  readonly display: BrowserDisplayPort;
  /** The screen of any OTHER identity's window: its own X server, taken when the window opens and closed with it. Absent, every identity shares `display`. */
  readonly identityDisplay?: (identity: string) => BrowserDisplayPort;
  /** Where the one-shot VNC password file is written. The daemon's own browser directory, so the
   *  secret never lands in a world-readable temp path. */
  readonly secretsDirectory: string;
  /** `kernel.spawn`, the clock, and this host's platform and environment. */
  readonly processes: LoginProcesses;
  readonly platform?: NodeJS.Platform;
  readonly environmentSource?: Readonly<Record<string, string | undefined>>;
  readonly hostname?: string;
  readonly sshUser?: string;
  /** An operator's explicit Chrome, ahead of this platform's candidate list. */
  readonly chromeOverride?: () => string | undefined;
  /** Looked up on this host's PATH at the moment of use, for the reason `XvfbDisplayOptions`
   *  states: `undefined` is a host that has not installed it, and refuses saying so. */
  readonly x11vncExecutable?: () => string | undefined;
  readonly timeoutExecutable?: () => string | undefined;
  readonly spawn?: BrowserLoginSpawner;
  readonly run?: BrowserLoginProgramReader;
  readonly exists?: (candidate: string) => boolean;
  /** Whether a process of this computer is alive; the real signal-0 check by default. */
  readonly isProcessAlive?: (pid: number) => boolean;
  /** Whether anything is accepting TCP on loopback at this port — asked only where the listener cannot be proven. */
  readonly probePort?: (port: number) => Promise<boolean>;
  readonly freePort?: () => Promise<number>;
  /** Proves the VNC port is held by the x11vnc this window started. Required. */
  readonly listenerProver: ListenerProverPort & ProcessTreePort;
  /** Which loopback ports `browserPorts` asks for, read at every window start; absent means random. */
  readonly ports?: () => Promise<ResolvedBrowserPorts>;
}

/**
 * Every host effect the human login window performs, over Node, Bun and this daemon's own state
 * home.
 *
 * The EXECUTABLES ARE INJECTED, absolute, and resolved once by the composition root — the same rule
 * `BunTmuxProcess` follows, and for the same two reasons. A `PATH` lookup inside the adapter cannot
 * be pointed at a fake by a test without putting a directory on the process's own `PATH`, and a
 * relative program name is resolved against whatever `PATH` the spawn inherits, which is not
 * necessarily the one the operator installed x11vnc onto. A host missing one refuses with a sentence
 * naming what to install rather than spawning something else that happens to answer to the name.
 */
export class NodeBrowserLoginRuntime implements BrowserLoginRuntime {
  readonly platform: NodeJS.Platform;
  readonly environmentSource: Readonly<Record<string, string | undefined>>;
  readonly hostname: string;
  readonly sshUser: string;
  private readonly timing: ReturnType<typeof resolveTiming>;
  private readonly terminateGraceMs: number;
  private readonly spawner: BrowserLoginSpawner;
  private readonly reader: BrowserLoginProgramReader;
  private readonly exists: (candidate: string) => boolean;
  private readonly isProcessAlive: (pid: number) => boolean;
  private readonly probePort: (port: number) => Promise<boolean>;
  private readonly freePortOf: () => Promise<number>;
  private readonly prover: ListenerProverPort & ProcessTreePort;
  /** The private screens other identities' windows hold right now. */
  private readonly identityDisplays = new Map<string, BrowserDisplayPort>();

  constructor(private readonly options: BrowserLoginRuntimeOptions) {
    this.platform = options.platform ?? options.processes.platform;
    this.environmentSource = options.environmentSource ?? options.processes.environment;
    this.hostname = options.hostname ?? osHostname();
    this.sshUser = options.sshUser ?? userInfo().username;
    this.timing = resolveTiming(options, options.processes.clock);
    this.terminateGraceMs = options.terminateGraceMs ?? DEFAULT_TIMING.terminateGraceMs;
    this.exists = options.exists ?? (candidate => existsSync(candidate));
    this.isProcessAlive = options.isProcessAlive ?? processIsAlive;
    this.spawner =
      options.spawn ??
      (([program, ...args], environment) => {
        if (program === undefined) throw new BrowserControlError('launch_failed', 'no command to run');
        // stdio is DISCARDED, never inherited: Chrome and x11vnc are chatty, and a pipe nobody
        // drains fills and blocks the child mid-window (the kernel pipes both; both are drained).
        const child = options.processes.spawn.start(program, args, { env: definedEnvironment(environment) });
        void drain(child.stdout);
        void drain(child.stderr);
        return { pid: child.pid, exited: exitCode(child.exited), kill: signal => child.kill(signal) };
      });
    this.reader =
      options.run ??
      (async ([program, ...args]) => {
        if (program === undefined) throw new BrowserControlError('launch_failed', 'no command to run');
        const ran = await options.processes.spawn.run(program, args);
        return { code: ran.exitCode ?? -1, stdout: ran.stdout };
      });
    this.probePort = options.probePort ?? (port => loopbackAccepts(port));
    this.freePortOf = options.freePort ?? (() => loopbackFreePort());
    this.prover = options.listenerProver;
  }

  async display(identity?: string): Promise<string> {
    return await this.screenOf(identity).display();
  }

  authority(identity?: string): string | undefined {
    return this.screenOf(identity).authority();
  }

  /** An identity's own screen goes with its window; the machine's own outlives any window (see `XvfbDisplay`). */
  async releaseDisplay(identity: string): Promise<void> {
    const own = this.identityDisplays.get(identity);
    this.identityDisplays.delete(identity);
    await own?.close();
  }

  /** Releases every display this runtime took. Registered by the composition root, not by a window. */
  async close(): Promise<void> {
    const own = [...this.identityDisplays.values()];
    this.identityDisplays.clear();
    await Promise.all(own.map(async display => await display.close().catch(() => undefined)));
    await this.options.display.close();
  }

  private screenOf(identity: string | undefined): BrowserDisplayPort {
    if (identity === undefined || identity === DEFAULT_BROWSER_IDENTITY || this.options.identityDisplay === undefined)
      return this.options.display;
    let own = this.identityDisplays.get(identity);
    if (own === undefined) {
      own = this.options.identityDisplay(identity);
      this.identityDisplays.set(identity, own);
    }
    return own;
  }

  chromeExecutable(): string {
    const environment = this.environmentSource;
    return selectChromeExecutable(this.platform, this.options.chromeOverride?.(), this.exists, {
      home: environment.HOME,
      path: environment.PATH,
      available: command => Bun.which(command, { PATH: environment.PATH ?? '' }) !== null,
    });
  }

  x11vncExecutable(): string {
    return this.required(
      this.options.x11vncExecutable?.(),
      'x11vnc was not found on this host; the login window serves its screen over a loopback VNC listener',
    );
  }

  timeoutExecutable(): string {
    return this.required(
      this.options.timeoutExecutable?.(),
      'timeout(1) was not found on this host; it is what closes the login window when its minutes run out',
    );
  }

  async chromeVersion(executable: string): Promise<string> {
    const { code, stdout } = await this.reader([executable, '--version']);
    const version = stdout.split('\n', 1)[0]?.trim() ?? '';
    // A version is not cosmetic: the profile store refuses a profile primed by a NEWER Chrome, so a
    // blank answer here would let a downgrade silently reuse a profile it can corrupt.
    if (code !== 0 || version === '') {
      throw new BrowserControlError('launch_failed', `${executable} did not report a version (status ${code})`);
    }
    return version;
  }

  spawn(argv: readonly string[], environment: Readonly<Record<string, string | undefined>>): BrowserLoginChild {
    return this.spawner(argv, environment);
  }

  async freePort(): Promise<number> {
    const ports = await this.options.ports?.();
    if (ports?.kind === 'refused') throw new BrowserControlError('launch_failed', ports.reason);
    if (ports?.kind === 'fixed') return ports.ports.vnc;
    return await this.freePortOf();
  }

  /**
   * Writes the VNC password where x11vnc will read it once and delete it.
   *
   * The directory is 0700 and the file 0600, set explicitly after the write as well as at creation:
   * the mode argument only applies when the file does not already exist, and a leftover file from a
   * crashed window must not keep whatever mode it had.
   */
  async writePassword(password: string): Promise<string> {
    await mkdir(this.options.secretsDirectory, { recursive: true, mode: 0o700 });
    const file = join(this.options.secretsDirectory, vncPasswordName);
    await writeFile(file, `${password}\n`, { mode: 0o600 });
    await chmod(file, 0o600);
    return file;
  }

  /**
   * Waits for Chrome to have started inside the profile it was pointed at.
   *
   * `SingletonLock` is the only signal Chrome gives when it is launched without a debugging port,
   * and the login window is deliberately launched without one. It is written early — before the
   * window is mapped — and that is sufficient here, because x11vnc attaches to the DISPLAY rather
   * than to a window: a viewer that connects a moment early sees the screen the window then appears
   * on, and a Chrome that failed to start is reported as the launch failure it is.
   *
   * The lock is a LINK to no file (`<computer>-<pid>`), so it is READ, never followed. It counts only when
   * it is another link than the one lying there before the start (`lockBefore`), names this computer and a
   * living pid, and that pid is the started program or one below it (a wrapper script starts the real Chrome).
   * Where the process tree cannot be read (no `/proc`), a living pid and a new link are enough.
   */
  // read-scoped: none — it waits for the sign-in window's Chrome to start and shows no page text
  async waitForChrome(profile: string, child: BrowserLoginChild, lockBefore?: string): Promise<void> {
    await awaitReady({
      what: 'Chrome',
      child,
      ready: async () => {
        const lock = await readSingletonLock(profile, this.hostname);
        if (lock.kind !== 'held' || lock.text === lockBefore || !this.isProcessAlive(lock.pid)) return false;
        return (await this.prover.inTree(child.pid, lock.pid)) !== false;
      },
      timing: this.timing,
    });
  }

  // read-scoped: none — it reads the text of the profile's lock link and shows no page text
  async chromeLock(profile: string): Promise<string | undefined> {
    const lock = await readSingletonLock(profile, this.hostname);
    return lock.kind === 'held' ? lock.text : undefined;
  }

  /**
   * Waits until the VNC port is held by THIS window's x11vnc, proven from the kernel's socket table and the
   * supervisor's process tree (`lib/browser/control/listener-proof.ts`) — before the window announces the port,
   * password and ssh line to anybody. Nothing in Ferretry ever connects to it: a person's VNC client does, over
   * `ssh -L`, so a program that took the port between `freePort` and x11vnc's bind would otherwise be the screen
   * that person is shown and types their password into. A listener that is not x11vnc's refuses at once, naming
   * the port. Only a host that cannot prove (macOS) falls back to asking whether anything accepts there.
   */
  // read-scoped: none — it waits for the sign-in window's VNC port and shows no page text
  async waitForVnc(port: number, child: BrowserLoginChild): Promise<void> {
    await awaitReady({
      what: 'the VNC server',
      child,
      ready: async () => {
        const proof = await this.prover.prove(port, child.pid);
        if (proof.kind === 'foreign') {
          throw new BrowserControlError('launch_failed', listenerHeldRefusal(port, proof.uid));
        }
        return proof.kind === 'unknown' ? await this.probePort(port) : proof.kind === 'proven';
      },
      timing: this.timing,
    });
  }

  async removePassword(file: string): Promise<void> {
    // `force` because x11vnc's `-passwdfile rm:` has usually already deleted it, and a window that
    // closed cleanly must not report a failure for the file doing exactly what it was asked to.
    await rm(file, { force: true });
  }

  /** SIGINT, not SIGTERM: SIGTERM ends Chrome without writing what is younger than its last write (a sign-in cookie of a day among it); SIGINT is its orderly shutdown. */
  async terminateChrome(child: BrowserLoginChild): Promise<void> {
    await this.terminate(child, 'SIGINT');
  }

  async terminateVnc(child: BrowserLoginChild): Promise<void> {
    await this.terminate(child, 'SIGTERM');
  }

  now(): number {
    return this.timing.now();
  }

  private required(value: string | undefined, refusal: string): string {
    if (value === undefined) throw new BrowserControlError('launch_failed', refusal);
    return value;
  }

  /**
   * The first signal (Chrome's: SIGINT, the VNC server's: SIGTERM), a grace period, then SIGKILL — and no await after the kill.
   *
   * A killed child is gone whether or not this process gets to reap it, and awaiting its exit would
   * let one unreapable process hang every later `start` and `stop` behind the window's serial queue.
   */
  private async terminate(child: BrowserLoginChild, first: 'SIGINT' | 'SIGTERM'): Promise<void> {
    let exited = false;
    void child.exited.then(
      () => {
        exited = true;
      },
      () => {
        exited = true;
      },
    );
    child.kill(first);
    const deadline = this.timing.now() + this.terminateGraceMs;
    while (!exited && this.timing.now() < deadline) await this.timing.sleep(this.timing.pollIntervalMs);
    if (!exited) child.kill('SIGKILL');
  }
}

/** Observes a child's exit without blocking on it; a rejected `exited` still means it is not running. */
function watchExit(child: BrowserLoginChild): { readonly exited: () => boolean } {
  let exited = false;
  const settle = (): void => {
    exited = true;
  };
  void child.exited.then(settle, settle);
  return { exited: () => exited };
}

/** Polls until the watched child has exited or the grace is spent; whether it has. */
async function awaitExit(
  watch: { readonly exited: () => boolean },
  timing: Required<Pick<BrowserLoginTiming, 'pollIntervalMs' | 'now' | 'sleep'>>,
  graceMs: number,
): Promise<boolean> {
  const deadline = timing.now() + graceMs;
  while (!watch.exited() && timing.now() < deadline) await timing.sleep(timing.pollIntervalMs);
  return watch.exited();
}

/** A free loopback TCP port, taken by binding one and releasing it. */
async function loopbackFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', error => reject(error));
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => (port === 0 ? reject(new Error('the host did not report a bound port')) : resolve(port)));
    });
  });
}

/** Whether a loopback connection to this port is accepted right now. */
async function loopbackAccepts(port: number): Promise<boolean> {
  return await new Promise<boolean>(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const settle = (accepted: boolean): void => {
      socket.destroy();
      resolve(accepted);
    };
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
  });
}
