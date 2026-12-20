import { implementDaemon } from '@ferretry/kernel/manifest';
import { hours, milliseconds } from '@ferretry/std';
import { SCRATCH_DEFAULTS, TidyConfigFile, TidyConfigSchema, type TidyTotals } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { ScratchCollector } from './lib/scratch-collector.ts';
import { rootAsFolders } from './adapters/scratch-folders.ts';
import { StateScratchTrash } from './adapters/scratch-state.ts';
import { ScratchTrash } from './lib/scratch-trash.ts';
import { tidyRoutes } from './lib/routes.ts';
import { TidyService } from './lib/service.ts';
import { TidyWorktreesService } from './lib/worktrees/service.ts';
import { worktreeRoutes } from './lib/worktrees/routes.ts';

/** How often the automatic sweep looks; a ferret stopping looks sooner (below). */
const SWEEP_EVERY = hours(1);
const SWEEP_JOB = 'scratch-sweep';

/**
 * Tidy (daemon half, §2.3): the scratch collector (`/v1/gc`), one ferret's tidy plan (`/v1/tidy/plan`) and an hourly
 * sweep when `config/tidy.yaml` leaves it on. Nothing here starts a timer of its own: the sweep is a kernel job, and the
 * lifetime counters live in `state/tidy/housekeeping.json`.
 */
export default implementDaemon(manifest, {
  build: ({ needs, uses, kernel }) => {
    const settings = () => kernel.config.file(TidyConfigFile) ?? TidyConfigSchema.parse({});
    const folders = rootAsFolders(kernel.roots.root('worktrees'));
    const state = new StateScratchTrash(kernel.state);
    const trash = new ScratchTrash({
      folders,
      state,
      nowMs: () => kernel.clock.nowMs(),
      seed: () => String(kernel.ids.mint('scratch')),
      withFolderLease: async (folder, run) => await needs.ferrets.withFolderLease!(folder, run),
      cooperate: async () => await kernel.clock.sleep(milliseconds(0)),
      monotonicMs: () => performance.now(),
      inUse: async folder =>
        (await needs.ferrets.list()).some(
          ferret =>
            ferret.state !== 'stopped' &&
            (ferret.folder === folder ||
              ferret.folder.startsWith(`${folder}/`) ||
              folder.startsWith(`${ferret.folder}/`)),
        ),
    });
    const collector = new ScratchCollector({
      ferrets: needs.ferrets,
      worktrees: folders,
      nowMs: () => kernel.clock.nowMs(),
      config: () => settings().scratch ?? SCRATCH_DEFAULTS,
      trash,
      withFolderLease: async (folder, move) => await needs.ferrets.withFolderLease!(folder, move),
    });
    const planner = new TidyService({ ferrets: needs.ferrets, asks: needs.asks, board: () => uses.board.current() });
    const worktrees = new TidyWorktreesService({
      ferrets: needs.ferrets,
      projects: () => uses.projects.current(),
      pulls: () => uses.pulls.current(),
    });

    kernel.jobs.add({
      id: SWEEP_JOB,
      schedule: { every: SWEEP_EVERY },
      run: async () => {
        const swept = await collector.sweep(false);
        if (swept.ferrets > 0 || swept.failures > 0) kernel.log.info('swept scratch', { ...swept });
      },
    });

    return {
      routes: { ...tidyRoutes(collector, planner), ...worktreeRoutes(worktrees, needs.ferrets) },
      provides: {
        tidy: {
          totals: async (): Promise<TidyTotals> => {
            const value = await state.read();
            return {
              enabled: settings().scratch.enabled,
              reclaimedFerrets: value.reclaimedFerrets,
              reclaimedBytes: value.reclaimedBytes,
            };
          },
        },
      },
      hooks: {
        // A ferret stopping is the natural moment to look; the sweep itself still honours the wait and the switch.
        'ferret.changed': payload => {
          if (payload.change === 'stopped') kernel.jobs.kick(SWEEP_JOB);
        },
      },
    };
  },
});
