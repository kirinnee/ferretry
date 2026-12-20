import { arrivedLocal, type ApiRequest } from '@ferretry/kernel/contract';
import type { FerretSummary } from '../../contract/index.ts';
import { FerretSyncSources } from '../lib/sync/sources.ts';
import { hiddenFromLiveList } from './archive.ts';

/** What the module reads of the daemon, each at every use. */
export interface FerretSyncWiring {
  readonly list: () => readonly FerretSummary[];
  readonly summary: (ferret: string) => FerretSummary | undefined;
  readonly isArchived: (ferret: string) => boolean;
  /** When the daemon began this history of its records (a clock reading, ms). */
  readonly epoch: number;
  readonly defer: (run: () => void) => void;
}

/**
 * Who may follow the fleet over Device Sync: a person's own session (a paired device), or the host. A member of a catalog or
 * a link never, and neither does a door or a delegated arrival. Gate has already admitted the stream itself, and the sync
 * socket asks `fleet.use` (the kernel's descriptor), so a device narrowed off the fleet or one that has not unlocked the
 * machine never reaches this guard: it follows what `GET /v1/ferrets` would show it and no more.
 */
export function fleetAudience(request: ApiRequest): boolean {
  if (request.principal !== undefined) return request.principal.kind === 'device';
  return arrivedLocal(request);
}

/** Ferrets' Device Sync objects over the registry: the live ones only, the same set `GET /v1/ferrets` lists. */
export function ferretSyncSources(wiring: FerretSyncWiring): FerretSyncSources {
  const live = (summary: FerretSummary): boolean => !hiddenFromLiveList(summary.state, wiring.isArchived(summary.id));
  return new FerretSyncSources({
    live: () => wiring.list().filter(live),
    summary: ferret => {
      const found = wiring.summary(ferret);
      return found !== undefined && live(found) ? found : undefined;
    },
    audience: fleetAudience,
    epoch: wiring.epoch,
    defer: wiring.defer,
  });
}
