import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { FerretId, FerretSummary } from '../../contract/index.ts';
import { FerretSyncSources } from '../lib/sync/sources.ts';
import { hiddenFromLiveList } from './archive.ts';

/** A burst of registry changes is one read of the objects, this long after the first. */
const COALESCE_MS = 25;

/** What the module reads of the daemon, each at every use. */
export interface FerretSyncWiring {
  readonly registry: {
    list(): readonly FerretSummary[];
    summary(ferret: FerretId): FerretSummary | undefined;
  };
  readonly isArchived: (ferret: string) => boolean;
  /** Its reading when the sources are built is the epoch: when the daemon began this history of its records. */
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
}

/** Ferrets' Device Sync objects over the registry: the live ones only, the same set `GET /v1/ferrets` lists. */
export function ferretSyncSources(wiring: FerretSyncWiring): FerretSyncSources {
  const live = (summary: FerretSummary): boolean => !hiddenFromLiveList(summary.state, wiring.isArchived(summary.id));
  return new FerretSyncSources({
    live: () => wiring.registry.list().filter(live),
    summary: ferret => {
      const found = wiring.registry.summary(ferret as FerretId);
      return found !== undefined && live(found) ? found : undefined;
    },
    epoch: wiring.clock.nowMs(),
    defer: run => void wiring.clock.after(milliseconds(COALESCE_MS), run),
  });
}

/** Ferrets' `sync.objects` contribution: the fleet rows and each ferret's status, for a device that follows them. */
export const ferretSyncObjects = (sources: FerretSyncSources) => () => [
  { id: 'fleet', order: 0, item: sources.fleet },
  { id: 'ferret', order: 1, item: sources.ferret },
];
