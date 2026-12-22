import type { HostedPort } from '@ferretry/kernel/contract';
import type { McpTailApi, TailWrapperLink } from '../../contract/index.ts';
import type { WrapperLauncher } from '../lib/wrapper/lane.ts';
import type { WrapperClock } from '../lib/wrapper/proxy.ts';
import { HostOrSpawnLauncher, LinkWrapperLauncher } from '../lib/tail/link-wrapper.ts';

/** The Tail host's kind: this machine's own host, the one the daemon launches. A host linked from another machine has a kind of its own and is never reached through this. */
const TAIL_HOST = 'tails';

export interface LinkLauncherDeps {
  /** `kernel.hosted`: with `tail.joins: 'tails'` it answers a peer confined to `mcp.` names. */
  readonly hosted: HostedPort;
  /** The daemon's clock, as the lane holds it: it names this start of the daemon and paces the retry of a kill. */
  readonly clock: WrapperClock;
  /** A line for the daemon's log. */
  readonly say: (line: string) => void;
  /** Where a start runs when the Tail host is not up: the daemon's own spawn launcher. */
  readonly fallback: WrapperLauncher;
}

/** The daemon's way to the host on this machine, or `undefined` when this daemon has no Tail host to run wrappers in. */
export function tailWrapperLink(hosted: HostedPort): TailWrapperLink | undefined {
  const peer = hosted.peer<McpTailApi>(TAIL_HOST);
  if (peer === undefined) return undefined;
  return { peer: () => peer, onState: listener => hosted.onState(TAIL_HOST, listener) };
}

/**
 * The launcher the wrappers are started with: each start runs in this machine's Tail host while it is up and in the fallback
 * otherwise. The host it reaches is this machine's own, so a token may be sent to it. `close` stops listening to the host.
 */
export function chosenWrapperLauncher(deps: LinkLauncherDeps): {
  readonly launcher: WrapperLauncher;
  boot?(): Promise<void>;
  close(): void;
} {
  const link = tailWrapperLink(deps.hosted);
  if (link === undefined) return { launcher: deps.fallback, close: () => undefined };
  const host = new LinkWrapperLauncher({
    link,
    placement: 'this-machine',
    boot: deps.clock.nowMs().toString(36),
    clock: deps.clock,
    say: deps.say,
  });
  return { launcher: new HostOrSpawnLauncher(host, deps.fallback), boot: () => host.boot(), close: () => host.close() };
}
