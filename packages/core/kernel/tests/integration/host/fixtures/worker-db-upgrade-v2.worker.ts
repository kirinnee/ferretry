import { serveWorkerDb } from '../../../../worker-db/index.ts';
import { UPGRADE_SCHEMA, upgradeStoreV2 } from './worker-db-upgrade-store.ts';

serveWorkerDb({ def: upgradeStoreV2(500), schema: UPGRADE_SCHEMA });
