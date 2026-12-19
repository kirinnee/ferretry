import { serveWorkerDb } from '../../../../worker-db/index.ts';
import { UPGRADE_SCHEMA, upgradeStoreFailing } from './worker-db-upgrade-store.ts';

serveWorkerDb({ def: upgradeStoreFailing(), schema: UPGRADE_SCHEMA });
