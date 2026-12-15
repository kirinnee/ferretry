/** The watch's composition: one `watchFeature(...)` hands `daemon/index.ts` its routes, job and event handlers. */
import type { JobsPort, Log } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { ConfigDoor } from './config-door.ts';
import { watchRoutes } from './routes.ts';
import { WatchService, type WatchDeps } from './service.ts';

/**
 * The pass runs every 5 s: the finest cadence is 20 s and a poke may want a look 5 s after the last one. A pass that finds
 * nothing due asks GitHub for nothing (it reads the project list and the snapshots kept in memory).
 */
const WATCH_TICK_MS = 5_000;

export interface WatchFeatureDeps extends WatchDeps {
  readonly ferretProjects: (ferret: string) => Promise<readonly string[]>;
  readonly jobs: JobsPort;
  readonly door: ConfigDoor | undefined;
  readonly log: Log;
}

export function watchFeature(deps: WatchFeatureDeps) {
  const service = new WatchService(deps);
  deps.jobs.add({
    id: 'pulls-watch',
    schedule: { every: milliseconds(WATCH_TICK_MS) },
    lane: 'worker',
    run: async () => await service.tick(),
  });
  return {
    service,
    routes: watchRoutes({
      service,
      door: deps.door,
      config: deps.config,
      projects: deps.projects,
      accounts: deps.accounts,
      ferretProjects: deps.ferretProjects,
    }),
  };
}
