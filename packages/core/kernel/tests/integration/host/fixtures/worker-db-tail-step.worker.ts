import { serveWorkerDb } from '../../../../worker-db/index.ts';
import { TAIL_BASE, TailStepStore } from './worker-db-tail-store.ts';

serveWorkerDb({ def: TailStepStore, schema: TAIL_BASE });
