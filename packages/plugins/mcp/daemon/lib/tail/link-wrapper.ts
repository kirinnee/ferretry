import type { BusPeer, BusRequestId, ProcessState } from '@ferretry/kernel/contract/bus';
import {
  type McpTailApi,
  McpTailEventSchema,
  McpTailExitSchema,
  type McpWrapperCommand,
  type McpWrapperEvent,
  type TailWrapperLink,
} from '../../../contract/index.ts';
import type { WrapperLauncher, WrapperProcess } from '../wrapper/lane.ts';

/** The most commands one wrapper may have waiting for the host (the start not answered yet, or an earlier send in flight). */
export const MCP_LINK_QUEUE_MAX = 32;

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
  /** Names this start of the daemon, so a wrapper name and a request id are never reused across daemon restarts. */
  readonly boot: string;
  /** A line for the daemon's log. Never carries a command. */
  readonly say: (line: string) => void;
}

type Phase = 'waiting' | 'starting' | 'running' | 'gone';

interface Live {
  readonly id: string;
  readonly onEvent: (event: McpWrapperEvent) => void;
  readonly settle: (code: number | null) => void;
  phase: Phase;
  sending: boolean;
  /** Commands in order. A `token` sits here only until it is written to the host, and is dropped with the wrapper. */
  readonly queue: McpWrapperCommand[];
}

/**
 * THE WRAPPER LAUNCHER OVER THE TAIL HOST'S LINK (FT-22): it implements the lane's own {@link WrapperLauncher} with the wrapper
 * running in the host instead of as the daemon's child. The lane's interface and the wrapper's own commands and events are
 * unchanged; only where the process lives moves.
 *
 *   - A start the host cannot take is a crash like any other, so the lane's own restart rule applies; there is no second one.
 *     While the link is down a start waits (the lane's ten-second ready timeout ends it); it begins when the link is up.
 *   - A host that goes away means every wrapper started there has exited: each one's `exited` settles at once.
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
  private count = 0;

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
    let settle!: (code: number | null) => void;
    const exited = new Promise<number | null>(resolve => {
      settle = resolve;
    });
    const live: Live = {
      id,
      onEvent,
      settle,
      phase: 'waiting',
      sending: false,
      queue: [],
    };
    this.live.set(id, live);
    if (this.up) this.begin(live);
    return {
      send: command => this.send(live, command),
      kill: () => this.kill(live),
      exited,
    };
  }

  /** Whether a start now would run in the host: there is one and it is up. Asked at EVERY start by {@link HostOrSpawnLauncher}. */
  get available(): boolean {
    return this.up && this.deps.link.peer() !== undefined;
  }

  /** The daemon is stopping: nothing is heard from the host any more. The wrappers themselves are ended by `kill`. */
  close(): void {
    for (const cancel of this.cancels.splice(0)) cancel();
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

  /** The host's state moved: when it is up, waiting wrappers begin; when it is not, every wrapper started there has exited. */
  private moved(state: ProcessState): void {
    this.up = state === 'up';
    for (const live of [...this.live.values()]) {
      if (this.up) {
        if (live.phase === 'waiting') this.begin(live);
      } else if (live.phase !== 'waiting') this.finish(live, null);
    }
  }

  private begin(live: Live): void {
    live.phase = 'starting';
    void this.peer()
      ?.call(this.requestId(live.id, 'start'), 'mcp.wrapper.start', { wrapper: live.id })
      .then(result => {
        if (live.phase === 'gone') {
          // Ended while the start was in flight: the host may now hold a wrapper nobody wants.
          if (result.ok) this.tell(live, 'kill');
          return;
        }
        if (!result.ok) {
          this.deps.say(`the Tail host would not start a wrapper: ${result.error.sentence}`);
          this.finish(live, null);
          return;
        }
        live.phase = 'running';
        void this.flush(live);
      });
  }

  private tell(live: Live, what: 'kill'): void {
    void this.peer()?.call(this.requestId(live.id, what), 'mcp.wrapper.kill', { wrapper: live.id });
  }

  private send(live: Live, command: McpWrapperCommand): void {
    if (live.phase === 'gone') return;
    // The same rule as at start, held again where the token would actually leave: a host elsewhere never gets one.
    if (
      command.type === 'token' &&
      this.deps.placement !== 'this-machine' &&
      this.deps.ownerAllowsRemoteTokens?.() !== true
    )
      return;
    if (live.queue.length >= MCP_LINK_QUEUE_MAX) {
      this.deps.say(QUEUE_FULL);
      this.kill(live);
      return;
    }
    live.queue.push(command);
    if (live.phase === 'running') void this.flush(live);
  }

  /** Writes the waiting commands to the host one at a time, in order; a refusal ends the wrapper (the lane starts a new one). */
  private async flush(live: Live): Promise<void> {
    if (live.sending) return;
    live.sending = true;
    try {
      for (let command = live.queue.shift(); command !== undefined; command = live.queue.shift()) {
        const result = await this.peer()?.call(this.requestId(live.id, 'send'), 'mcp.wrapper.send', {
          wrapper: live.id,
          command,
        });
        if (live.phase === 'gone') return;
        if (result === undefined || !result.ok) {
          this.deps.say(`the Tail host would not take a wrapper command: ${result?.error.sentence ?? NO_TAIL_HOST}`);
          this.tell(live, 'kill');
          this.finish(live, null);
          return;
        }
      }
    } finally {
      live.sending = false;
    }
  }

  private kill(live: Live): void {
    if (live.phase === 'gone') return;
    // A start the host has not answered yet is told to end the moment it answers (see `begin`); the lane is not kept waiting.
    if (live.phase === 'running') this.tell(live, 'kill');
    this.finish(live, null);
  }

  /** The wrapper is gone: its queue (and any token in it) is dropped, and the lane's `exited` settles. */
  private finish(live: Live | undefined, code: number | null): void {
    if (live === undefined || live.phase === 'gone') return;
    live.phase = 'gone';
    live.queue.length = 0;
    this.live.delete(live.id);
    live.settle(code);
  }
}

/**
 * WHERE EACH START RUNS, chosen at every start and not once: the Tail host when it is up, today's own launcher (the fallback)
 * otherwise (none, starting, down, parked). A broken host therefore never takes MCP away, and a wrapper that ended with its host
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
    return this.host.available ? this.host.start(onEvent) : this.fallback.start(onEvent);
  }
}
