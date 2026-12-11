import { serveWorkerDb } from '../../../../worker-db/index.ts';
import { UPGRADE_SCHEMA, UpgradeStoreV1 } from './worker-db-upgrade-store.ts';

serveWorkerDb({ def: UpgradeStoreV1, schema: UPGRADE_SCHEMA });
