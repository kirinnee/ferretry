/** The Ferrets reservations database, on its own thread: one call (`serveWorkerDb`), no tables of its own (`requests` is the ledger). */
import { serveWorkerDb } from '@ferretry/kernel/worker-db';
import { ReservationsFile } from '../../contract/index.ts';

serveWorkerDb({ def: ReservationsFile });
