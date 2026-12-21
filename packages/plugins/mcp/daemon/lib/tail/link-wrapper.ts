import type { BusPeer, BusRequestId, ProcessState } from '@ferretry/kernel/contract/bus';
import {
  MCP_TAIL_QUEUE_BYTES,
  MCP_TAIL_QUEUE_MAX,
  type McpTailApi,
  McpTailEventSchema,
  McpTailExitSchema,
  type McpWrapperCommand,
  type McpWrapperEvent,
  type TailWrapperLink,
} from '../../../contract/index.ts';
import type { WrapperLauncher, WrapperProcess } from '../wrapper/lane.ts';
import type { WrapperClock } from '../wrapper/proxy.ts';

/** The wait between two tries to end a wrapper the host would not end. */
const MCP_LINK_KILL_RETRY_MS = 1_000;

/** How long a wrapper being ended is waited for before the lane is told, in words, that it could not be confirmed (the host is still told to end it). */
export const MCP_LINK_END_WAIT_MS = 5_000;

/** Where the Tail host this link reaches runs. Only the host of THIS machine (same user, same machine) is ever sent a token. */
export type TailPlacement = 'this-machine' | 'other-machine';

export const NO_TAIL_HOST = 'This machine has no Tail host to run the server’s wrapper in.';
export const TOKEN_STAYS_HERE =
  'Ferretry will not hand this server’s sign-in to a Tail host on another machine. Only the host on this machine, run by the same user, is given it, unless the owner allows it.';
const QUEUE_FULL = 'The Tail host did not take the wrapper’s commands fast enough; the wrapper was stopped.';

export interface LinkWrapperDeps {
  readonly link: TailWrapperLink;
  readonly placement: TailPlacement;
  /** The owner's yes to send a token to a host on another machine. Absent or `false`: never. */
  readonly ownerAllowsRemoteTokens?: () => boolean;
  /** Time, for the pause between two tries to end a wrapper. */
  readonly clock: WrapperClock;
  /** Names this start of the daemon, so a wrapper name and a request id are never reused across daemon restarts. */
  readonly boot: string;
  /** A line for the daemon's log. Never carries a command. */
  readonly say: (line: string) => void;
}

type Phase = 'waiting' | 'starting' | 'running' | 'gone';

interface Live {
  readonly id: string;
  readonly onEvent: (event: McpWrapperEvent) => void;
  readonly settle: (code: number | null | 'unconfirmed') => void;
  readonly confirm: (code: number | null) => void;
  phase: Phase;
  sending: boolean;
  /** Commands in order, with their size. A `token` sits here only until it is written to the host, and is dropped with the wrapper. */
  readonly queue: Array<{ readonly command: McpWrapperCommand; readonly size: number }>;
  /** What the queue holds, in bytes. */
  queued: number;
  /** Being ended on purpose: nothing more is sent, and `exited` settles when the host says it is gone. */
  ending: boolean;
  resetBlocked?: boolean;
  /** Stops the wait for the host's word that it is gone. */
  cancelEndWait?: () => void;
}

/**
 * THE WRAPPER LAUNCHER OVER THE TAIL HOST'S LINK (FT-22): it implements the lane's own {@link WrapperLauncher} with the wrapper
 * running in the host instead of as the daemon's child. The lane's interface and the wrapper's own commands and events are
 * unchanged; only where the process lives moves.
 *
 *   - A start the host cannot take is a crash like any other, so the lane's own restart rule applies; there is no second one.
 *     While the link is down a start waits (the lane's ten-second ready timeout ends it); it begins when the link is up.
 *   - `exited` is TRUE: it settles with an exit code when the host says the wrapper is gone or when the host itself goes away (it has
 *     then exited every wrapper it started). After {@link MCP_LINK_END_WAIT_MS} with no word it settles with `'unconfirmed'`, and a
 *     line says so (the host is still told, again and again, to end it): that is "I do not know", never a real exit. A replacement waits
 *     for `confirmed`, which settles only on the host's exit event or the host itself exiting.
 *   - A closed link answers in words (the lane's parked reason), never hangs, and a command that was handed over is never
 *     sent again by itself: the wrapper exits and the lane starts a new one and tells it everything afresh.
 *   - TOKENS: a host on another machine is refused in words BEFORE anything is sent (see {@link TOKEN_STAYS_HERE}). A token
 *     lives in the queue only until it is written to the host and is dropped with the wrapper; it is never logged and never
 *     named in a refusal.
 */
export class LinkWrapperLauncher implements WrapperLauncher {
  private readonly live = new Map<string, Live>();
  private readonly cancels: Array<() => void> = [];
  private up = false;
  private draining = false;
  private count = 0;
  private closed = false;
  /** The host is up but would not start a wrapper: starts go to the fallback until its next `up`. */
  private refusing = false;
  /** The host's wrappers from a daemon that went before this one are being ended (once per daemon). */
  private cleared: Promise<boolean> | undefined;
  private booted = false;
  private resetRetry: (() => void) | undefined;
  /** The wrappers the host is being told to end, and the pause before the next try. */
  private readonly ending = new Map<string, (() => void) | undefined>();

  constructor(private readonly deps: LinkWrapperDeps) {
    const peer = deps.link.peer();
    if (peer !== undefined) {
      this.cancels.push(
        peer.onEvent('mcp.wrapper.event', body => {
          const parsed = McpTailEventSchema.safeParse(body);
          if (parsed.success) this.live.get(parsed.data.wrapper)?.onEvent(parsed.data.event);
        }),
        peer.onEvent('mcp.wrapper.exit', body => {
          const parsed = McpTailExitSchema.safeParse(body);
          if (parsed.success) this.finish(this.live.get(parsed.data.wrapper), parsed.data.code);
        }),
      );
    }
    this.cancels.push(deps.link.onState(state => this.moved(state)));
  }

  start(onEvent: (event: McpWrapperEvent) => void): WrapperProcess {
    if (this.deps.placement !== 'this-machine' && this.deps.ownerAllowsRemoteTokens?.() !== true)
      throw new Error(TOKEN_STAYS_HERE);
    if (this.deps.link.peer() === undefined) throw new Error(NO_TAIL_HOST);
    const id = this.name();
    let settle!: (code: number | null | 'unconfirmed') => void;
    const exited = new Promise<number | null | 'unconfirmed'>(resolve => {
      settle = resolve;
    });
    let confirm!: (code: number | null) => void;
    const confirmed = new Promise<number | null>(resolve => {
      confirm = resolve;
    });
    const live: Live = {
      id,
      onEvent,
      settle,
      confirm,
      phase: 'waiting',
      sending: false,
      queue: [],
      queued: 0,
      ending: false,
    };
    this.live.set(id, live);
    if (this.up) this.begin(live);
    return {
      send: command => this.send(live, command),
      kill: () => this.kill(live),
      exited,
      confirmed,
    };
  }

  /** Boot cleanup is independent of restored grants; a host arriving later is cleaned before its first start too. */
  async boot(): Promise<void> {
    this.booted = true;
    if (this.up) await this.clearLeftovers();
  }

  /**
   * Whether a start now would run in the host: there is one, it is up, and it has not just refused to start a wrapper (until its
   * next `up`). Asked at EVERY start by {@link HostOrSpawnLauncher}.
   */
  get available(): boolean {
    return this.up && !this.refusing && this.deps.link.peer() !== undefined;
  }

  /** Draining is an intent to end, not proof of exit; the supervisor publishes stopped/restarting/parked only after exit. */
  get mayFallback(): boolean {
    return !this.draining;
  }

  /** The daemon is stopping: nothing is heard from the host any more. The wrappers themselves are ended by `kill`. */
  close(): void {
    this.closed = true;
    for (const cancel of this.cancels.splice(0)) cancel();
    for (const cancel of this.ending.values()) cancel?.();
    this.ending.clear();
    this.resetRetry?.();
  }

  private name(): string {
    this.count += 1;
    return `w${this.deps.boot}-${String(this.count)}`;
  }

  private requestId(id: string, what: string): BusRequestId {
    this.count += 1;
    return `mcp-${id}-${what}-${String(this.count)}` as BusRequestId;
  }

  private peer(): BusPeer<McpTailApi> | undefined {
    return this.deps.link.peer();
  }

  /** Waiting wrappers begin when up. Only stopped/restarting/parked prove exit; draining is still a live host. */
  private moved(state: ProcessState): void {
    this.up = state === 'up';
    this.draining = state === 'draining';
    if (this.up) this.refusing = false;
    if (this.up && this.booted) void this.clearLeftovers();
    for (const live of [...this.live.values()]) {
      if (this.up) {
        if (live.phase === 'waiting') this.begin(live);
      } else if (live.phase !== 'waiting' && (state === 'stopped' || state === 'restarting' || state === 'parked'))
        this.finish(live, null);
    }
  }

  /**
   * The wrappers a daemon that restarted left in the host end BEFORE this daemon's first start, so none holds a port a start needs or a
   * token the daemon no longer knows it handed over. Asked at boot even without live grants, and before the first start. A refusal
   * parks any waiting lane and is retried; a replacement requires the host's positive confirmation that the old wrappers are gone.
   */
  private clearLeftovers(): Promise<boolean> {
    if (this.cleared !== undefined) return this.cleared;
    const peer = this.peer();
    if (peer === undefined) return Promise.resolve(false);
    const attempt = peer.call(this.requestId('boot', 'reset'), 'mcp.wrapper.reset', {}).then(
      result => {
        if (result.ok) {
          for (const live of [...this.live.values()]) if (live.resetBlocked) this.finish(live, null);
          return true;
        }
        this.cleared = undefined;
        this.retryReset();
        this.deps.say(`the Tail host would not end the wrappers an earlier daemon left: ${result.error.sentence}`);
        return false;
      },
      () => {
        this.cleared = undefined;
        this.retryReset();
        this.deps.say('the Tail host did not confirm that the wrappers an earlier daemon left have ended');
        return false;
      },
    );
    this.cleared = attempt;
    return attempt;
  }

  private retryReset(): void {
    if (!this.booted || this.closed || this.resetRetry !== undefined) return;
    this.resetRetry = this.deps.clock.after(MCP_LINK_KILL_RETRY_MS, () => {
      this.resetRetry = undefined;
      if (this.up && !this.closed) void this.clearLeftovers();
    });
  }

  private begin(live: Live): void {
    live.phase = 'starting';
    void this.clearLeftovers()
      .then(cleared => {
        if (live.phase === 'gone') return undefined;
        if (!cleared) {
          live.resetBlocked = true;
          this.finish(live, 'unconfirmed');
          return undefined;
        }
        // Ended on purpose while the host was clearing: nothing was started, so nothing needs to end.
        if (live.ending) {
          this.finish(live, null);
          return undefined;
        }
        return this.peer()?.call(this.requestId(live.id, 'start'), 'mcp.wrapper.start', { wrapper: live.id });
      })
      .then(result => {
        if (result === undefined) return;
        // A start that was not answered with a yes (a deadline, a lost answer, a refusal) may still have started the wrapper,
        // and one the lane ended meanwhile is wanted by nobody: either way the host is told to end it, and surely.
        if (live.phase === 'gone' || live.ending || !result.ok) this.endAtHost(live.id);
        if (live.phase === 'gone') return;
        if (!result.ok) {
          this.refusing = true;
          this.deps.say(`the Tail host would not start a wrapper: ${result.error.sentence}`);
          // A refusal in words started nothing; anything else (a deadline, a lost answer) may have, so the host's word is awaited.
          if (result.error.code === 'refused') this.finish(live, null);
          else this.end(live);
          return;
        }
        if (live.ending) return;
        live.phase = 'running';
        void this.flush(live);
      });
  }

  /**
   * Ends a wrapper at the host and is SURE of it: a wrapper that stays alive holds the server's token and its port, and the next
   * start on that port would fail. A refused kill is repeated, with a pause, until the host takes it, goes away (a host that is
   * not up has exited every wrapper) or the launcher is closed.
   */
  private endAtHost(id: string): void {
    if (this.ending.has(id)) return;
    const attempt = (): void => {
      this.ending.set(id, undefined);
      const peer = this.peer();
      if (peer === undefined || !this.up || this.closed) {
        this.ending.delete(id);
        return;
      }
      void peer.call(this.requestId(id, 'kill'), 'mcp.wrapper.kill', { wrapper: id }).then(result => {
        if (result.ok || !this.up || this.closed) {
          this.ending.delete(id);
          return;
        }
        this.ending.set(id, this.deps.clock.after(MCP_LINK_KILL_RETRY_MS, attempt));
      });
    };
    attempt();
  }

  private send(live: Live, command: McpWrapperCommand): void {
    if (live.phase === 'gone' || live.ending) return;
    // The same rule as at start, held again where the token would actually leave: a host elsewhere never gets one.
    if (
      command.type === 'token' &&
      this.deps.placement !== 'this-machine' &&
      this.deps.ownerAllowsRemoteTokens?.() !== true
    )
      return;
    const size = JSON.stringify(command).length;
    if (live.queue.length >= MCP_TAIL_QUEUE_MAX || live.queued + size > MCP_TAIL_QUEUE_BYTES) {
      this.deps.say(QUEUE_FULL);
      this.end(live);
      return;
    }
    live.queue.push({ command, size });
    live.queued += size;
    if (live.phase === 'running') void this.flush(live);
  }

  /** Writes the waiting commands to the host one at a time, in order; a refusal ends the wrapper (the lane starts a new one). */
  private async flush(live: Live): Promise<void> {
    if (live.sending) return;
    live.sending = true;
    try {
      for (let next = live.queue.shift(); next !== undefined; next = live.queue.shift()) {
        live.queued -= next.size;
        const result = await this.peer()?.call(this.requestId(live.id, 'send'), 'mcp.wrapper.send', {
          wrapper: live.id,
          command: next.command,
        });
        if (live.phase === 'gone') return;
        if (result === undefined || !result.ok) {
          this.deps.say(`the Tail host would not take a wrapper command: ${result?.error.sentence ?? NO_TAIL_HOST}`);
          this.end(live);
          return;
        }
      }
    } finally {
      live.sending = false;
    }
  }

  private kill(live: Live): void {
    this.end(live);
  }

  /**
   * Ends a wrapper on purpose. Its queue (and any token in it) is dropped at once. A wrapper the host was never asked to start is
   * gone now; any other settles when the host says so, when the host goes away, or after {@link MCP_LINK_END_WAIT_MS}.
   */
  private end(live: Live): void {
    if (live.phase === 'gone' || live.ending) return;
    live.queue.length = 0;
    live.queued = 0;
    if (live.phase === 'waiting') {
      this.finish(live, null);
      return;
    }
    live.ending = true;
    // A start the host has not answered yet is told to end the moment it answers (see `begin`).
    if (live.phase === 'running') this.endAtHost(live.id);
    live.cancelEndWait = this.deps.clock.after(MCP_LINK_END_WAIT_MS, () => {
      this.deps.say('the Tail host has not confirmed that a wrapper ended; it is being told again');
      this.finish(live, 'unconfirmed');
    });
  }

  /** The wrapper is gone: its queue (and any token in it) is dropped, and the lane's `exited` settles. */
  private finish(live: Live | undefined, code: number | null | 'unconfirmed'): void {
    if (live === undefined || live.phase === 'gone') return;
    if (code === 'unconfirmed') {
      live.ending = true;
      live.queue.length = 0;
      live.queued = 0;
      live.settle(code);
      return;
    }
    live.phase = 'gone';
    live.cancelEndWait?.();
    live.queue.length = 0;
    live.queued = 0;
    this.live.delete(live.id);
    live.settle(code);
    live.confirm(code);
  }
}

/**
 * WHERE EACH START RUNS, chosen at every start and not once: the Tail host when it is up, today's own launcher (the fallback)
 * otherwise (none, starting, down, parked). A draining host holds replacements back until its exit is confirmed. A wrapper that ended with its host
 * is restarted by the lane's own rule on the fallback at once. A wrapper lives out its life where it was started; nothing is
 * moved. One wrapper per server still holds: the host reports every wrapper started there as exited when it goes away, before
 * the lane's restart can reach the fallback.
 */
export class HostOrSpawnLauncher implements WrapperLauncher {
  constructor(
    private readonly host: LinkWrapperLauncher,
    private readonly fallback: WrapperLauncher,
  ) {}

  start(onEvent: (event: McpWrapperEvent) => void): WrapperProcess {
    if (!this.host.mayFallback)
      throw new Error('The Tail host has not confirmed that its old wrappers ended; it is still draining.');
    return this.host.available ? this.host.start(onEvent) : this.fallback.start(onEvent);
  }
}
