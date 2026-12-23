/** The loops database's worker thread: the kernel's worker-db serving `loops.sqlite` (one call). */
import { serveWorkerDb } from '@ferretry/kernel/worker-db';
import { LOOPS_STORE } from '../../contract/index.ts';
import { LOOPS_EARLIER, LOOPS_SCHEMA } from '../lib/schema.ts';

serveWorkerDb({ def: LOOPS_STORE, schema: LOOPS_SCHEMA, earlier: LOOPS_EARLIER });
