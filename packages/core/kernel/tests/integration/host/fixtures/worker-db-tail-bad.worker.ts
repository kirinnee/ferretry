import { serveWorkerDb } from '../../../../worker-db/index.ts';
import { BAD_SCHEMA, TailStore } from './worker-db-tail-store.ts';

serveWorkerDb({ def: TailStore, schema: BAD_SCHEMA });
