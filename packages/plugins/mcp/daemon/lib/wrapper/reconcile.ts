import type { McpWrapperGrantsFile } from '../../../contract/index.ts';
import type { McpWrapperRestore } from './directory.ts';
import { upstreamDigest } from './digest.ts';

export interface ReconcileInput {
  /** What the daemon saved before it stopped. */
  readonly file: McpWrapperGrantsFile;
  /** The ferrets that are running now. */
  readonly running: ReadonlySet<string>;
  /** Confirmed current launch identities and the server bindings read for them. Missing proof restores nothing. */
  readonly launches: ReadonlyMap<string, string>;
  readonly bound: ReadonlyMap<string, ReadonlySet<string>>;
  /** The server as configured now (its address and the name of its access secret), or `undefined` when it is no longer one. */
  readonly resolve: (server: string) => { readonly url: string; readonly access: string } | undefined;
}

/**
 * WHAT A DAEMON THAT RESTARTED STARTS AGAIN: the wrappers that still have a running ferret behind them, each on the port it had,
 * holding that ferret's launch. A grant of a ferret that is not running, or one for a server that is gone or now answers at another
 * address, is dropped: it is not given back. A server nobody holds a grant on is not started (the first launch that needs it does).
 */
export function reconcile(input: ReconcileInput): readonly McpWrapperRestore[] {
  const servers = new Map<string, McpWrapperRestore>();
  for (const grant of input.file.grants) {
    if (!input.running.has(grant.ferret)) continue;
    if (
      grant.launchId === undefined ||
      input.launches.get(grant.ferret) !== grant.launchId ||
      input.bound.get(grant.ferret)?.has(grant.server) !== true
    )
      continue;
    const server = input.resolve(grant.server);
    if (server === undefined || upstreamDigest(server.url) !== grant.upstreamDigest) continue;
    const held = servers.get(grant.server);
    const entry = {
      ferret: grant.ferret,
      digest: grant.grantDigest,
      grantedAt: grant.grantedAt,
      launchId: grant.launchId,
      ...(grant.moved === true ? { moved: true } : {}),
      ...(grant.refused === true ? { refused: true } : {}),
    };
    const port = input.file.ports[grant.server];
    servers.set(grant.server, {
      server: grant.server,
      url: server.url,
      access: server.access,
      ...(port === undefined ? {} : { port }),
      grants: [...(held?.grants ?? []).filter(other => other.ferret !== grant.ferret), entry],
    });
  }
  return [...servers.values()];
}
