/** Feature routes meet here, after every service is built. */
import type { LoopsApi } from '../../contract/index.ts';
import { loopRoutes } from '../routes.ts';
import { moneyRoutes } from '../money-routes.ts';
import { moneyRecoveryRoutes } from '../money-recovery-routes.ts';
import type { buildDefinitions } from './definitions/wiring.ts';
import type { buildRoundRecords } from './round-records.ts';
import type { RoundsWiring } from './rounds/wiring.ts';
import type { buildWatches } from './watch/wiring.ts';

export function buildRoutes(input: {
  readonly definitions: ReturnType<typeof buildDefinitions>;
  readonly records: ReturnType<typeof buildRoundRecords>;
  readonly runner: RoundsWiring;
  readonly watches: ReturnType<typeof buildWatches>;
  readonly api: LoopsApi;
}) {
  const { definitions, records, runner, watches, api } = input;
  return {
    ...loopRoutes({
      service: definitions.service,
      settings: definitions.settings,
      brake: definitions.brake,
      runs: async (id, cursor, limit) => await api.runs(id, { cursor, limit }),
      rounds: records.service,
      roundRuns: runner.service,
      detail: runner.detail,
      watches: watches.service,
    }),
    ...moneyRoutes(runner.money),
    ...moneyRecoveryRoutes(runner.recovery),
  };
}
