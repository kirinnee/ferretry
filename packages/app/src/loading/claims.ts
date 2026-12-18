import { Carriers, CORE_IDS, defineEvent, SessionModes } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { isFrameSlot } from '../layout/slots.ts';
import type { SurfaceEntry } from '../surfaces/registry.ts';

/**
 * WHAT THE APP KNOWS OF ITSELF, so no daemon's list can talk it out of it.
 *
 * SECURITY-PATH ids: the core pieces and every plugin that takes a security-path hook (carriers, session modes:
 * Connections, Access, Catalogs). Their client halves run from the signed app only — pairing and the passkey screens
 * cannot run in a sealed frame, and a daemon never serves them. Derived from the kernel's own hook allow-lists, the same
 * derivation the daemon's Plugin Host uses for what it lists, so there is no second list to forget.
 */
export const SECURITY_PATH_IDS: ReadonlySet<string> = new Set<string>([
  ...CORE_IDS,
  ...(Carriers.takers ?? []),
  ...(SessionModes.takers ?? []),
]);

export const isSecurityPath = (id: string): boolean => SECURITY_PATH_IDS.has(id);

/**
 * The names an ADDED plugin may NOT take: every plugin this app ships, and the first path segment of every route a
 * compiled manifest declares (`/v1/<segment>/…`). An added plugin's routes live under `/v1/<its id>/`, so an id that is
 * also a built-in's first segment would be a way to reach the built-in's routes with a fetched half's authority.
 */
export function takenNames(surfaces: readonly SurfaceEntry[]): ReadonlySet<string> {
  const taken = new Set<string>(['plugins', 'plugin-host']);
  for (const surface of surfaces) {
    taken.add(surface.id);
    for (const route of surface.manifest.actions?.routes ?? []) {
      const segment = /^[A-Z]+ \/v1\/([^/:*]+)/u.exec(route.key)?.[1];
      if (segment !== undefined) taken.add(segment);
    }
  }
  return taken;
}

/**
 * Whether a FETCHED half's panel may fill `slot`. A shell slot (`ferret.side`, `settings`, `card.detail` …) is open. A
 * slot a plugin offers is named `<plugin>.<name>` and is that plugin's own place: it is closed when the owner is a
 * security-path plugin (`vault.input-card-codes`, `access.device-note` — the screens that take a code or a passkey) or any
 * plugin this app ships, so sealed code never draws where a person is asked for something that matters.
 */
export function slotOpenToFetched(slot: string, shipped: ReadonlySet<string>): boolean {
  if (isFrameSlot(slot)) return true;
  const owner = slot.split('.', 1)[0] ?? slot;
  return !isSecurityPath(owner) && !shipped.has(owner);
}

/** The client-half hash of each half compiled into this app, by plugin id. */
export function bundledHashes(surfaces: readonly SurfaceEntry[]): ReadonlyMap<string, string> {
  return new Map(
    surfaces.flatMap(surface => (surface.clientHash === undefined ? [] : [[surface.id, surface.clientHash] as const])),
  );
}

/** The daemon's "my plugin list changed" event (`plugin-host.list-changed`): every open app re-reads the list. */
export const PluginListChanged = defineEvent(
  'plugin-host.list-changed',
  z.strictObject({ generation: z.number().int().nonnegative() }),
);
