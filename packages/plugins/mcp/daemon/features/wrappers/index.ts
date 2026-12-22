import type { KernelPorts } from '@ferretry/kernel/contract';
import { mintedValueOf, type SecretName } from '@ferretry/core-vault/contract';
import { milliseconds } from '@ferretry/std';
import {
  MCP_WRAPPER_CONFIG,
  MCP_WRAPPER_SWEEP_MS,
  McpFerretsBehind,
  McpSignInChanged,
  McpWrapperAddressSchema,
  type McpOAuthSignedOut,
} from '../../../contract/index.ts';
import { chosenWrapperLauncher } from '../../adapters/link-launcher.ts';
import { SpawnWrapperLauncher, wrapperCommand } from '../../adapters/wrapper-process.ts';
import { StateGrantStore } from '../../adapters/wrapper-grants-store.ts';
import { ferretsBehind } from '../../lib/wrapper/behind.ts';
import { McpWrappers } from '../../lib/wrapper/directory.ts';
import type { WrapperLauncher } from '../../lib/wrapper/lane.ts';
import { GrantLedger } from '../../lib/wrapper/ledger.ts';
import { WrapperLaunches, type WrapperLaunch } from '../../lib/wrapper/launch.ts';
import { upstreamDigest } from '../../lib/wrapper/digest.ts';
import { reconcile } from '../../lib/wrapper/reconcile.ts';
import { grantsToEnd } from '../../lib/wrapper/sweep.ts';
import type { McpLaunchSubject, McpLaunchWrappers } from '../../lib/launch-parts.ts';
import type { McpOAuthService } from '../../lib/oauth/service.ts';

/** What a sign-out says when the server's old wrapper could not be confirmed ended in time: it was signed out here, and the wrapper keeps being ended. */
const WRAPPER_NOT_ENDED =
  'The sign-in is removed, but the server’s old wrapper could not be confirmed ended yet. Ferretry keeps ending it.';

export interface WrappersFeatureDeps {
  readonly kernel: Pick<
    KernelPorts,
    'clock' | 'hosted' | 'log' | 'spawn' | 'config' | 'lifecycle' | 'events' | 'state' | 'jobs'
  >;
  readonly oauth: Pick<McpOAuthService, 'renewAhead' | 'signInRequired' | 'accessExpiry'>;
  readonly vault: Parameters<typeof mintedValueOf>[0];
  /** The daemon's own executable, which the fallback launcher starts a wrapper from. */
  readonly execPath: string;
  /** Whether new launches use the gateway. Running grants keep their own authority. */
  readonly enabled: () => boolean;
  /** Where wrappers run instead of the Tail host and the daemon's own spawn (a test's fake). Absent in the daemon. */
  readonly launcher?: WrapperLauncher;
  /** 32 random bytes, base64url. */
  readonly credential: () => string;
}

/** What the grants are checked against: which ferrets run, what their launch would carry, and what each server is configured as. */
export interface WrappersKeep {
  /** The ferrets that are not stopped. A ferret with no `subject` (another machine's) is kept while it runs and never checked against a launch. */
  running(): Promise<readonly WrapperLaunch[]>;
  /** The servers (by wrapper name) a launch for this ferret would be given a wrapper address for now. */
  wrappedBy(subject: McpLaunchSubject): Promise<ReadonlySet<string> | undefined>;
  /** The server as it is configured now: its address and the name of its access secret. */
  resolve(server: string): Promise<{ readonly url: string; readonly access: string } | undefined>;
}

export interface WrappersFeature {
  readonly wrappers: McpWrappers;
  readonly launch: McpLaunchWrappers;
  committed(ferret: string): Promise<void>;
  ferretChanged(payload: unknown): Promise<void>;
  /** Says what the grants are checked against. Until it is called the sweep and the boot reconcile do nothing. */
  keep(keep: WrappersKeep): void;
  /** Restores the wrappers that still have a running ferret behind them (once, before the daemon listens). */
  boot(): Promise<void>;
  /** A sign-in was FINISHED (not renewed): as {@link signInChanged}, and ferrets that now lack the server are named in `McpFerretsBehind`. */
  signInFinished(component: string): void;
  /** A sign-in was finished or renewed: tell the sign-in subscribers, and give a parked or running wrapper the store's answer. */
  signInChanged(component: string): void;
  /**
   * A sign-in ENDED (`out` is the sign-in service's answer): its wrapper is ended, not told, and waited for, so "signed out" is not
   * said while a wrapper may still hold the token. An end that could not be confirmed in time says so on the answer.
   */
  signedOut(component: string, out: McpOAuthSignedOut): Promise<McpOAuthSignedOut>;
}

/**
 * THE WRAPPERS: one child per signed-in remote server, holding its token. The daemon is the source of truth: a wrapper is handed the
 * token the Vault holds (read back through the one getter this plugin has, for a secret it minted) over its control channel, and asks
 * here to renew it. Each start runs in this machine's Tail host while it is up and in the daemon otherwise (FT-22).
 */
export function wrappersFeature(deps: WrappersFeatureDeps): WrappersFeature {
  const { kernel, oauth, vault } = deps;
  const clock = {
    nowMs: () => kernel.clock.nowMs(),
    after: (delayMs: number, fn: () => void) => kernel.clock.after(milliseconds(delayMs), fn),
  };
  const tailHost =
    deps.launcher === undefined
      ? chosenWrapperLauncher({
          hosted: kernel.hosted,
          clock,
          say: line => kernel.log.warn(line),
          fallback: new SpawnWrapperLauncher(kernel.spawn, wrapperCommand(deps.execPath)),
        })
      : { launcher: deps.launcher, boot: async () => undefined, close: () => undefined };
  const ledger = new GrantLedger({
    store: new StateGrantStore(kernel.state),
    snapshot: () => wrappers.snapshot(),
    say: line => kernel.log.warn(line),
  });
  let keeping: WrappersKeep | undefined;
  const launches = new WrapperLaunches();
  const pendingBehind = new Map<string, { readonly reason: 'signed-in' | 'unparked' | 'moved' }>();
  const boundOf = async (
    running: readonly { readonly id: string; readonly subject?: McpLaunchSubject }[],
  ): Promise<Map<string, ReadonlySet<string>>> => {
    const bound = new Map<string, ReadonlySet<string>>();
    await Promise.all(
      running.map(async ferret => {
        if (ferret.subject === undefined || keeping === undefined) return;
        // A launch that cannot be read this time says nothing about its grants: the next sweep asks again.
        const wrapped = await keeping.wrappedBy(ferret.subject).catch(() => undefined);
        if (wrapped !== undefined) bound.set(ferret.id, wrapped);
      }),
    );
    return bound;
  };
  const announce = async (server: string, reason: 'signed-in' | 'unparked' | 'moved'): Promise<void> => {
    const notice = { reason };
    pendingBehind.set(server, notice);
    if (keeping === undefined) return;
    const evidence = wrappers.behindGrants(server);
    const running = await keeping.running();
    const bound = await boundOf(running);
    // The names are decided on a read that is still true when the event goes out: read the launches again after the awaited
    // bindings and name only ferrets whose launch did not change meanwhile. Nothing below awaits before the publish.
    const current = await keeping.running();
    const before = new Map(running.map(ferret => [ferret.id, ferret.launchId] as const));
    const unchanged = (ferret: WrapperLaunch): boolean => before.get(ferret.id) === ferret.launchId;
    // A ferret with a subject but no launch yet is still starting: its grant has no launch id, so it is not named now. The
    // commit announces again and the sweep keeps the server pending until then.
    const proved = current.filter(
      ferret => ferret.launchId !== undefined && ferret.subject !== undefined && unchanged(ferret),
    );
    const ferrets = ferretsBehind({
      running: proved.map(ferret => ferret.id),
      bound,
      server,
      holders: wrappers.holders(
        server,
        new Map(
          proved.flatMap(ferret => (ferret.launchId === undefined ? [] : [[ferret.id, ferret.launchId] as const])),
        ),
      ),
    });
    if (ferrets.length > 0) {
      for (let offset = 0; offset < ferrets.length; offset += 1024)
        kernel.events.publish(McpFerretsBehind, { server, reason, ferrets: ferrets.slice(offset, offset + 1024) });
      wrappers.acknowledged(server, evidence, new Set(ferrets));
    }
    // The server stays pending while a launch is in flux: a ferret whose launch changed during the reads, or one with a
    // prepared launch not yet committed (bounded by MCP_WRAPPER_ATTEMPT_MAX_MS). A ferret that has NO launch id and NO
    // prepared launch (no runner handle or no launch record, see runningWrapperLaunches) cannot be proved ever, so it
    // never keeps a server pending: otherwise every 30 s sweep would announce it for ever.
    const attempts = launches.active(kernel.clock.nowMs());
    if (
      pendingBehind.get(server) === notice &&
      wrappers.behindGrants(server).size === 0 &&
      current.every(
        ferret =>
          ferret.subject === undefined || (bound.has(ferret.id) && unchanged(ferret) && !attempts.has(ferret.id)),
      )
    )
      pendingBehind.delete(server);
  };
  const sweep = async (): Promise<void> => {
    if (keeping === undefined) return;
    // Capture candidates before ANY await: even running() may return a stale launch after a replacement commits.
    const grants = wrappers.grants();
    wrappers.heal();
    const running = await keeping.running();
    // The durable receipt is the authority even if the commit hook was missed. Promotion changes the captured version.
    const affected = new Set(running.flatMap(current => promote(current)));
    // Promote BEFORE announcing: a ferret whose commit hook missed its read already holds the server, and only its promotion
    // shows that. Announcing first named it, and nothing ever takes a name back.
    for (const [server, notice] of [...pendingBehind]) await announce(server, notice.reason).catch(() => undefined);
    const attempts = launches.active(kernel.clock.nowMs());
    const held = new Set(grants.map(grant => grant.ferret));
    const upstreams = new Map<string, string | undefined>();
    for (const server of new Set(grants.map(grant => grant.server))) {
      const found = await keeping.resolve(server).then(
        value => ({ value }),
        () => undefined,
      );
      if (found !== undefined)
        upstreams.set(server, found.value === undefined ? undefined : upstreamDigest(found.value.url));
    }
    for (const ended of grantsToEnd({
      grants,
      now: kernel.clock.nowMs(),
      running: new Set(running.map(ferret => ferret.id)),
      bound: await boundOf(running.filter(ferret => held.has(ferret.id))),
      upstreams,
      attempts,
      launches: new Map(
        running.flatMap(ferret => (ferret.launchId === undefined ? [] : [[ferret.id, ferret.launchId] as const])),
      ),
    }))
      wrappers.revokeGrant(ended.server, ended.ferret, ended.digest, ended);
    await ledger.settled();
    for (const server of affected) await announce(server, 'moved');
    if (!deps.enabled()) await wrappers.stopIdle();
  };
  const promote = (current: WrapperLaunch): readonly string[] => {
    const committed = launches.commit(current);
    if (committed === undefined) return [];
    const affected = wrappers
      .grants()
      .filter(grant => grant.ferret === current.id)
      .map(grant => grant.server);
    wrappers.commit(current.id, committed.attempt, committed.launchId, committed.servers);
    return affected;
  };
  const wrappers = new McpWrappers({
    onChange: () => ledger.changed(),
    onBehind: (server, reason) => void announce(server, reason).catch(() => undefined),
    launcher: tailHost.launcher,
    clock,
    address: () => kernel.config.file(MCP_WRAPPER_CONFIG) ?? McpWrapperAddressSchema.parse({}),
    credential: deps.credential,
    tokens: access => ({
      renew: async () => await oauth.renewAhead(access as SecretName),
      current: async () => {
        const name = access as SecretName;
        const needs = await oauth.signInRequired(name);
        const token = needs === undefined ? (await mintedValueOf(vault)?.mintedValue(name))?.trim() : undefined;
        if (token === undefined || token === '')
          return {
            unavailable: 'The sign-in to this server can no longer be renewed. Sign in to it again in Ferretry.',
          };
        const expiresAt = await oauth.accessExpiry(name);
        return { token, ...(expiresAt === undefined ? {} : { expiresAt }) };
      },
    }),
  });
  kernel.jobs.add({
    id: 'mcp-wrapper-sweep',
    schedule: { every: milliseconds(MCP_WRAPPER_SWEEP_MS) },
    run: async () => sweep(),
  });
  kernel.lifecycle.onStop(() => {
    ledger.stop();
    wrappers.stopAll();
    tailHost.close();
  });
  return {
    wrappers,
    ferretChanged: async payload => {
      const { ferret, state, gone } = payload as { ferret: string; state?: string; gone?: true };
      if (gone === true) {
        launches.abandon(ferret);
        wrappers.revokeFerret(ferret);
      } else if (state === 'stopped') {
        const grants = wrappers.grants().filter(grant => grant.ferret === ferret);
        const current = (await keeping?.running())?.find(launch => launch.id === ferret)?.launchId;
        const attempt = launches.active(kernel.clock.nowMs()).get(ferret);
        for (const grant of grants) {
          if (grant.launchId === undefined && grant.attempt !== undefined && grant.attempt === attempt) continue;
          if (current !== undefined && grant.launchId === current) continue;
          wrappers.revokeGrant(grant.server, ferret, grant.digest, grant);
        }
      }
    },
    launch: {
      preparing: async subject => {
        const previous = (await keeping?.running())?.find(ferret => ferret.id === subject.ferret)?.launchId;
        return launches.prepare(subject, previous, kernel.clock.nowMs());
      },
      endpoint: request => wrappers.endpoint(request),
      launched: (ferret, servers, attempt) => {
        if (attempt !== undefined) launches.prepared(ferret, attempt, servers);
      },
    },
    committed: async ferret => {
      const current = (await keeping?.running())?.find(launch => launch.id === ferret);
      if (current === undefined) return;
      const affected = new Set(promote(current));
      await ledger.settled();
      for (const server of affected) await announce(server, 'moved');
    },
    keep: next => {
      keeping = next;
    },
    boot: async () => {
      await tailHost.boot?.();
      if (keeping === undefined) return;
      const file = await ledger.load();
      const running = await keeping.running().catch(() => undefined);
      if (running === undefined) {
        kernel.log.warn('the running ferrets could not be listed, so no wrapper grant was restored');
        return;
      }
      const resolved = new Map<string, { readonly url: string; readonly access: string }>();
      for (const server of new Set(file.grants.map(grant => grant.server))) {
        const found = await keeping.resolve(server).catch(() => undefined);
        if (found !== undefined) resolved.set(server, found);
      }
      const bound = await boundOf(running);
      for (const entry of reconcile({
        file,
        running: new Set(running.map(ferret => ferret.id)),
        launches: new Map(
          running.flatMap(ferret => (ferret.launchId === undefined ? [] : [[ferret.id, ferret.launchId] as const])),
        ),
        bound,
        resolve: server => resolved.get(server),
      }))
        wrappers.restore(entry);
      ledger.changed();
      // A daemon may have ended between preparation and the launch's durable commit. Pending credentials are not restored;
      // every running launch that now lacks its server is named, so Warden can list it.
      for (const server of new Set([...bound.values()].flatMap(servers => [...servers])))
        await announce(server, 'moved');
    },
    signInFinished: component => {
      kernel.events.publish(McpSignInChanged, { component });
      void wrappers
        .signInChanged(component)
        .catch(() => undefined)
        .then(() => announce(component, 'signed-in'))
        .catch(() => undefined);
    },
    signInChanged: component => {
      kernel.events.publish(McpSignInChanged, { component });
      void wrappers.signInChanged(component).catch(() => undefined);
    },
    signedOut: async (component, out) => {
      kernel.events.publish(McpSignInChanged, { component });
      const ended = await wrappers.signedOut(component).catch(() => false);
      await ledger.settled();
      return ended ? out : { ...out, note: WRAPPER_NOT_ENDED };
    },
  };
}
