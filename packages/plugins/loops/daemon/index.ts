import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { openWorkerDb, type WorkerDb } from '@ferretry/kernel/worker-db';
import {
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  LOOPS_CONFIG,
  LOOPS_STORE,
  LoopsWatchStartedV1,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { createLoopsApi } from './lib/api.ts';
import { Authority } from './lib/authority.ts';
import { Brake } from './lib/brake.ts';
import { lazyDb } from './lib/lazy-db.ts';
import { Reconciler } from './lib/reconcile.ts';
import { LoopsService } from './lib/service.ts';
import { LoopSettings } from './lib/settings.ts';
import { RoundAuthority } from './lib/round-authority.ts';
import { RoundStore } from './lib/round-store.ts';
import { RoundsService } from './lib/rounds-service.ts';
import { LoopsStore } from './lib/store.ts';
import { buildRounds } from './lib/rounds/wiring.ts';
import { roundRolesSource } from './lib/rounds/round-roles-source.ts';
import { workDispatchTaker } from './lib/rounds/work-dispatch-taker.ts';
import { loopRoutes } from './routes.ts';
import { buildWatches } from './lib/watch/wiring.ts';
import { buildOwnerItems } from './lib/items/wiring.ts';
import { boardAdapter, ferretsAdapter } from './lib/rounds/adapters.ts';

/** The loops database's worker program: `fyd --check` starts it, and a compiled binary embeds it beside the entry. */
const LOOPS_DB_WORKER_URL = new URL('./worker/loops-db.worker.ts', import.meta.url);

/**
 * Loops (daemon half, L1): the definition side. It holds the `loops.sqlite` rows on a worker thread (the main thread posts and
 * decodes; it keeps nothing that grows), keeps each loop's row in step with its file (`Reconciler`) and answers the `fy loop`
 * verbs, and (E10) drives a make task's rounds: `lib/rounds/`. The start gate it asks (`halt` row first, then the two files'
 * standing) is `Reconciler.startGate`.
 */
export const loopsDaemon = (openDb: (kernel: KernelPorts) => Promise<WorkerDb>) =>
  implementDaemon(manifest, {
    workers: { 'loops-db': LOOPS_DB_WORKER_URL },
    build: ({ needs, uses, kernel }) => {
      const opening = openDb(kernel);
      // A damaged file is told once, here; every call after it answers `damaged` through the lazy handle.
      opening.catch((error: unknown) => kernel.log.error('loops.sqlite could not be opened', { error: String(error) }));
      const db = lazyDb(opening);
      const store = new LoopsStore(db);
      const rounds = new RoundStore(store, db);
      const authority = new Authority({
        parentOf: async ferret => (await needs.ferrets.get(ferret as FerretId))?.parent,
        isLiveRunFerret: (loop, ferret) => store.isLiveRunFerret(loop, ferret),
      });
      const nowMs = (): number => kernel.clock.nowMs();
      const roundsService = new RoundsService({
        nowMs,
        store: rounds,
        authority: new RoundAuthority({
          roleOf: (task, round, ferret) => rounds.roleOf(task, round, ferret),
          parentOf: async ferret => (await needs.ferrets.get(ferret as FerretId))?.parent,
          issueOf: (task, finding) => rounds.findingIssue(task, finding),
        }),
      });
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

      // The owner's items (a watch waiting for him, a stopped loop held for him) are built after the runs they read; a watch change
      // before that only waits for the next 15 s pass.
      let kickItems = (): void => undefined;
      const watches = buildWatches({
        kernel,
        db: lazyDb(opening),
        ferrets: needs.ferrets,
        conversation: () => uses.conversation.current(),
        placement: () => uses.placement.current(),
        started: task => kernel.events.publish(LoopsWatchStartedV1, { task }),
        changed: () => kickItems(),
        decisions: () => uses.decisions.current(),
        board: () => uses.board.current(),
      });

      // E10: the round runner. A plugin that is off answers its port with a throw, so a tick leaves a run where it is.
      const runner = buildRounds({
        watch: watches.service,
        kernel,
        db,
        store,
        rounds,
        ferrets: needs.ferrets,
        reconciler,
        board: () => uses.board.current(),
        asks: () => uses.asks.current(),
        pulls: () => uses.pulls.current(),
        conversation: () => uses.conversation.current(),
        placement: () => uses.placement.current(),
        runtimes: () => uses.runtimes.current(),
      });

      const ownerItems = buildOwnerItems({
        kernel,
        watches: watches.service,
        runs: runner.runs,
        board: boardAdapter(() => uses.board.current()),
        ferrets: ferretsAdapter(needs.ferrets),
        asks: () => uses.asks.current(),
        conversation: () => uses.conversation.current(),
      });
      kickItems = ownerItems.kick;

      const api = createLoopsApi(service, store, nowMs, runner.judged);
      return {
        routes: loopRoutes({
          service,
          settings,
          brake,
          runs: async (id, cursor, limit) => await api.runs(id, { cursor, limit }),
          rounds: roundsService,
          roundRuns: runner.service,
          detail: runner.detail,
          watches: watches.service,
        }),
        provides: { loops: api },
        hooks: {
          'board.round-roles': () => [{ id: 'loops', item: roundRolesSource(rounds) }],
          'board.work-dispatch': () => [
            {
              id: 'loops',
              item: workDispatchTaker({
                get: async task => await runner.runs.get(task),
                stopRun: async (run, reason) => await runner.runner.stopRun(run, reason),
              }),
            },
          ],
          // What still runs on a topic, from Loops' side: the tasks whose watch is active (Asks reads it before archiving a topic).
          'topic.activity:loops': { active: watches.active },
        },
        beforeListen: async () => {
          await opening;
          await reconciler.all();
          ownerItems.kick();
        },
      };
    },
  });

/** The daemon half as the host builds it: the database is the kernel's worker-db, on a worker thread of its own. */
export default loopsDaemon(kernel =>
  openWorkerDb({ workers: kernel.workers, url: LOOPS_DB_WORKER_URL, def: LOOPS_STORE, clock: kernel.clock }),
);
