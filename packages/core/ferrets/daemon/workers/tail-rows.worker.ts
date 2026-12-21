/** The Tail host's database reader, on its own thread: read-only connections to the databases some harnesses keep (`tail/lib/rows-serve.ts`). */
import { isProbeStart } from '@ferretry/kernel/worker';
import { sqliteRows } from '../adapters/tail-rows-sqlite.ts';
import { serveRows, type RowsScope } from '../lib/tail-rows/port.ts';
import { createRowsServer } from '../lib/tail-rows/serve.ts';

serveRows(self as unknown as RowsScope, createRowsServer(sqliteRows), isProbeStart());
