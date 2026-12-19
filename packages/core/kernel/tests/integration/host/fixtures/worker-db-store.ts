/** The one def the worker-db tests share: a plugin's store with one table of its own. */
import { defineState } from '../../../../contract/index.ts';

export const WorkerDbStore = defineState({ name: 'wdb', path: 'wdb.sqlite', store: 'sqlite', format: 1 });
export const WORKER_DB_SCHEMA: readonly string[] = ['CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT NOT NULL)'];
