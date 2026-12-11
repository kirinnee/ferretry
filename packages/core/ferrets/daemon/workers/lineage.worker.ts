/** The Ferrets lineage database, on its own thread: one call. The table is append-only (CORE-9a): add by appending. */
import { serveWorkerDb } from '@ferretry/kernel/worker-db';
import { LineageFile } from '../../contract/index.ts';
import { LINEAGE_SCHEMA } from '../lib/registry/lineage-schema.ts';

serveWorkerDb({ def: LineageFile, schema: LINEAGE_SCHEMA });
