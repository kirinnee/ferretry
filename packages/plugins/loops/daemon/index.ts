import { TopicsLive } from '@ferretry/core-asks/contract/v2';
import { implementDaemon } from '@ferretry/kernel/manifest';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { openWorkerDb, type WorkerDb } from '@ferretry/kernel/worker-db';
import { LOOPS_STORE, LoopsWatchStartedV1 } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { createLoopsApi } from './lib/api.ts';
import { buildDefinitions } from './lib/definitions/wiring.ts';
import { buildHooks } from './lib/hooks.ts';
import { lazyDb } from './lib/lazy-db.ts';
import { buildRoundRecords } from './lib/round-records.ts';
import { boardAdapter, ferretsAdapter, runtimesHere } from './lib/rounds/adapters.ts';
import { buildRounds } from './lib/rounds/wiring.ts';
import { buildOwnerItems } from './lib/items/wiring.ts';
import { buildRunsOn } from './lib/rounds/runs-on.ts';
import { buildWatches } from './lib/watch/wiring.ts';
import { loopRoutes } from './routes.ts';

/** The loops database's worker program: `fyd --check` starts it, and a compiled binary embeds it beside the entry. */
const LOOPS_DB_WORKER_URL = new URL('./worker/loops-db.worker.ts', import.meta.url);

/**
 * Loops (daemon half, L1): the definition side. It holds the `loops.sqlite` rows on a worker thread (the main thread posts and
 * decodes; it keeps nothing that grows), keeps each loop's row in step with its file (`Reconciler`) and answers the `fy loop`
 * verbs, and (E10) drives a make task's rounds: `lib/rounds/`. The start gate it asks (`halt` row first, then the two files'
 * standing) is `Reconciler.startGate`.
 *
 * This file is the composition root: it opens the database and calls one builder per feature (`lib/definitions/wiring.ts`,
 * `lib/round-records.ts`, `lib/watch/wiring.ts`, `lib/rounds/wiring.ts`, `lib/items/wiring.ts`, `lib/hooks.ts`).
 */
export const loopsDaemon = (openDb: (kernel: KernelPorts) => Promise<WorkerDb>) =>
  implementDaemon(manifest, {
    workers: { 'loops-db': LOOPS_DB_WORKER_URL },
    build: ({ needs, uses, kernel, hooks }) => {
      const opening = openDb(kernel);
      // A damaged file is told once, here; every call after it answers `damaged` through the lazy handle.
      opening.catch((error: unknown) => kernel.log.error('loops.sqlite could not be opened', { error: String(error) }));
      const db = lazyDb(opening);
      const definitions = buildDefinitions({ kernel, db, ferrets: needs.ferrets });
      const { store, reconciler, nowMs } = definitions;
      const records = buildRoundRecords({ db, store, ferrets: needs.ferrets, nowMs });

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
        rounds: records.rounds,
        ferrets: needs.ferrets,
        reconciler,
        board: () => uses.board.current(),
        asks: () => uses.asks.current(),
        pulls: () => uses.pulls.current(),
        conversation: () => uses.conversation.current(),
        placement: () => uses.placement.current(),
        runtimes: () => uses.runtimes.current(),
        topicsLive: () => hooks.provider(TopicsLive, 'topics') !== 'unavailable',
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
      records.service.bindPlaced(runner.placed);
      buildRunsOn({ kernel, runs: runner.runs, board: () => uses.board.current() });

      const api = createLoopsApi(definitions.service, store, nowMs, runner.judged);
      return {
        routes: loopRoutes({
          service: definitions.service,
          settings: definitions.settings,
          brake: definitions.brake,
          runs: async (id, cursor, limit) => await api.runs(id, { cursor, limit }),
          rounds: records.service,
          roundRuns: runner.service,
          detail: runner.detail,
          watches: watches.service,
        }),
        provides: { loops: api },
        hooks: buildHooks({
          rounds: records.rounds,
          ...runner,
          activeWatches: watches.active,
          runtimes: async () => await runtimesHere(() => uses.runtimes.current()),
        }),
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
