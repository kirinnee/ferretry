/** A plugin's database worker module as one writes it: one call. */
import { serveWorkerDb } from '../../../../worker-db/index.ts';
import { WORKER_DB_SCHEMA, WorkerDbStore } from './worker-db-store.ts';

serveWorkerDb({ def: WorkerDbStore, schema: WORKER_DB_SCHEMA });
