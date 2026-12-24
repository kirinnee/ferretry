/**
 * Builds the definition side of the loops daemon from kernel ports (L1): the rows (`LoopsStore`), who may touch a loop
 * (`Authority`), the reconciler that keeps each row in step with its file, the service behind the `fy loop` verbs, the project
 * settings and the brake, and the three config watches that move rows when a file does. One place that knows which file moves
 * which row, so `index.ts` only calls this.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { LOOP_CEILING_CONFIG, LOOP_PROJECTS_CONFIG, LOOPS_CONFIG } from '../../../contract/index.ts';
import { Authority } from '../authority.ts';
import { Brake } from '../brake.ts';
import { Reconciler } from '../reconcile.ts';
import { LoopsService } from '../service.ts';
import { LoopSettings } from '../settings.ts';
import { LoopsStore } from '../store.ts';

export interface DefinitionsWiring {
  readonly store: LoopsStore;
  readonly authority: Authority;
  readonly reconciler: Reconciler;
  readonly service: LoopsService;
  readonly settings: LoopSettings;
  readonly brake: Brake;
  /** The clock the services read, in milliseconds. */
  readonly nowMs: () => number;
}

export function buildDefinitions(input: {
  readonly kernel: KernelPorts;
  readonly db: WorkerDb;
  readonly ferrets: Pick<FerretsApi, 'get'>;
}): DefinitionsWiring {
  const { kernel } = input;
  const store = new LoopsStore(input.db);
  const authority = new Authority({
    parentOf: async ferret => (await input.ferrets.get(ferret as FerretId))?.parent,
    isLiveRunFerret: (loop, ferret) => store.isLiveRunFerret(loop, ferret),
  });
  const nowMs = (): number => kernel.clock.nowMs();
  const reconciler = new Reconciler(store, kernel.config, nowMs);
  const service = new LoopsService({ store, config: kernel.config, authority, reconciler });
  const settings = new LoopSettings(kernel.config, authority);
  const brake = new Brake(store, authority, nowMs);

  const quietly = (what: string, work: Promise<unknown>): void => {
    work.catch((error: unknown) => kernel.log.warn(`loops: ${what} failed`, { error: String(error) }));
  };
  // Files move rows: a loop file that appears, changes or goes; and the two limit files that can stop every start.
  kernel.config.watchState(LOOPS_CONFIG, change => {
    if (change.name !== undefined) quietly('syncing a loop', reconciler.slug(change.name));
  });
  kernel.config.watch(LOOPS_CONFIG, () => quietly('syncing the loops', reconciler.all()));
  kernel.config.watchState(LOOP_CEILING_CONFIG, () =>
    quietly(
      'noting loops.yaml',
      reconciler.note('machine', kernel.config.fileState(LOOP_CEILING_CONFIG), 'loops.yaml'),
    ),
  );
  kernel.config.watchState(LOOP_PROJECTS_CONFIG, change => {
    if (change.name === undefined) return;
    const project = change.name;
    quietly(
      'noting a project file',
      reconciler.note(
        project,
        kernel.config.fileState(LOOP_PROJECTS_CONFIG, project),
        `the loop settings of project ${project}`,
      ),
    );
  });

  return { store, authority, reconciler, service, settings, brake, nowMs };
}
