import type { RemoteCapability, RemoteWorker } from './wire.ts';

/**
 * THE MACHINES LIST: what the owner sees of the worker machines, built from two facts two plugins own. Access knows which
 * workers are REGISTERED (a paired record of platform `worker`, online or not); this plugin knows which are LINKED right
 * now and what each said it can run. The app's Machines tab and `fy remote` read both and join them here, so the two
 * screens cannot disagree about who is online. Pure and total.
 */

/** The fields of Access's paired-device record this list reads (the app and cli parse the whole record; a plugin contract imports no other plugin's). */
export interface RegisteredDevice {
  readonly id: string;
  readonly name: string;
  readonly platform: string;
  readonly lastSeenAt: string;
}

/** The routes the list and the revoke are read through, as the manifests declare them. */
export const MACHINE_ROUTES = {
  linked: 'GET /v1/remotes',
  registered: 'GET /v1/pair/devices',
  mint: 'POST /v1/pair/code',
  /** Ends a minted code early, by its pairing id (never the code). Idempotent: a code already redeemed or expired answers as it was. */
  revokeCode: 'DELETE /v1/pair/code/:pairingId',
  revoke: 'DELETE /v1/pair/devices/:deviceId',
} as const;

export interface Machine {
  /** The worker's device id: what a revoke addresses. */
  readonly id: string;
  /** What the worker called itself when it registered. Untrusted text: render as text content only. */
  readonly name: string;
  readonly online: boolean;
  readonly needsProxyUpdate?: boolean;
  /** What it said it can run when it linked. Empty while it is offline: the daemon keeps no list for a link that is down. */
  readonly capabilities: readonly RemoteCapability[];
  /** When the live link came up; absent offline. */
  readonly linkedAt?: string;
  readonly lastSeenAt: string;
}

/** The words a person reads for each thing a machine can run. */
export const CAPABILITY_LABELS: Readonly<Record<RemoteCapability, string>> = {
  android: 'Android',
  ios: 'iPhone and iPad',
  ipados: 'iPad',
  watchos: 'Watch',
  browser: 'Browsers',
  proxy: 'Proxy',
};

/** Registered workers joined with the live links: online first, then by name. A link whose record is gone is not listed. */
export function joinMachines(
  registered: readonly RegisteredDevice[],
  linked: readonly RemoteWorker[],
): readonly Machine[] {
  const live = new Map(linked.map(worker => [worker.id, worker]));
  return registered
    .filter(device => device.platform === 'worker')
    .map((device): Machine => {
      const link = live.get(device.id);
      return {
        id: device.id,
        name: device.name,
        online: link !== undefined,
        capabilities: link?.capabilities ?? [],
        ...(link === undefined ? {} : { linkedAt: link.linkedAt, needsProxyUpdate: link.proxyGuard !== 2 }),
        lastSeenAt: device.lastSeenAt,
      };
    })
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
}

export type MachineMatch =
  | { readonly kind: 'one'; readonly machine: Machine }
  | { readonly kind: 'none' }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly Machine[] };

/** A machine by id, or by name when exactly one machine has it. */
export function resolveMachine(machines: readonly Machine[], query: string): MachineMatch {
  const byId = machines.find(machine => machine.id === query);
  if (byId !== undefined) return { kind: 'one', machine: byId };
  const named = machines.filter(machine => machine.name === query);
  const [only] = named;
  if (only !== undefined && named.length === 1) return { kind: 'one', machine: only };
  return named.length === 0 ? { kind: 'none' } : { kind: 'ambiguous', candidates: named };
}

/** The one line the owner runs on the new machine. The link is quoted for a POSIX shell, so a `#` or `;` in it is not the shell's. */
export const installLine = (link: string): string => `fyw register '${link.replaceAll("'", "'\\''")}'`;
