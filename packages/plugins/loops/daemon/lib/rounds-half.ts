/**
 * THE LOOPS HALF, built only when the `rounds` plugin asks for it (`RoundsHalfPort`): the loop files and their rows, the round runner and
 * its jobs, the routes and what the Board is told of a loop. Off, none of it exists: a run left from before stands still with every
 * row kept, and goes on when loops are switched on again.
 */
import type { PlacesApi } from '@ferretry/core-asks/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { PlacementApi } from '@ferretry/plugin-terminals/contract';
import type { RoundsHalf } from '../../contract/index.ts';
import { restate } from '../request.ts';
import { loopHandlers } from '../routes.ts';
import { createLoopsApi } from './api.ts';
import { courseSource } from './course-source.ts';
import { buildDefinitions } from './definitions/wiring.ts';
import { buildRoundRecords } from './round-records.ts';
import { runtimesHere } from './rounds/adapters.ts';
import { roundRolesSource } from './rounds/round-roles-source.ts';
import { buildRunsOn } from './rounds/runs-on.ts';
import { buildRounds } from './rounds/wiring.ts';
import { workDispatchTaker } from './rounds/work-dispatch-taker.ts';
import type { WatchService } from './watch/service.ts';

export function buildRoundsHalf(input: {
  readonly kernel: KernelPorts;
  readonly db: WorkerDb;
  readonly ferrets: FerretsApi;
  readonly watch: Pick<WatchService, 'show'>;
  readonly board: () => BoardApi | undefined;
  readonly asks: () => AsksApiV2 | undefined;
  readonly pulls: () => PullsApi | undefined;
  readonly conversation: () => ConversationApi | undefined;
  readonly placement: () => PlacementApi | undefined;
  readonly runtimes: () => RuntimesApi | undefined;
  readonly places: () => PlacesApi | undefined;
}): RoundsHalf {
  const { kernel, db, ferrets } = input;
  const definitions = buildDefinitions({ kernel, db, ferrets });
  const { store, reconciler, nowMs } = definitions;
  const records = buildRoundRecords({ db, store, ferrets, nowMs });
  // E10: the round runner. A plugin that is off answers its port with a throw, so a tick leaves a run where it is.
  const runner = buildRounds({ ...input, store, rounds: records.rounds, reconciler });
  records.service.bindPlaced(runner.placed);
  buildRunsOn({ kernel, runs: runner.runs, board: input.board });
  const api = createLoopsApi(definitions.service, store, nowMs, runner.judged);
  return {
    api,
    restate,
    handlers: loopHandlers({
      service: definitions.service,
      settings: definitions.settings,
      brake: definitions.brake,
      runs: async (id, cursor, limit) => await api.runs(id, { cursor, limit }),
      rounds: records.service,
      roundRuns: runner.service,
      detail: runner.detail,
    }),
    course: courseSource(records.rounds, runner.runs),
    roles: roundRolesSource(records.rounds, async () => await runtimesHere(input.runtimes)),
    dispatch: workDispatchTaker({
      get: async task => await runner.runs.get(task),
      stopRun: async (run, reason) => await runner.runner.stopRun(run, reason),
    }),
    loopNow: runner.loopNow,
    beforeListen: async () => {
      await reconciler.all();
    },
  };
}
