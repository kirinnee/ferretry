import { instantFromEpochMs } from '@ferretry/std';
import {
  BrowserControlError,
  browserEnvironment,
  browserLoginChromeArguments,
  generateVncPassword,
  loginWindowMinutes,
  vncSupervisorArguments,
  x11vncLaunchArguments,
  type BrowserLoginLifecycle,
  type BrowserLoginState,
  type BrowserLoginStatus,
  type BrowserLoginWindow,
  type BrowserProfilePort,
} from '../index.ts';
import { DEFAULT_BROWSER_IDENTITY } from '../../../../contract/index.ts';

export interface BrowserLoginChild {
  readonly pid: number;
  readonly exited: Promise<number>;
  kill(signal: NodeJS.Signals): void;
}

/** All process, clock, display and secret-file effects needed by the login window. */
export interface BrowserLoginRuntime {
  readonly platform: NodeJS.Platform;
  readonly environmentSource: Readonly<Record<string, string | undefined>>;
  readonly hostname: string;
  readonly sshUser: string;
  /** The screen this identity's window draws on: the machine's own for the built-in identity, a private one for any other. */
  display(identity?: string): Promise<string>;
  /** The Xauthority file clients of `display()` must present; `undefined` if the display demands none. */
  authority(identity?: string): string | undefined;
  /** Lets go of the screen an identity's window took, once nothing draws on it; the machine's own screen outlives any window. */
  releaseDisplay?(identity: string): Promise<void>;
  chromeExecutable(): string;
  x11vncExecutable(): string;
  timeoutExecutable(): string;
  chromeVersion(executable: string): Promise<string>;
  spawn(argv: readonly string[], environment: Readonly<Record<string, string | undefined>>): BrowserLoginChild;
  /** The loopback port x11vnc listens on: the machine's fixed `vnc` port when `browserPorts` names one, else a free one. */
  freePort(): Promise<number>;
  writePassword(password: string): Promise<string>;
  /** The text of the profile's `SingletonLock` link right now, `undefined` if there is none: read BEFORE Chrome starts, so a link already lying there is never taken for the new Chrome's. */
  chromeLock(profile: string): Promise<string | undefined>;
  waitForChrome(profile: string, child: BrowserLoginChild, lockBefore?: string): Promise<void>;
  waitForVnc(port: number, child: BrowserLoginChild): Promise<void>;
  removePassword(file: string): Promise<void>;
  terminateChrome(child: BrowserLoginChild): Promise<void>;
  terminateVnc(child: BrowserLoginChild): Promise<void>;
  now(): number;
}

export interface BrowserLoginWindowOptions {
  readonly profile: BrowserProfilePort;
  readonly runtime: BrowserLoginRuntime;
  /** Closes the named identity's agent browser (and no other identity's) before its window takes its profile. */
  readonly closeAgentBrowsers?: (identity: string) => Promise<void>;
  /** Whether `browsers.yaml` names this identity, read at every call: a retired one, whose profile may still be on disk, gets no window. The built-in `agent` needs no entry. */
  readonly configured: (identity: string) => boolean;
  /** Why this identity's profile cannot be opened here (it lives on another machine), or `undefined` when it can: asked before anything is closed or leased. */
  readonly machineRefusal?: (identity: string) => string | undefined;
  readonly password?: () => string;
}

interface ActiveWindow extends BrowserLoginWindow {
  readonly chrome: BrowserLoginChild;
  readonly vnc: BrowserLoginChild;
  readonly passwordFile: string;
}

/**
 * EVERY IDENTITY'S SIGN-IN WINDOW. Each identity has a window of its own (its own Chrome on its own profile and screen, its
 * own VNC listener and password), made on first need; opening or closing one touches no other identity's window or agent
 * browser.
 */
export class BrowserLoginWindowService implements BrowserLoginLifecycle {
  private readonly windows = new Map<string, IdentityLoginWindow>();

  constructor(private readonly options: BrowserLoginWindowOptions) {}

  async status(identity: string = DEFAULT_BROWSER_IDENTITY): Promise<BrowserLoginStatus> {
    return await this.of(identity).status();
  }

  async start(options: { readonly minutes?: number; readonly identity?: string } = {}): Promise<BrowserLoginStatus> {
    return await this.of(options.identity ?? DEFAULT_BROWSER_IDENTITY).start(options);
  }

  async stop(options: { readonly primed?: boolean; readonly identity?: string } = {}): Promise<BrowserLoginStatus> {
    const identity = options.identity ?? DEFAULT_BROWSER_IDENTITY;
    // Letting go of a window that is already open launches nothing, so a retired identity's window can still be closed.
    return await (this.windows.get(identity) ?? this.of(identity)).stop(options);
  }

  async confirm(identity: string = DEFAULT_BROWSER_IDENTITY): Promise<BrowserLoginStatus> {
    return await this.of(identity).confirm();
  }

  private of(identity: string): IdentityLoginWindow {
    // Asked of the configuration at every call, never cached: an identity retired since its window was first made gets none.
    if (identity !== DEFAULT_BROWSER_IDENTITY && !this.options.configured(identity))
      throw new BrowserControlError(
        'bad_request',
        `there is no browser identity named ${identity}; add it under identities in browsers.yaml first`,
      );
    let window = this.windows.get(identity);
    if (window === undefined) {
      window = new IdentityLoginWindow(this.options, identity);
      this.windows.set(identity, window);
    }
    return window;
  }
}

/**
 * One identity's window: a direct-child Chrome and a supervised, loopback-only VNC server.
 * Runtime state is deliberately adapter-local: no credential or window record is
 * written to durable state.
 */
class IdentityLoginWindow {
  private state: BrowserLoginState = 'closed';
  private active: ActiveWindow | undefined;
  private failure: string | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: BrowserLoginWindowOptions,
    private readonly identity: string,
  ) {}

  /**
   * Projects the window's runtime state onto the wire contract one branch at a
   * time: the status is state-discriminated, so a field is written only in the
   * states that produce it and absence renders as absence rather than as a
   * zeroed countdown or a stale endpoint.
   */
  async status(): Promise<BrowserLoginStatus> {
    const profilePrimed = await this.profilePrimed();
    const active = this.active;
    if (active !== undefined && this.state === 'open') {
      const { openedAt, expiresAt, port, password } = active;
      const { sshUser, hostname } = this.options.runtime;
      return {
        state: 'open',
        profilePrimed,
        openedAt,
        expiresAt,
        connection: {
          host: '127.0.0.1',
          port,
          password,
          sshTunnel: `ssh -N -L ${port}:127.0.0.1:${port} ${sshUser}@${hostname}`,
        },
      };
    }
    if (active !== undefined && this.state === 'closing') {
      return { state: 'closing', profilePrimed, openedAt: active.openedAt, expiresAt: active.expiresAt };
    }
    // A failed open always records its coarse message, but the contract keeps
    // the text optional, so an errored window without one stays reportable.
    if (this.state === 'error') {
      return { state: 'error', profilePrimed, ...(this.failure === undefined ? {} : { error: this.failure }) };
    }
    if (this.state === 'opening') return { state: 'opening', profilePrimed };
    // `open` or `closing` with no window is unreachable — `active` is only ever
    // cleared in the same synchronous step that leaves those states — and a
    // window with no processes is closed, so this reports the truth rather than
    // inventing timestamps for a window that is not there.
    return { state: 'closed', profilePrimed };
  }

  async start(options: { readonly minutes?: number } = {}): Promise<BrowserLoginStatus> {
    const minutes = loginWindowMinutes(options.minutes);
    return await this.serial(async () => {
      // A profile lives on exactly one machine, and a sign-in never quietly opens a second copy here: refused before any state changes.
      const elsewhere = this.options.machineRefusal?.(this.identity);
      if (elsewhere !== undefined) throw new BrowserControlError('launch_failed', elsewhere);
      if (this.state === 'open') return await this.status();
      if (this.options.runtime.platform !== 'linux') {
        throw new BrowserControlError('launch_failed', 'the human browser login window is available only on Linux');
      }
      return await this.open(minutes);
    });
  }

  async stop(options: { readonly primed?: boolean } = {}): Promise<BrowserLoginStatus> {
    return await this.serial(async () => {
      if (this.active) await this.close(options.primed === true);
      else {
        this.state = 'closed';
        this.failure = undefined;
      }
      return await this.status();
    });
  }

  async confirm(): Promise<BrowserLoginStatus> {
    return await this.serial(async () => {
      if (!this.active || this.state !== 'open') {
        throw new BrowserControlError('launch_failed', 'the human browser login window is not open');
      }
      await this.active.lease.markPrimed(this.active.chromeVersion);
      return await this.status();
    });
  }

  private get profile(): BrowserProfilePort {
    return this.options.profile;
  }

  private async open(minutes: number): Promise<BrowserLoginStatus> {
    this.state = 'opening';
    this.failure = undefined;
    let lease: Awaited<ReturnType<BrowserProfilePort['acquire']>> | undefined;
    let chrome: BrowserLoginChild | undefined;
    let vnc: BrowserLoginChild | undefined;
    let passwordFile: string | undefined;
    try {
      await this.options.closeAgentBrowsers?.(this.identity);
      const runtime = this.options.runtime;
      const chromeExecutable = runtime.chromeExecutable();
      const chromeVersion = await runtime.chromeVersion(chromeExecutable);
      lease = await this.profile.acquire(this.identity, { sessionId: 'human-login', chromeVersion });
      await this.profile.assertChromeVersionCompatible(this.identity, chromeVersion);
      await lease.cleanupStaleChromeLocks();
      const display = await runtime.display(this.identity);
      const authority = runtime.authority(this.identity);
      const lockBefore = await runtime.chromeLock(lease.profile);
      chrome = runtime.spawn(
        browserLoginChromeArguments(chromeExecutable, lease.profile, runtime.platform),
        browserEnvironment(display, runtime.environmentSource, authority),
      );
      await lease.updateChromePid(chrome.pid, chromeVersion);
      await runtime.waitForChrome(lease.profile, chrome, lockBefore);
      const port = await runtime.freePort();
      const password = this.options.password?.() ?? generateVncPassword(buffer => crypto.getRandomValues(buffer));
      passwordFile = await runtime.writePassword(password);
      const vncArgv = x11vncLaunchArguments(runtime.x11vncExecutable(), display, port, passwordFile, minutes * 60);
      vnc = runtime.spawn(
        vncSupervisorArguments(runtime.timeoutExecutable(), minutes * 60, vncArgv),
        browserEnvironment(display, runtime.environmentSource, authority),
      );
      await runtime.waitForVnc(port, vnc);
      const openedAt = instantFromEpochMs(runtime.now());
      const expiresAt = instantFromEpochMs(runtime.now() + minutes * 60_000);
      this.active = {
        chrome,
        vnc,
        lease,
        chromeVersion,
        port,
        password,
        passwordFile,
        openedAt,
        expiresAt,
        chromePid: chrome.pid,
        vncPid: vnc.pid,
      };
      this.state = 'open';
      return await this.status();
    } catch (error) {
      await this.teardown({ chrome, vnc, lease, passwordFile });
      this.active = undefined;
      this.state = 'error';
      this.failure = this.safeError(error);
      throw error instanceof BrowserControlError ? error : new BrowserControlError('launch_failed', this.failure);
    }
  }

  private async close(primed: boolean): Promise<void> {
    const active = this.active;
    if (!active) return;
    this.state = 'closing';
    let markerError: unknown;
    if (primed) {
      try {
        await active.lease.markPrimed(active.chromeVersion);
      } catch (error) {
        markerError = error;
      }
    }
    await this.teardown(active);
    this.active = undefined;
    this.state = 'closed';
    this.failure = undefined;
    if (markerError) throw markerError;
  }

  private async teardown(parts: {
    readonly chrome?: BrowserLoginChild;
    readonly vnc?: BrowserLoginChild;
    readonly lease?: Awaited<ReturnType<BrowserProfilePort['acquire']>>;
    readonly passwordFile?: string;
  }): Promise<void> {
    if (parts.vnc) await this.options.runtime.terminateVnc(parts.vnc).catch(() => undefined);
    if (parts.chrome) await this.options.runtime.terminateChrome(parts.chrome).catch(() => undefined);
    if (parts.passwordFile) await this.options.runtime.removePassword(parts.passwordFile).catch(() => undefined);
    if (parts.lease) {
      await parts.lease.updateChromePid().catch(() => undefined);
      await parts.lease.release().catch(() => undefined);
    }
    await this.options.runtime.releaseDisplay?.(this.identity).catch(() => undefined);
  }

  private async profilePrimed(): Promise<boolean> {
    try {
      return await this.profile.isPrimed(this.identity);
    } catch {
      return false;
    }
  }

  private serial<T>(action: () => Promise<T>): Promise<T> {
    const run = this.queue.then(action, action);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private safeError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return `the human browser login window could not open: ${message.split('\n', 1)[0]?.slice(0, 300) ?? 'unknown error'}`;
  }
}
