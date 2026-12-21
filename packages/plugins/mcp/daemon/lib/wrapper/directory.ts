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
  readonly attempt?: string;
}

/** A wrapper the daemon remembered from before it restarted: its server, where it listened and the launches that held it. */
export interface McpWrapperRestore {
  readonly server: string;
  readonly url: string;
  readonly access: string;
  readonly port?: number;
  readonly grants: readonly LaneGrant[];
}

/** One grant and its inspected version: the sweep can end that digest without touching a replacement. */
export interface McpWrapperGrantView {
  readonly server: string;
  readonly ferret: string;
  readonly grantedAt: number;
  readonly digest: string;
  readonly launchId?: string;
  readonly attempt?: string;
  readonly upstreamDigest: string;
}

/**
 * Every server's wrapper, one {@link WrapperLane} each, started on first use. A server whose address changed gets a
 * new wrapper (the old one is stopped), and the daemon stopping stops them all.
 */
export class McpWrappers {
  private readonly lanes = new Map<string, WrapperLane>();
  private readonly idleRetiring = new Set<string>();

  constructor(private readonly deps: McpWrappersDeps) {}

  /** The address the ferret calls the server at, or `undefined` when its wrapper is parked or cannot start. */
  async endpoint(request: McpWrapperRequest): Promise<string | undefined> {
    let lane = this.lanes.get(request.server);
    if (lane !== undefined && (lane.upstream !== request.url || this.idleRetiring.has(request.server))) {
      if (!(await lane.retire())) return undefined;
      // Another caller may have completed this same retirement while we waited.
      if (this.lanes.get(request.server) !== lane) return await this.endpoint(request);
      this.idleRetiring.delete(request.server);
      lane = undefined;
    }
    if (lane === undefined) lane = this.open(request.server, request.url, request.access);
    return await lane.endpoint(request.ferret, request.attempt);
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

  /** The launch really committed: only that attempt's grants survive, including servers omitted by the new launch. */
  commit(ferret: string, attempt: string, launchId: string, servers?: ReadonlySet<string>): void {
    for (const [server, lane] of this.lanes) {
      if (servers !== undefined && !servers.has(server)) lane.revoke(ferret);
      else lane.commit(ferret, attempt, launchId);
    }
  }

  /** A ferret ended: none of its credentials open anything. */
  revokeFerret(ferret: string): void {
    for (const lane of this.lanes.values()) lane.revoke(ferret);
  }

  /** One launch's grant on one server ends. */
  revokeGrant(server: string, ferret: string, digest?: string, version?: Pick<LaneGrant, 'launchId'>): void {
    this.lanes.get(server)?.revoke(ferret, digest, version);
  }

  /** Every grant that is live now. */
  grants(): readonly McpWrapperGrantView[] {
    return [...this.lanes].flatMap(([server, lane]) =>
      lane
        .grantList()
        .filter(grant => !grant.moved)
        .map(grant => ({
          server,
          ferret: grant.ferret,
          grantedAt: grant.grantedAt,
          digest: grant.digest,
          upstreamDigest: upstreamDigest(lane.upstream),
          ...(grant.launchId === undefined ? {} : { launchId: grant.launchId }),
          ...(grant.attempt === undefined ? {} : { attempt: grant.attempt }),
        })),
    );
  }

  /** The ferrets that hold a grant on the server, and whether each can no longer reach its wrapper. */
  holders(
    server: string,
    launches?: ReadonlyMap<string, string>,
  ): ReadonlyMap<string, { readonly moved: boolean; readonly refused?: boolean }> {
    const held = new Map<string, { readonly moved: boolean; readonly refused?: boolean }>();
    for (const grant of this.lanes.get(server)?.grantList() ?? []) {
      if (grant.launchId === undefined || (launches !== undefined && launches.get(grant.ferret) !== grant.launchId))
        continue;
      const previous = held.get(grant.ferret);
      held.set(grant.ferret, {
        moved: previous?.moved === true || grant.moved === true,
        ...(grant.refused === true || previous?.refused === true ? { refused: true } : {}),
      });
    }
    return held;
  }

  /** Evidence is retained across token handover; publication acknowledges only the digests it inspected. */
  behindGrants(server: string): ReadonlySet<string> {
    return new Set(
      (this.lanes.get(server)?.grantList() ?? [])
        .filter(grant => grant.moved || grant.refused)
        .map(grant => grant.digest),
    );
  }

  acknowledged(server: string, digests: ReadonlySet<string>, ferrets: ReadonlySet<string>): void {
    this.lanes.get(server)?.acknowledged(digests, ferrets);
  }

  /** The sign-in was refused since a token was last handed over, so a harness may have dropped the server. */
  refused(server: string): boolean {
    return this.lanes.get(server)?.refused === true;
  }

  /** Stops every wrapper that holds no grant (the gateway is off and its last ferret ended): nothing more is started for it. */
  async stopIdle(): Promise<void> {
    for (const [server, lane] of this.lanes)
      if (lane.grantList().length === 0) {
        this.idleRetiring.add(server);
        if ((await lane.retire()) && this.lanes.get(server) === lane) {
          this.lanes.delete(server);
          this.idleRetiring.delete(server);
        }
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
        if (grant.launchId !== undefined)
          grants.push({
            server,
            upstreamDigest: upstreamDigest(lane.upstream),
            ferret: grant.ferret,
            launchId: grant.launchId,
            grantDigest: grant.digest,
            grantedAt: grant.grantedAt,
            ...(grant.moved === true ? { moved: true } : {}),
            ...(grant.refused === true ? { refused: true } : {}),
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
    this.idleRetiring.clear();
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
