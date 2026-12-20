/**
 * A REVOKE NOBODY HEARD (FT-24 part a). Gate publishes `gate.host-revoked` once, but an event can be missed: the daemon may
 * stop between the revoke and the delivery. So, once the records are loaded, every machine a record names is checked against
 * the hosts Gate knows NOW (ids only), and one it does not know is treated as revoked.
 *
 * A Gate that cannot answer is not a reason to revoke anything: nothing is done and the line says so. A host id is only ever
 * compared, never trusted as a name.
 */
import type { TailHostId } from '../../../contract/index.ts';

export interface KnownHostsDeps {
  /** Every machine some record names. */
  readonly machines: () => readonly TailHostId[];
  /** The host ids Gate knows now, or nothing when it cannot say (`GateApi.knownHosts`; absent on a Gate that has none). */
  readonly known: () => Promise<readonly string[] | undefined> | undefined;
  readonly revoked: (host: TailHostId) => Promise<void>;
  readonly say: (line: string) => void;
}

/** Settles the machines named by a record that Gate no longer knows; answers the ones it settled. */
export async function settleUnknownHosts(deps: KnownHostsDeps): Promise<readonly TailHostId[]> {
  const named = [...new Set(deps.machines())];
  if (named.length === 0) return [];
  const known = await Promise.resolve(deps.known()).catch(() => undefined);
  if (known === undefined) {
    deps.say(
      'remote: Gate could not say which linked hosts it knows, so no ferret was settled as being on a revoked host',
    );
    return [];
  }
  const gone = named.filter(host => !known.includes(host));
  for (const host of gone) await deps.revoked(host);
  return gone;
}
