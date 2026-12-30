import { implementDaemon } from '@ferretry/kernel/manifest';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { openWorkerDb, type WorkerDb } from '@ferretry/kernel/worker-db';
import { TaskWorkStarted } from '@ferretry/plugin-board/contract';
import { LOOPS_STORE, type RoundsHalf } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { buildOwnerItems } from './lib/items/wiring.ts';
import { lazyDb } from './lib/lazy-db.ts';
import { buildRoundsHalf } from './lib/rounds-half.ts';
import { loopReferenceProvider } from './lib/reference-menu.ts';
import { boardAdapter, ferretsAdapter } from './lib/rounds/adapters.ts';
import { RunStore } from './lib/rounds/run-store.ts';
import { LoopsStore } from './lib/store.ts';
import { buildWatches } from './lib/watch/wiring.ts';
import { watchRoutes } from './watch-routes.ts';

/** The loops database's worker program: `fyd --check` starts it, and a compiled binary embeds it beside the entry. */
const LOOPS_DB_WORKER_URL = new URL('./worker/loops-db.worker.ts', import.meta.url);

/**
 * The daemon half. It holds the `loops.sqlite` rows on a worker thread (the main thread posts and decodes; it keeps nothing that
 * grows) and runs the WATCHES. The loops half (the loop files, the round runner, their routes) is built only when the `rounds` plugin
 * asks for it: `lib/rounds-half.ts`.
 *
 * This file is the composition root: it opens the database and calls one builder per feature (`lib/watch/wiring.ts`,
 * `lib/items/wiring.ts`, `lib/rounds-half.ts`).
 */
export const loopsDaemon = (openDb: (kernel: KernelPorts) => Promise<WorkerDb>) =>
  implementDaemon(manifest, {
    workers: { 'loops-db': LOOPS_DB_WORKER_URL },
    build: ({ needs, uses, kernel }) => {
      const opening = openDb(kernel);
      // A damaged file is told once, here; every call after it answers `damaged` through the lazy handle.
      opening.catch((error: unknown) => kernel.log.error('loops.sqlite could not be opened', { error: String(error) }));
      const db = lazyDb(opening);
      const ports = {
        conversation: () => uses.conversation.current(),
        placement: () => uses.placement.current(),
        board: () => uses.board.current(),
        asks: () => uses.asks.current(),
      };

      // The owner's items (a watch waiting for him, a stopped loop held for him) are built after the watches they read; a watch change
      // before that only waits for the next 15 s pass.
      let kickItems = (): void => undefined;
      const watches = buildWatches({
        ...ports,
        kernel,
        db: lazyDb(opening),
        ferrets: needs.ferrets,
        started: task => kernel.events.publish(TaskWorkStarted, { task }),
        changed: () => kickItems(),
        decisions: () => uses.decisions.current(),
        runtimes: () => uses.runtimes.current(),
        pulls: () => uses.pulls.current(),
      });

      let half: RoundsHalf | undefined;
      const ownerItems = buildOwnerItems({
        kernel,
        asks: ports.asks,
        conversation: ports.conversation,
        watches: watches.service,
        runs: new RunStore(new LoopsStore(db), db),
        board: boardAdapter(ports.board),
        ferrets: ferretsAdapter(needs.ferrets),
        loopsOn: () => half !== undefined,
      });
      kickItems = ownerItems.kick;

      return {
        routes: watchRoutes(watches.service),
        provides: {
          half: {
            start: () =>
              (half ??= buildRoundsHalf({
                ...ports,
                kernel,
                db,
                ferrets: needs.ferrets,
                watch: watches.service,
                pulls: () => uses.pulls.current(),
                runtimes: () => uses.runtimes.current(),
                places: () => uses.places.current(),
              })),
          },
        },
        hooks: {
          // The tasks whose watch is active, one that waits for the owner's yes too: such a task is not over (the Board), and its topic is
          // still in use (Asks reads it before archiving one).
          'board.course': () => [{ id: 'loops', item: { open: watches.active } }],
          'topic.activity:loops': { active: watches.active },
          // The composer's `~` menu (reference.catalog): the machine's loops; empty while the loops half is off.
          'reference.catalog:~': loopReferenceProvider(() => half?.api),
        },
        beforeListen: async () => {
          await opening;
          ownerItems.kick();
        },
      };
    },
  });

/** The daemon half as the host builds it: the database is the kernel's worker-db, on a worker thread of its own. */
export default loopsDaemon(kernel =>
  openWorkerDb({ workers: kernel.workers, url: LOOPS_DB_WORKER_URL, def: LOOPS_STORE, clock: kernel.clock }),
);
