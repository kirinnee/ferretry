/** Wires a real worker thread to a real state folder the way the daemon does: the grant, then the worker. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { systemClock } from '../../../../host/adapters/clock.ts';
import { bunWorkers } from '../../../../host/adapters/process.ts';
import { workersFor } from '../../../../host/permissions.ts';
import { createMemoryHostFs } from '../../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../../host/state/state-port.ts';
import { type MainSlice, type WorkerDb, openWorkerDb } from '../../../../worker-db/index.ts';
import { WorkerDbStore } from './worker-db-store.ts';

export const WORKER_URL = new URL('./worker-db.worker.ts', import.meta.url);

export interface Rig {
  readonly home: string;
  readonly path: string;
  readonly slices: MainSlice[];
  open(options?: { deadlineMs?: number; queueMax?: number }): Promise<WorkerDb>;
  dispose(): Promise<void>;
}

export async function rig(existingHome?: string): Promise<Rig> {
  const home = existingHome ?? (await mkdtemp(`${tmpdir()}/fy-worker-db-`));
  const port = createStatePort({ home, pluginId: 'wdb', fs: createMemoryHostFs(), files: [WorkerDbStore] });
  const workers = workersFor(bunWorkers(), () => (def, name) => port.sqliteGrant(def, name));
  const slices: MainSlice[] = [];
  const opened: WorkerDb[] = [];
  return {
    home,
    path: port.sqliteGrant(WorkerDbStore).path,
    slices,
    open: async options => {
      const db = await openWorkerDb({
        workers,
        url: WORKER_URL,
        def: WorkerDbStore,
        clock: systemClock(),
        observe: slice => slices.push(slice),
        ...options,
      });
      opened.push(db);
      return db;
    },
    dispose: async () => {
      for (const db of opened) await db.close();
      if (existingHome === undefined) await rm(home, { recursive: true, force: true });
    },
  };
}
