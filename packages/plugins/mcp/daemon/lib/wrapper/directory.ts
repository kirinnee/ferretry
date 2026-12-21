import type { McpWrapperAddress, McpWrapperStatus } from '../../../contract/index.ts';
import { WrapperLane, type WrapperLauncher, type WrapperTokens } from './lane.ts';
import type { WrapperClock } from './proxy.ts';

export interface McpWrappersDeps {
  readonly launcher: WrapperLauncher;
  readonly clock: WrapperClock;
  /** Where wrappers listen (`config/mcp-wrappers.yaml`), read at each start. */
  readonly address: () => McpWrapperAddress;
  /** 32 random bytes, base64url. */
  readonly credential: () => string;
  /** The store's view of one sign-in, by the NAME of its access-token secret. */
  readonly tokens: (access: string) => WrapperTokens;
}

/** What a launch asks for: the address one ferret calls one signed-in server at. */
export interface McpWrapperRequest {
  /** The server's name, which is also its sign-in's component. */
  readonly server: string;
  /** The server's own address: what the wrapper proxies to. */
  readonly url: string;
  /** The NAME of the secret that holds the server's access token (never its value). */
  readonly access: string;
  readonly ferret: string;
}

/**
 * Every server's wrapper, one {@link WrapperLane} each, started on first use. A server whose address changed gets a
 * new wrapper (the old one is stopped), and the daemon stopping stops them all.
 */
export class McpWrappers {
  private readonly lanes = new Map<string, WrapperLane>();

  constructor(private readonly deps: McpWrappersDeps) {}

  /** The address the ferret calls the server at, or `undefined` when its wrapper is parked or cannot start. */
  async endpoint(request: McpWrapperRequest): Promise<string | undefined> {
    let lane = this.lanes.get(request.server);
    if (lane !== undefined && lane.upstream !== request.url) {
      lane.stop();
      lane = undefined;
    }
    if (lane === undefined) {
      lane = new WrapperLane({
        upstream: request.url,
        address: this.deps.address,
        launcher: this.deps.launcher,
        clock: this.deps.clock,
        tokens: this.deps.tokens(request.access),
        credential: this.deps.credential,
      });
      this.lanes.set(request.server, lane);
    }
    return await lane.endpoint(request.ferret);
  }

  /** A ferret ended: none of its credentials open anything. */
  revokeFerret(ferret: string): void {
    for (const lane of this.lanes.values()) lane.revoke(ferret);
  }

  /** What the server's row says, or `undefined` when no wrapper was ever started for it. */
  status(server: string): McpWrapperStatus | undefined {
    return this.lanes.get(server)?.status();
  }

  /** A sign-in was finished or ended: a parked wrapper may try again and a running one is given the store's answer. */
  async signInChanged(server: string): Promise<void> {
    await this.lanes.get(server)?.changed();
  }

  /**
   * A sign-in ENDED: the server's wrapper is ended (not told) and a new one started without a token. `false`: the old wrapper could
   * not be confirmed gone in time; it keeps being ended.
   */
  async signedOut(server: string): Promise<boolean> {
    return (await this.lanes.get(server)?.signedOut()) ?? true;
  }

  stopAll(): void {
    for (const lane of this.lanes.values()) lane.stop();
    this.lanes.clear();
  }
}
