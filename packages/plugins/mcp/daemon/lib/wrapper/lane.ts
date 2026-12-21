import {
  MCP_WRAPPER_CRASH_LIMIT,
  mcpWrapperUrl,
  type McpWrapperAddress,
  type McpWrapperCommand,
  type McpWrapperEvent,
  type McpWrapperStatus,
} from '../../../contract/index.ts';
import { credentialDigest } from './digest.ts';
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
  /** Real exit proof may arrive after the launcher timed out. A timeout never authorizes replacement. */
  readonly confirmed?: Promise<number | null>;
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

/** One ferret launch's right to call this server: the digest of its credential, when it was given and whether the wrapper has moved since. */
export interface LaneGrant {
  /** Process-local write version. No sweep survives a daemon restart. */
  readonly version: number;
  readonly ferret: string;
  readonly launchId?: string;
  /** Local preparation attempt; never persisted. */
  readonly attempt?: string;
  readonly digest: string;
  readonly grantedAt: number;
  /** The wrapper moved to another port after this launch took its address: this launch cannot reach it. */
  readonly moved?: boolean;
  readonly refused?: boolean;
}

/** Why running ferrets may now be behind (see `McpFerretsBehind`): a parked wrapper came back, or one had to move port. */
export type LaneBehindReason = 'unparked' | 'moved';

export interface WrapperLaneDeps {
  readonly upstream: string;
  readonly address: () => McpWrapperAddress;
  readonly launcher: WrapperLauncher;
  readonly clock: WrapperClock;
  readonly tokens: WrapperTokens;
  /** A fresh credential for a ferret launch: 32 random bytes, base64url. */
  readonly credential: () => string;
  /** What the daemon remembered of this wrapper from before it restarted: the port it listened on and the grants it held (digests). */
  readonly restored?: { readonly port?: number; readonly grants: readonly Omit<LaneGrant, 'version'>[] };
  /** The grants or the port changed: the daemon saves them. Never throws. */
  readonly onChange?: () => void;
  /** Ferrets may be behind: a parked wrapper came back, or it moved to a new port. Never throws. */
  readonly onBehind?: (reason: LaneBehindReason) => void;
}

/** How long a wrapper gets to say it is listening before it counts as a crash. */
export const WRAPPER_READY_TIMEOUT_MS = 10_000;
/** The wait before a crashed wrapper is started again. */
export const WRAPPER_RESTART_DELAY_MS = 1_000;
/** How long a sign-out waits for the old wrapper to be gone before it says so, in words, that it could not confirm it (it goes on trying). */
export const WRAPPER_END_WAIT_MS = 5_000;

/** Shared across lanes, including replacements, so a stale snapshot can never match a later write. */
let grantVersion = 0;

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
  /** The words a parked wrapper showed, kept while its one retry runs. */
  private retry: string | undefined;
  /** Both the running launch and a prepared replacement may hold grants until the replacement commits. Keyed by digest. */
  private readonly grants = new Map<string, LaneGrant>();
  private crashes: number[] = [];
  private parked: string | undefined;
  /** When it was parked (epoch ms): a parked wrapper is tried once more when the crash window has passed. */
  private parkedAt = 0;
  /** The one retry of a parked wrapper is under way: a stop now parks it again at once. */
  private healing = false;
  /** The wrapper had to move to another port: ferrets that hold its old address are behind once it listens again. */
  private moving = false;
  /** Current token availability; each affected grant separately retains refusal evidence through the next sign-in. */
  private unavailable = false;
  private stopped = false;
  private renewing: Promise<void> | undefined;
  /** Moves at every sign-out: a token read from the store under an older number is never handed over. */
  private generation = 0;
  /** Pending while a wrapper is being ended on purpose (a sign-out): a start waits for it, so none starts beside the old one. */
  private ending: Promise<void> | undefined;
  private unconfirmed = false;
  private retiring: Promise<boolean> | undefined;

  constructor(private readonly deps: WrapperLaneDeps) {
    this.port = deps.restored?.port;
    for (const grant of deps.restored?.grants ?? [])
      this.grants.set(grant.digest, { ...grant, version: ++grantVersion });
  }

  get upstream(): string {
    return this.deps.upstream;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  status(): McpWrapperStatus {
    return this.parked === undefined ? { state: 'running' } : { state: 'parked', reason: this.parked };
  }

  /** The address this ferret calls this server at, starting the wrapper if it is not running; `undefined` when it is parked or cannot start. */
  async endpoint(ferret: string, attempt?: string): Promise<string | undefined> {
    if (this.parked !== undefined || this.stopped) return undefined;
    // Preparing a replacement must not cut off the running pane: the earlier credential ends only at commit.
    const credential = this.deps.credential();
    const digest = credentialDigest(credential);
    this.grants.set(digest, {
      version: ++grantVersion,
      ferret,
      digest,
      grantedAt: this.deps.clock.nowMs(),
      ...(attempt === undefined ? {} : { attempt }),
      ...(this.unavailable ? { refused: true } : {}),
    });
    this.deps.onChange?.();
    this.child?.send({ type: 'grant', digest });
    const port = await (this.ready ?? this.start());
    if (port === undefined) return undefined;
    const address = this.deps.address();
    return mcpWrapperUrl(address.advertise ?? address.host, port, credential);
  }

  /** The ferret ended (or its launch no longer holds this server): its credential stops opening anything. */
  revoke(ferret: string, digest?: string, version?: Pick<LaneGrant, 'version'>): void {
    for (const grant of this.grants.values()) {
      if (grant.ferret !== ferret || (digest !== undefined && grant.digest !== digest)) continue;
      if (version !== undefined && grant.version !== version.version) continue;
      grantVersion += 1;
      this.grants.delete(grant.digest);
      this.child?.send({ type: 'revoke', digest: grant.digest });
      this.deps.onChange?.();
    }
  }

  /** A replacement really started: install its committed identity, end every older grant for that ferret. */
  commit(ferret: string, attempt: string, launchId: string): void {
    for (const grant of this.grants.values()) {
      if (grant.ferret !== ferret) continue;
      if (grant.attempt !== attempt) this.revoke(ferret, grant.digest);
      else this.grants.set(grant.digest, { ...grant, launchId, version: ++grantVersion });
    }
    this.deps.onChange?.();
  }

  hasFerret(ferret: string): boolean {
    return [...this.grants.values()].some(grant => grant.ferret === ferret && !grant.moved);
  }

  /** The launches that hold a grant now (digests only). */
  grantList(): readonly LaneGrant[] {
    return [...this.grants.values()];
  }

  /** The port it listens on (or last listened on), once it has been told. */
  get listening(): number | undefined {
    return this.port;
  }

  /** The sign-in was refused since a token was last handed over: running harnesses may have dropped this server. */
  get refused(): boolean {
    return [...this.grants.values()].some(grant => grant.refused === true);
  }

  /** Clear only the evidence included in a published event, preserving any replacement grant. */
  acknowledged(digests: ReadonlySet<string>, ferrets?: ReadonlySet<string>): void {
    for (const grant of this.grants.values()) {
      if (!digests.has(grant.digest) || (ferrets !== undefined && !ferrets.has(grant.ferret))) continue;
      if (grant.moved) {
        grantVersion += 1;
        this.grants.delete(grant.digest);
      } else if (grant.refused) this.grants.set(grant.digest, { ...grant, refused: false, version: ++grantVersion });
    }
    this.deps.onChange?.();
  }

  /** Starts the wrapper now if it is not running (a daemon that restarted starts the wrappers its ferrets still hold). */
  warm(): void {
    if (this.parked === undefined && !this.stopped && this.ready === undefined) void this.start();
  }

  /**
   * A parked wrapper gets ONE more start once the crash window has passed (and again after each further window): a fault that was
   * only the machine's moment heals by itself. A start that fails again parks it at once, with the same words. `true`: a start began.
   */
  heal(): boolean {
    if (this.parked === undefined || this.stopped || this.healing || this.unconfirmed) return false;
    if (this.deps.clock.nowMs() - this.parkedAt < MCP_WRAPPER_CRASH_LIMIT.windowMs) return false;
    this.healing = true;
    this.ready = undefined;
    this.crashes = [];
    this.retry = this.parked;
    this.parked = undefined;
    void this.start();
    return true;
  }

  private park(reason: string): void {
    this.parked = reason;
    this.parkedAt = this.deps.clock.nowMs();
    this.healing = false;
    this.ready = undefined;
  }

  /** The sign-in changed (signed in again, or out): try a parked wrapper again, and give a running one the store's answer. */
  async changed(): Promise<void> {
    if (this.unconfirmed || this.stopped) return;
    if (this.parked !== undefined) {
      this.parked = undefined;
      this.healing = false;
      this.crashes = [];
      this.ready = undefined;
      await this.start();
    } else {
      await this.pushToken();
    }
  }

  /**
   * The sign-in ENDED. The wrapper is not told, it is ended: its process is killed and waited for (the process has really gone, or
   * {@link WRAPPER_END_WAIT_MS} passed), then a new one starts on the same port with nothing but the store's own answer ("sign in
   * again"). A token that was being fetched for the old one is dropped, so no wrapper holds a usable token once this answers `true`.
   * `false`: the old one could not be confirmed gone. A launcher that says it does not know (`'unconfirmed'`) leaves the lane parked
   * until real exit proof arrives. A launcher that simply has not answered is killed again until it does. A ferret that asks for an
   * address while the old one is being ended waits for the end first.
   * This end is not a crash and is not counted as one.
   */
  async signedOut(): Promise<boolean> {
    this.generation += 1;
    grantVersion += this.grants.size;
    this.grants.clear();
    this.unavailable = false;
    this.deps.onChange?.();
    const old = this.child;
    // No wrapper running: nothing to end, unless an earlier sign-out is still waiting for its old one (then this one is not confirmed either).
    if (old === undefined) return this.ending === undefined && !this.unconfirmed;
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
    if (settled === 'unconfirmed') {
      this.parkUntilConfirmed(old, done);
      return false;
    }
    if (settled !== 'waited') {
      done();
      return true;
    }
    // Our own wait ran out with nothing said: kill again until the launcher says it is gone, then start the new one.
    const again = (): void => {
      old.kill();
      this.deps.clock.after(WRAPPER_RESTART_DELAY_MS, () => {
        if (!gone) again();
      });
    };
    let gone = false;
    void old.exited.then(code => {
      gone = true;
      if (code === 'unconfirmed') this.parkUntilConfirmed(old, done);
      else done();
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

  /** A changed upstream retires this lane permanently; a bounded refusal never authorizes a replacement. */
  retire(): Promise<boolean> {
    this.stopped = true;
    this.retiring ??= this.signedOut().then(ended => {
      if (!ended) this.retiring = undefined;
      return ended;
    });
    return this.retiring;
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
    let tookPort = false;
    let listening!: (port: number | undefined) => void;
    const reachable = new Promise<number | undefined>(resolve => {
      listening = resolve;
    });
    try {
      child = this.deps.launcher.start(event => {
        if (event.type === 'ready') listening(event.port);
        else if (event.type === 'port-taken') tookPort = true;
        else this.renew();
      });
    } catch (error) {
      this.park(PARKED_BY_START(error instanceof Error ? error.message : 'unknown error'));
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
      this.ended(child, code, tookPort);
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
    const moved = this.moving;
    const healed = this.healing;
    this.moving = false;
    this.healing = false;
    this.retry = undefined;
    if (this.port !== port) {
      this.port = port;
      this.deps.onChange?.();
    }
    for (const grant of this.grants.values()) if (!grant.moved) child.send({ type: 'grant', digest: grant.digest });
    child.send({ type: 'granted' });
    await this.pushToken();
    if (moved) this.deps.onBehind?.('moved');
    else if (healed) this.deps.onBehind?.('unparked');
    return port;
  }

  private ended(child: WrapperProcess, exit: number | null | 'unconfirmed', tookPort: boolean): void {
    const code = exit === 'unconfirmed' ? null : exit;
    if (this.child !== child || this.stopped) return;
    this.child = undefined;
    if (exit === 'unconfirmed') {
      this.ready = undefined;
      this.parkUntilConfirmed(child, () => this.warm());
      return;
    }
    // Its one retry failed: parked again, with the words it had, and not tried again until another window has passed.
    if (this.healing) {
      this.park(this.retry ?? PARKED_BY_CRASHES(1, Math.round(MCP_WRAPPER_CRASH_LIMIT.windowMs / 60_000), code));
      return;
    }
    // Its port is held by another process (nothing was handed to it): a new port, and every launch that holds the old address is
    // behind. Not a crash. A port the owner fixed in the config cannot move, so that one is a crash like any other.
    if (tookPort && this.deps.address().port === 0) {
      this.port = undefined;
      this.moving = true;
      this.ready = undefined;
      for (const grant of this.grants.values())
        this.grants.set(grant.digest, { ...grant, moved: true, version: ++grantVersion });
      this.deps.onChange?.();
      void this.start();
      return;
    }
    const now = this.deps.clock.nowMs();
    const { crashes, windowMs } = MCP_WRAPPER_CRASH_LIMIT;
    this.crashes = [...this.crashes.filter(at => now - at < windowMs), now];
    if (this.crashes.length >= crashes) {
      this.park(PARKED_BY_CRASHES(this.crashes.length, Math.round(windowMs / 60_000), code));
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

  /** Until the host supplies real exit proof, keep the server parked even across sign-in and scheduled healing. */
  private parkUntilConfirmed(child: WrapperProcess, next: () => void): void {
    this.unconfirmed = true;
    const ready = this.ready;
    this.park(
      'The Tail host has not confirmed that this server’s old wrapper ended. The server is paused until it does.',
    );
    if (this.ending !== undefined) this.ready = ready;
    void child.confirmed?.then(() => {
      this.unconfirmed = false;
      this.parked = undefined;
      next();
    });
  }

  private async pushToken(): Promise<void> {
    const child = this.child;
    if (child === undefined) return;
    // The sign-out number is taken BEFORE the store is read: a token read for a sign-in that has since ended is never handed over.
    const generation = this.generation;
    const held = await this.deps.tokens.current();
    if (this.generation !== generation || this.child !== child) return;
    if ('unavailable' in held) {
      this.unavailable = true;
      for (const grant of this.grants.values())
        this.grants.set(grant.digest, { ...grant, refused: true, version: ++grantVersion });
      this.deps.onChange?.();
      child.send({ type: 'unavailable', reason: held.unavailable });
    } else {
      this.unavailable = false;
      child.send({
        type: 'token',
        token: held.token,
        ...(held.expiresAt === undefined ? {} : { expiresAt: held.expiresAt }),
      });
    }
  }
}
