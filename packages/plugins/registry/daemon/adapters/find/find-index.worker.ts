/** The search index's worker: one call. Its file stem is how a compiled binary finds it (`workers: ['find-index']`). */
import { isProbeStart, workerState } from '@ferretry/kernel/worker';
import { RegistryFindIndexState } from '../../../contract/storage.ts';
import { openFindStore } from './index-store.ts';
import { type FindWorkerSelf, serveFindIndex } from './wire.ts';

declare const self: FindWorkerSelf;

serveFindIndex(self, isProbeStart(), () => openFindStore(workerState().sqlite(RegistryFindIndexState)));
