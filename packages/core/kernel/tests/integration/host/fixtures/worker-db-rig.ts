/** Wires a real worker thread to a real state folder the way the daemon does: the grant, then the worker. */
import { sliceClockMs } from '@ferretry/std/testing/slice-clock';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { systemClock } from '../../../../host/adapters/clock.ts';
import { bunWorkers } from '../../../../host/adapters/process.ts';
import type { WorkerHandle, WorkersPort } from '../../../../contract/index.ts';
import { workersFor } from '../../../../host/permissions.ts';
import { createMemoryHostFs } from '../../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../../host/state/state-port.ts';
import { type MainSlice, type SettlingWorkerDb, openWorkerDb } from '../../../../worker-db/index.ts';
import { WorkerDbStore } from './worker-db-store.ts';

export const WORKER_URL = new URL('./worker-db.worker.ts', import.meta.url);

export interface Rig {
  /** Every worker thread this rig started, oldest first (a restart appends one). */
  readonly handles: WorkerHandle[];
  readonly home: string;
  readonly path: string;
  readonly slices: MainSlice[];
  open(options?: {
    deadlineMs?: number;
    queueMax?: number;
    maxAttempts?: number;
    watchdogDeadlines?: number;
    sliceNowMs?: () => number;
  }): Promise<SettlingWorkerDb>;
  dispose(): Promise<void>;
}

export async function rig(existingHome?: string): Promise<Rig> {
  const home = existingHome ?? (await mkdtemp(`${tmpdir()}/fy-worker-db-`));
  const port = createStatePort({ home, pluginId: 'wdb', fs: createMemoryHostFs(), files: [WorkerDbStore] });
  const handles: WorkerHandle[] = [];
  const recording: WorkersPort = {
    start: (url, options) => {
      const handle = bunWorkers().start(url, options);
      handles.push(handle);
      return handle;
    },
  };
  const workers = workersFor(recording, () => (def, name) => port.sqliteGrant(def, name));
  const slices: MainSlice[] = [];
  const opened: SettlingWorkerDb[] = [];
  return {
    home,
    handles,
    path: port.sqliteGrant(WorkerDbStore).path,
    slices,
    open: async options => {
      const db = await openWorkerDb({
        workers,
        url: WORKER_URL,
        def: WorkerDbStore,
        clock: systemClock(),
        // Slice budgets exclude scheduler run-queue wait; row timestamps and deadlines keep their real clock.
        sliceNowMs: sliceClockMs,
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
