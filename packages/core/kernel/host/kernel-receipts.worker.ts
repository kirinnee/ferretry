/** The kernel's receipt database, on its own thread: one call (`serveWorkerDb`), no tables of its own (`requests` is the receipt). */
import { serveWorkerDb } from '../worker-db/serve.ts';
import { ReceiptsFile } from './receipts/receipts-db.ts';

serveWorkerDb({ def: ReceiptsFile });
