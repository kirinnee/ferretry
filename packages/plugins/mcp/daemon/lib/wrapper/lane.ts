import {
  MCP_WRAPPER_CRASH_LIMIT,
  mcpWrapperUrl,
  type McpWrapperAddress,
  type McpWrapperCommand,
  type McpWrapperEvent,
  type McpWrapperStatus,
} from '../../../contract/index.ts';
import type { WrapperClock } from './proxy.ts';

/** One running wrapper, as the daemon holds it: commands in, the wrapper's events out (given to `start`), and its end. */
export interface WrapperProcess {
  send(command: McpWrapperCommand): void;
  kill(): void;
  /**
   * Resolves when the process is gone, with its exit code (`null` when a signal ended it), or with `'unconfirmed'` when the launcher
   * stopped waiting for word that it was gone (a host that did not answer in time): the process may still be alive.
   */
  readonly exited: Promise<number | null | 'unconfirmed'>;
}

/** Starts a wrapper (a child program). Throws, in words, when none can be started (the program is not allowed or not there). */
export interface WrapperLauncher {
  start(onEvent: (event: McpWrapperEvent) => void): WrapperProcess;
}

/** What the lane asks of the daemon's sign-in store for ONE server. Never throws: a fault reads as `unavailable`. */
export interface WrapperTokens {
  /** Renews the sign-in now, ahead of its expiry (the sign-in service, not the wrapper, talks to the provider). */
  renew(): Promise<void>;
  /** The token the store holds now, or why there is none. */
  current(): Promise<{ readonly token: string; readonly expiresAt?: number } | { readonly unavailable: string }>;
}

export interface WrapperLaneDeps {
  readonly upstream: string;
  readonly address: () => McpWrapperAddress;
  readonly launcher: WrapperLauncher;
  readonly clock: WrapperClock;
  readonly tokens: WrapperTokens;
  /** A fresh credential for a ferret: 32 random bytes, base64url. */
  readonly credential: () => string;
}

/** How long a wrapper gets to say it is listening before it counts as a crash. */
export const WRAPPER_READY_TIMEOUT_MS = 10_000;
/** The wait before a crashed wrapper is started again. */
export const WRAPPER_RESTART_DELAY_MS = 1_000;
/** How long a sign-out waits for the old wrapper to be gone before it says so, in words, that it could not confirm it (it goes on trying). */
export const WRAPPER_END_WAIT_MS = 5_000;

const PARKED_BY_START = (why: string): string =>
  `Ferretry could not start this server’s wrapper (${why.slice(0, 200)}). Sign in to the server again to try once more.`;
const PARKED_BY_CRASHES = (crashes: number, minutes: number, code: number | null): string =>
  `This server’s wrapper stopped ${crashes} times in ${minutes} minutes (last ${code === null ? 'by a signal' : `with exit code ${code}`}), so Ferretry stopped restarting it. Sign in to the server again to try once more.`;

/**
 * ONE SERVER'S WRAPPER, KEPT RUNNING. The lane starts the wrapper process, tells it where to listen and what server it
 * stands in for, grants it the credentials of the ferrets that may call it, and hands it the server's token from the
 * daemon's own store (and a fresh one when it asks). When the process ends it starts another on the SAME port (a ferret
 * already holds that address), and after {@link MCP_WRAPPER_CRASH_LIMIT} stops within the window it parks: nothing more
 * is started until {@link unpark}, and the reason is what the server's row shows.
 *
 * NOTHING HERE AWAITS THE SERVER. The lane's own work is the wrapper's local start and the daemon's own store; every
 * call to the server happens inside the wrapper program, so a slow server can only slow its own wrapper.
 */
export class WrapperLane {
  private child: WrapperProcess | undefined;
  /** Resolves with the port once the current process listens, or `undefined` when it could not start. */
  private ready: Promise<number | undefined> | undefined;
  private port: number | undefined;
  private readonly credentials = new Map<string, string>();
  private crashes: number[] = [];
  private parked: string | undefined;
  private stopped = false;
  private renewing: Promise<void> | undefined;
  /** Moves at every sign-out: a token read from the store under an older number is never handed over. */
  private generation = 0;
  /** Pending while a wrapper is being ended on purpose (a sign-out): a start waits for it, so none starts beside the old one. */
  private ending: Promise<void> | undefined;

  constructor(private readonly deps: WrapperLaneDeps) {}

  get upstream(): string {
    return this.deps.upstream;
  }

  status(): McpWrapperStatus {
    return this.parked === undefined ? { state: 'running' } : { state: 'parked', reason: this.parked };
  }

  /** The address this ferret calls this server at, starting the wrapper if it is not running; `undefined` when it is parked or cannot start. */
  async endpoint(ferret: string): Promise<string | undefined> {
    if (this.parked !== undefined || this.stopped) return undefined;
    let credential = this.credentials.get(ferret);
    if (credential === undefined) {
      credential = this.deps.credential();
      this.credentials.set(ferret, credential);
    }
    this.child?.send({ type: 'grant', credential });
    const port = await (this.ready ?? this.start());
    if (port === undefined) return undefined;
    const address = this.deps.address();
    return mcpWrapperUrl(address.advertise ?? address.host, port, credential);
  }

  /** The ferret ended: its credential stops opening anything. */
  revoke(ferret: string): void {
    const credential = this.credentials.get(ferret);
    if (credential === undefined) return;
    this.credentials.delete(ferret);
    this.child?.send({ type: 'revoke', credential });
  }

  hasFerret(ferret: string): boolean {
    return this.credentials.has(ferret);
  }

  /** The sign-in changed (signed in again, or out): try a parked wrapper again, and give a running one the store's answer. */
  async changed(): Promise<void> {
    if (this.parked !== undefined) {
      this.parked = undefined;
      this.crashes = [];
      this.ready = undefined;
      return;
    }
    await this.pushToken();
  }

  /**
   * The sign-in ENDED. The wrapper is not told, it is ended: its process is killed and waited for (the process has really gone, or
   * {@link WRAPPER_END_WAIT_MS} passed), then a new one starts on the same port with nothing but the store's own answer ("sign in
   * again"). A token that was being fetched for the old one is dropped, so no wrapper holds a usable token once this answers `true`.
   * `false`: the old one could not be confirmed gone. A launcher that says it does not know (`'unconfirmed'`) lets the new one start at
   * once, beside a wrapper that may be hung (accepted: a host that hangs is ended by its missing beats, and its wrappers with it); a
   * launcher that simply has not answered is killed again until it does, and only then is the new one started. A ferret that asks for an
   * address while the old one is being ended waits for the end first.
   * This end is not a crash and is not counted as one.
   */
  async signedOut(): Promise<boolean> {
    this.generation += 1;
    const old = this.child;
    // No wrapper running: nothing to end, unless an earlier sign-out is still waiting for its old one (then this one is not confirmed either).
    if (old === undefined) return this.ending === undefined;
    this.child = undefined;
    this.ready = undefined;
    // One pending end: a ferret that asks for an address meanwhile waits for it, and starts nothing beside the old wrapper.
    let release!: () => void;
    this.ending = new Promise<void>(resolve => {
      release = resolve;
    });
    const done = (): void => {
      this.ending = undefined;
      release();
      this.startAfterSignOut();
    };
    let waiting!: () => void;
    const timedOut = new Promise<'waited'>(resolve => {
      waiting = this.deps.clock.after(WRAPPER_END_WAIT_MS, () => resolve('waited'));
    });
    old.kill();
    const settled = await Promise.race([old.exited, timedOut]);
    waiting();
    if (settled !== 'waited') {
      done();
      // 'unconfirmed' is the launcher saying it does not know: not a confirmed end, and no more waiting for it.
      return settled !== 'unconfirmed';
    }
    // Our own wait ran out with nothing said: kill again until the launcher says it is gone, then start the new one.
    const again = (): void => {
      old.kill();
      this.deps.clock.after(WRAPPER_RESTART_DELAY_MS, () => {
        if (!gone) again();
      });
    };
    let gone = false;
    void old.exited.then(() => {
      gone = true;
      done();
    });
    again();
    return false;
  }

  /** The same port again, so a ferret that holds this wrapper's address finds it; it asks the store and is told there is no sign-in. */
  private startAfterSignOut(): void {
    if (this.stopped || this.parked !== undefined || this.child !== undefined || this.ready !== undefined) return;
    if (this.port === undefined) return;
    void this.start();
  }

  stop(): void {
    this.stopped = true;
    this.child?.kill();
    this.child = undefined;
  }

  private start(): Promise<number | undefined> {
    const attempt = (async (): Promise<number | undefined> => {
      await this.ending;
      return this.stopped ? undefined : await this.begin();
    })();
    this.ready = attempt;
    return attempt;
  }

  private async begin(): Promise<number | undefined> {
    let child: WrapperProcess;
    let listening!: (port: number | undefined) => void;
    const reachable = new Promise<number | undefined>(resolve => {
      listening = resolve;
    });
    try {
      child = this.deps.launcher.start(event => {
        if (event.type === 'ready') listening(event.port);
        else this.renew();
      });
    } catch (error) {
      this.parked = PARKED_BY_START(error instanceof Error ? error.message : 'unknown error');
      this.ready = undefined;
      return undefined;
    }
    this.child = child;
    const address = this.deps.address();
    child.send({
      type: 'configure',
      upstream: this.deps.upstream,
      host: address.host,
      port: this.port ?? address.port,
    });
    void child.exited.then(code => {
      listening(undefined);
      this.ended(child, code);
    });
    const cancel = this.deps.clock.after(WRAPPER_READY_TIMEOUT_MS, () => {
      // A wrapper that never listens is stopped; its exit is then counted like any other.
      if (this.child === child) child.kill();
    });
    const port = await reachable;
    cancel();
    if (port === undefined) return undefined;
    // Ended on purpose (a sign-out) while it was starting: nothing more is told to it.
    if (this.child !== child) return undefined;
    this.port = port;
    for (const credential of this.credentials.values()) child.send({ type: 'grant', credential });
    await this.pushToken();
    return port;
  }

  private ended(child: WrapperProcess, exit: number | null | 'unconfirmed'): void {
    const code = exit === 'unconfirmed' ? null : exit;
    if (this.child !== child || this.stopped) return;
    this.child = undefined;
    const now = this.deps.clock.nowMs();
    const { crashes, windowMs } = MCP_WRAPPER_CRASH_LIMIT;
    this.crashes = [...this.crashes.filter(at => now - at < windowMs), now];
    if (this.crashes.length >= crashes) {
      this.parked = PARKED_BY_CRASHES(this.crashes.length, Math.round(windowMs / 60_000), code);
      this.ready = undefined;
      return;
    }
    // The same port again: a ferret already holds this wrapper's address. Calls fail until it listens.
    this.ready = undefined;
    this.deps.clock.after(WRAPPER_RESTART_DELAY_MS, () => {
      if (this.stopped || this.parked !== undefined || this.child !== undefined || this.ready !== undefined) return;
      void this.start();
    });
  }

  /** The wrapper asked for a new token: renew in the store, then hand it over. One at a time. */
  private renew(): void {
    if (this.renewing !== undefined) return;
    this.renewing = this.deps.tokens
      .renew()
      .then(() => this.pushToken())
      .finally(() => {
        this.renewing = undefined;
      });
  }

  private async pushToken(): Promise<void> {
    const child = this.child;
    if (child === undefined) return;
    // The sign-out number is taken BEFORE the store is read: a token read for a sign-in that has since ended is never handed over.
    const generation = this.generation;
    const held = await this.deps.tokens.current();
    if (this.generation !== generation || this.child !== child) return;
    if ('unavailable' in held) child.send({ type: 'unavailable', reason: held.unavailable });
    else
      child.send({
        type: 'token',
        token: held.token,
        ...(held.expiresAt === undefined ? {} : { expiresAt: held.expiresAt }),
      });
  }
}
