import { composeFeatures } from '@ferretry/kernel/manifest';
import type { ComposedLogins, LoginsContext, LoginsContribution, LoginsFeature, SharedLoginsApi } from './types.ts';

/** Adds `section` to `into`; a key two features both serve is a wiring fault, named with both (as the kernel kit does). */
function merge<T>(
  kind: string,
  into: Record<string, T>,
  owners: Map<string, string>,
  feature: string,
  section: Readonly<Record<string, T>> | undefined,
): void {
  for (const [key, value] of Object.entries(section ?? {})) {
    const slot = `${kind} ${key}`;
    const held = owners.get(slot);
    if (held !== undefined) throw new Error(`logins: the features ${held} and ${feature} both serve ${slot}`);
    owners.set(slot, feature);
    into[key] = value;
  }
}

/**
 * Registers every Logins feature against one context, through the kernel kit's `composeFeatures` (routes, sockets and
 * port members, with its fault on a key served twice), and merges the sections the kit does not carry: the hook
 * implementations and the other provided ports. Registration order is the features' file-name order.
 */
export function composeLogins(features: readonly LoginsFeature[], context: LoginsContext): ComposedLogins {
  const extras: { readonly id: string; readonly contribution: LoginsContribution }[] = [];
  const kit = composeFeatures<LoginsContext, SharedLoginsApi>(
    'logins',
    features.map(feature => ({
      id: feature.id,
      register: (f: LoginsContext) => {
        const contribution = feature.register(f);
        if (contribution !== undefined) extras.push({ id: feature.id, contribution });
        return contribution;
      },
    })),
    context,
  );

  const owners = new Map<string, string>();
  const hooks: Record<string, unknown> = {};
  const provides: Record<string, unknown> = {};
  for (const { id, contribution } of extras) {
    merge('hook', hooks, owners, id, contribution.hooks);
    merge('provided port', provides, owners, id, contribution.provides);
  }
  return {
    routes: kit.routes,
    port: kit.port,
    hooks: hooks as ComposedLogins['hooks'],
    provides: provides as ComposedLogins['provides'],
  };
}
