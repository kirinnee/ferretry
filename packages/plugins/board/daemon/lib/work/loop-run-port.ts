/**
 * WHO IS HANDED THE LOOP-RUN OPERATION: the Loops plugin, and nobody else. The kernel builds the board port for each plugin that asks
 * for it and names that plugin itself, so this is no claim of the caller. Every other plugin gets the port without the operation.
 */
import { perNeeder, type PerNeeder } from '@ferretry/kernel/manifest';
import type { BoardApi } from '../../../contract/index.ts';
import type { LoopRunService } from './loop-run-service.ts';
import type { Settle } from './work-outcomes.ts';

const LOOPS = 'loops';

export const boardPortFor = (api: BoardApi, runs: Pick<LoopRunService, 'make'>, settle: Settle): PerNeeder<BoardApi> =>
  perNeeder(needer =>
    needer.id === LOOPS && api.work !== undefined
      ? {
          ...api,
          work: { ...api.work, loopRun: async asked => await settle(async () => await runs.make(asked)) },
        }
      : api,
  );
