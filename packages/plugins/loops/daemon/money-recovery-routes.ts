import { serveEndpoints } from '@ferretry/kernel/manifest';
import { MoneyRecoveryEndpoints } from '../contract/money-recovery.ts';
import { restate } from './lib/restate.ts';
import type { moneyRecovery } from './lib/rounds/money-recovery.ts';

export const moneyRecoveryRoutes = (recovery: ReturnType<typeof moneyRecovery>) =>
  serveEndpoints(
    MoneyRecoveryEndpoints,
    {
      moneyRecovery: async ({ params }) => await recovery.read(params.key),
    },
    restate,
  );
