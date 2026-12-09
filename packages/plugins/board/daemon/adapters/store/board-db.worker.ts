/** The board's database worker: one call. Its file stem is how a compiled binary finds it (`workers: ['board-db']`). */
import { serveWorkerDb } from '@ferretry/kernel/worker-db';
import { BoardDbFile } from '../../../contract/board-db.ts';
import { BOARD_DB_SCHEMA } from './board-db-schema.ts';

serveWorkerDb({ def: BoardDbFile, schema: BOARD_DB_SCHEMA });
