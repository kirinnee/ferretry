import {
  EMPTY_MCP_WRAPPER_GRANTS,
  type McpWrapperAddress,
  type McpWrapperGrantRecord,
  type McpWrapperGrantsFile,
  type McpWrapperStatus,
} from '../../../contract/index.ts';
import { upstreamDigest } from './digest.ts';
import {
  type LaneBehindReason,
  type LaneGrant,
  WrapperLane,
  type WrapperLauncher,
  type WrapperTokens,
} from './lane.ts';
import type { WrapperClock } from './proxy.ts';

export interface McpWrappersDeps {
  readonly launcher: WrapperLauncher;
  readonly clock: WrapperClock;
  /** Where wrappers listen (`config/mcp-wrappers.yaml`), read at each start. */
  readonly address: () => McpWrapperAddress;
  /** 32 random bytes, base64url. */
  readonly credential: () => string;
  /** The store's view of one sign-in, by the NAME of its access-token secret (and the server it is for). */
  readonly tokens: (access: string, server: string) => WrapperTokens;
  /** The grants or a port changed: the daemon saves them. Never throws. */
  readonly onChange?: () => void;
  /** A server's running ferrets may be behind (a parked wrapper came back, or one moved port). Never throws. */
  readonly onBehind?: (server: string, reason: LaneBehindReason) => void;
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

/** A wrapper the daemon remembered from before it restarted: its server, where it listened and the launches that held it. */
export interface McpWrapperRestore {
  readonly server: string;
  readonly url: string;
  readonly access: string;
  readonly port?: number;
  readonly grants: readonly LaneGrant[];
}

/** One grant, by whom and for what. Digests are not here: nobody outside the lane needs them. */
export interface McpWrapperGrantView {
  readonly server: string;
  readonly ferret: string;
  readonly grantedAt: number;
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
    if (lane === undefined) lane = this.open(request.server, request.url, request.access);
    return await lane.endpoint(request.ferret);
  }

  /**
   * A wrapper from before the daemon restarted, started again on the port it had, holding the launches that still run. A server
   * that already has a wrapper here is left as it is.
   */
  restore(entry: McpWrapperRestore): void {
    if (this.lanes.has(entry.server)) return;
    const lane = this.open(entry.server, entry.url, entry.access, {
      ...(entry.port === undefined ? {} : { port: entry.port }),
      grants: entry.grants,
    });
    lane.warm();
  }

  /** A launch finished: this ferret holds a grant only on the servers it was just given, so its grant on any other ends now. */
  launched(ferret: string, servers: ReadonlySet<string>): void {
    for (const [server, lane] of this.lanes) if (!servers.has(server)) lane.revoke(ferret);
  }

  /** A ferret ended: none of its credentials open anything. */
  revokeFerret(ferret: string): void {
    for (const lane of this.lanes.values()) lane.revoke(ferret);
  }

  /** One launch's grant on one server ends. */
  revokeGrant(server: string, ferret: string): void {
    this.lanes.get(server)?.revoke(ferret);
  }

  /** Every grant that is live now. */
  grants(): readonly McpWrapperGrantView[] {
    return [...this.lanes].flatMap(([server, lane]) =>
      lane.grantList().map(grant => ({ server, ferret: grant.ferret, grantedAt: grant.grantedAt })),
    );
  }

  /** The ferrets that hold a grant on the server, and whether each can no longer reach its wrapper. */
  holders(server: string): ReadonlyMap<string, { readonly moved: boolean }> {
    const held = new Map<string, { readonly moved: boolean }>();
    for (const grant of this.lanes.get(server)?.grantList() ?? [])
      held.set(grant.ferret, { moved: grant.moved === true });
    return held;
  }

  /** The sign-in was refused since a token was last handed over, so a harness may have dropped the server. */
  refused(server: string): boolean {
    return this.lanes.get(server)?.refused === true;
  }

  /** Stops every wrapper that holds no grant (the gateway is off and its last ferret ended): nothing more is started for it. */
  stopIdle(): void {
    for (const [server, lane] of this.lanes)
      if (lane.grantList().length === 0) {
        lane.stop();
        this.lanes.delete(server);
      }
    this.deps.onChange?.();
  }

  /** Gives every parked wrapper whose window has passed its one more start. */
  heal(): void {
    for (const lane of this.lanes.values()) lane.heal();
  }

  /** What the grant file holds now: digests and ports, never a credential, a token or an address. */
  snapshot(): McpWrapperGrantsFile {
    const ports: Record<string, number> = {};
    const grants: McpWrapperGrantRecord[] = [];
    for (const [server, lane] of this.lanes) {
      if (lane.listening !== undefined) ports[server] = lane.listening;
      for (const grant of lane.grantList())
        grants.push({
          server,
          upstreamDigest: upstreamDigest(lane.upstream),
          ferret: grant.ferret,
          grantDigest: grant.digest,
          grantedAt: grant.grantedAt,
          ...(grant.moved === true ? { moved: true } : {}),
        });
    }
    return grants.length === 0 && Object.keys(ports).length === 0
      ? EMPTY_MCP_WRAPPER_GRANTS
      : { format: 1, ports, grants };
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

  private open(
    server: string,
    url: string,
    access: string,
    restored?: { readonly port?: number; readonly grants: readonly LaneGrant[] },
  ): WrapperLane {
    const lane = new WrapperLane({
      upstream: url,
      address: this.deps.address,
      launcher: this.deps.launcher,
      clock: this.deps.clock,
      tokens: this.deps.tokens(access, server),
      credential: this.deps.credential,
      ...(restored === undefined ? {} : { restored }),
      ...(this.deps.onChange === undefined ? {} : { onChange: this.deps.onChange }),
      onBehind: reason => this.deps.onBehind?.(server, reason),
    });
    this.lanes.set(server, lane);
    return lane;
  }
}
