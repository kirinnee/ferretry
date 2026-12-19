/**
 * WHICH READS MAY BE HELD ON THIS DEVICE (the one rule; `docs/security/held-reads.md` says why).
 *
 * A route is held in the device's sealed store only when ALL of these are true:
 *
 * 1. its manifest entry says `keep: true` (opt-in, audited, one route at a time: absent, the read lives in memory for
 *    the page alone);
 * 2. it is a `GET` (a read; nothing that acts, nothing a person types into);
 * 3. it is not `noStore` (the manifest says that answer "may carry credentials, working-tree bytes, or a live feed whose
 *    value is freshness": a route that wants to be both must drop `noStore` and write the at-rest reason beside `keep`);
 * 4. its first path segment is not one of {@link NEVER_HELD}: the families that carry or gate a secret, a pairing, a
 *    sign-in, a credential, a grant or live screen/terminal content. This list is a second lock, not the first: a
 *    manifest author who marks one of these `keep: true` gets nothing held, and a test names each prefix.
 */

import { parseRouteKey } from '@ferretry/kernel/contract';
import type { HeldStore } from '@ferretry/kernel/manifest';
import type { SurfaceEntry } from '../surfaces/registry.ts';

/** First path segments (after `/v1/`) whose reads are never written to disk, whatever a manifest says. */
export const NEVER_HELD: readonly string[] = [
  'secrets',
  'pair',
  'pairing',
  'passkeys',
  'unlock',
  'auth',
  'logins',
  'accounts',
  'git-accounts',
  'grants',
  'input-requests',
  'phone-approvals',
  'security',
  'audit',
  'push',
  'tunnel',
  'connector',
  'vault',
  'config',
  'mcp',
  'terminals',
  'shells',
  'browser',
];

/** Whether a route that asks to be kept may be: the rule above, from the key and the two manifest flags. */
export function mayKeep(route: { readonly key: string; readonly keep?: true; readonly noStore?: boolean }): boolean {
  if (route.keep !== true || route.noStore === true) return false;
  let parsed: { readonly method: string; readonly path: string };
  try {
    parsed = parseRouteKey(route.key);
  } catch {
    return false;
  }
  if (parsed.method !== 'GET') return false;
  const segments = parsed.path.split('/').filter(segment => segment !== '');
  // `/v1/<family>/...`: the family is what the prefix list names. A path that is not under `/v1` is not held.
  return segments[0] === 'v1' && segments[1] !== undefined && !NEVER_HELD.includes(segments[1]);
}

/** The route keys, across every compiled manifest, a client may hold in the device store. */
export function keptRoutes(surfaces: readonly SurfaceEntry[]): ReadonlySet<string> {
  const kept = new Set<string>();
  for (const entry of surfaces)
    for (const route of entry.manifest.actions?.routes ?? []) if (mayKeep(route)) kept.add(route.key);
  return kept;
}

/** The route a held-read key names: the first element of the key a read is filed under (`["GET /v1/…", params, …]`). */
function routeOfReadKey(key: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What a package is handed in place of the device store: the same store, but a `get`, `put` or `drop` of a read whose
 * route is not in `kept` is refused (nothing is read, nothing written; a `get` answers nothing). The rule is therefore
 * enforced at the one door a package can reach, not left to the package to ask `keeps()` first. A package cannot wipe the
 * daemon's store: the shell does that, through the store itself.
 */
export function guardedHeldStore(store: HeldStore, kept: ReadonlySet<string>): HeldStore {
  const allowed = (key: string): boolean => {
    const route = routeOfReadKey(key);
    return route !== undefined && kept.has(route);
  };
  return {
    get: key => (allowed(key) ? store.get(key) : Promise.resolve(undefined)),
    put: (key, held) => (allowed(key) ? store.put(key, held) : Promise.resolve()),
    drop: key => (allowed(key) ? store.drop(key) : Promise.resolve()),
    wipe: () => Promise.resolve(),
  };
}
