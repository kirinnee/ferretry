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

/** Ferrets' Device Sync objects over the registry: the live ones only, the same set `GET /v1/ferrets` lists. */
export function ferretSyncSources(wiring: FerretSyncWiring): FerretSyncSources {
  const live = (summary: FerretSummary): boolean => !hiddenFromLiveList(summary.state, wiring.isArchived(summary.id));
  return new FerretSyncSources({
    live: () => wiring.list().filter(live),
    summary: ferret => {
      const found = wiring.summary(ferret);
      return found !== undefined && live(found) ? found : undefined;
    },
    epoch: wiring.epoch,
    defer: wiring.defer,
  });
}
