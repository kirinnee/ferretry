/** The designs' database worker: one call. Its file stem is how a compiled binary finds it (`workers: ['designs-db']`). */
import { serveWorkerDb } from '@ferretry/kernel/worker-db';
import { DesignsDbFile } from '../../../contract/designs-db.ts';
import { DESIGNS_DB_SCHEMA } from './designs-db-schema.ts';

serveWorkerDb({ def: DesignsDbFile, schema: DESIGNS_DB_SCHEMA });
