/** The asks database, on its own thread: one call (`serveWorkerDb`). It must not load zod, so it imports only the state def. */
import { serveWorkerDb } from '@ferretry/kernel/worker-db';
import { AsksDbFile } from '../../contract/v2/state.ts';
import { ASKS_SCHEMA } from '../lib/store/schema.ts';

serveWorkerDb({ def: AsksDbFile, schema: ASKS_SCHEMA });
