import type { FerretId } from '@ferretry/core-ferrets/contract';
import { seconds } from '@ferretry/std';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { openWorkerDb, type WorkerDb } from '@ferretry/kernel/worker-db';
import { LOOP_CEILING_CONFIG, LOOP_PROJECTS_CONFIG, LOOPS_CONFIG, LOOPS_STORE } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { createLoopsApi } from './lib/api.ts';
import { Authority } from './lib/authority.ts';
import { Brake } from './lib/brake.ts';
import { lazyDb } from './lib/lazy-db.ts';
import { Reconciler } from './lib/reconcile.ts';
import { LoopsService } from './lib/service.ts';
import { LoopSettings } from './lib/settings.ts';
import { LoopsStore } from './lib/store.ts';
import { loopRoutes } from './routes.ts';
import { realPorts } from './runner/adapters.ts';
import { ManualTrigger } from './runner/manual.ts';
import { Deadlines } from './runner/deadlines.ts';
import { Definitions } from './runner/definitions.ts';
import { RunnerRepo } from './runner/repo.ts';
import { Runner } from './runner/runner.ts';
import { eventLoopsOf, SourcePoller } from './runner/sources.ts';
import { Starter } from './runner/starter.ts';

/** The loops database's worker program: `fyd --check` starts it, and a compiled binary embeds it beside the entry. */
const LOOPS_DB_WORKER_URL = new URL('./worker/loops-db.worker.ts', import.meta.url);

/**
 * Loops (daemon half): the definition side (L1) and the runner (L2). It holds the `loops.sqlite` rows on a worker thread (the main
 * thread posts and decodes; it keeps nothing that grows), keeps each loop's row in step with its file (`Reconciler`), answers the
 * `fy loop` verbs, and runs the loops: the pure rules in `runner/next.ts`, applied by `runner/runner.ts`, started by a job after
 * the daemon serves (never in `build()`), woken by one timer and a 30-second safety net.
 */
export const loopsDaemon = (openDb: (kernel: KernelPorts) => Promise<WorkerDb>) =>
  implementDaemon(manifest, {
    workers: { 'loops-db': LOOPS_DB_WORKER_URL },
    build: ({ needs, uses, kernel }) => {
      const opening = openDb(kernel);
      // A damaged file is told once, here; every call after it answers `damaged` through the lazy handle.
      opening.catch((error: unknown) => kernel.log.error('loops.sqlite could not be opened', { error: String(error) }));
      const store = new LoopsStore(lazyDb(opening));
      const authority = new Authority({
        parentOf: async ferret => (await needs.ferrets.get(ferret as FerretId))?.parent,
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

      // ── the runner (L2) ─────────────────────────────────────────────────────────────────────────────────────────────
      const repo = new RunnerRepo(lazyDb(opening), nowMs);
      const ports = realPorts({
        ferrets: needs.ferrets,
        runtimes: needs.runtimes,
        usage: () => uses.usage.current(),
        projects: () => uses.projects.current(),
        clock: kernel.clock,
        log: kernel.log,
        zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
        // No source has a `since=` feed on this base yet: a loop that names events waits for the one that ships it.
        sources: [],
        bin: 'fy',
      });
      const usage = { up: true };
      const definitions = new Definitions(repo, kernel.config);
      const starter = new Starter({ repo, ports, definition: loopId => definitions.of(loopId) });
      const runner = new Runner({
        repo,
        ports,
        definitions,
        usage,
        starter,
        deadlines: new Deadlines(repo, ports, usage),
        gate: project => reconciler.startGate(project),
      });
      const poller = new SourcePoller(repo, ports, eventLoopsOf(repo, definitions));
      // After the daemon serves: a restart drives every run a crash left `starting` and asks the rules once.
      kernel.jobs.add({
        id: 'loops-runner-boot',
        schedule: { onceAfterStart: true },
        run: async () => {
          await opening;
          await runner.boot();
        },
      });
      kernel.jobs.add({
        id: 'loops-runner',
        schedule: { every: seconds(30) },
        after: ['loops-runner-boot'],
        run: async () => {
          await poller.poll();
          await runner.tick();
        },
      });
      // A file that moves a limit or a trigger is heard at once, not at the next beat.
      for (const def of [LOOPS_CONFIG, LOOP_PROJECTS_CONFIG, LOOP_CEILING_CONFIG])
        kernel.config.watch(def, () => kernel.jobs.kick('loops-runner'));

      const manual = new ManualTrigger(repo, definitions, () => kernel.jobs.kick('loops-runner'));
      const api = createLoopsApi(service, store, nowMs);
      return {
        routes: loopRoutes({
          manual,
          service,
          settings,
          brake,
          runs: async (id, cursor, limit) => await api.runs(id, { cursor, limit }),
        }),
        provides: { loops: api },
        beforeListen: async () => {
          await opening;
          await reconciler.all();
        },
      };
    },
  });

/** The daemon half as the host builds it: the database is the kernel's worker-db, on a worker thread of its own. */
export default loopsDaemon(kernel =>
  openWorkerDb({ workers: kernel.workers, url: LOOPS_DB_WORKER_URL, def: LOOPS_STORE, clock: kernel.clock }),
);
