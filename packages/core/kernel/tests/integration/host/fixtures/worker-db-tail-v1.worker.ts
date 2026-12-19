import { serveWorkerDb } from '../../../../worker-db/index.ts';
import { TAIL_BASE, TailStore } from './worker-db-tail-store.ts';

serveWorkerDb({ def: TailStore, schema: TAIL_BASE });
