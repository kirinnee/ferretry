/**
 * Builds the round records of the loops daemon (E9): the `RoundStore` over the loops database and the `RoundsService` that
 * takes a reviewer's findings and verdicts. The loop that drives the rounds is built in `rounds/wiring.ts`.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { RoundAuthority } from './round-authority.ts';
import { RoundStore } from './round-store.ts';
import { RoundsService } from './rounds-service.ts';
import type { LoopsStore } from './store.ts';

export interface RoundRecords {
  readonly rounds: RoundStore;
  readonly service: RoundsService;
}

export function buildRoundRecords(input: {
  readonly db: WorkerDb;
  readonly store: LoopsStore;
  readonly ferrets: Pick<FerretsApi, 'get'>;
  readonly nowMs: () => number;
}): RoundRecords {
  const rounds = new RoundStore(input.store, input.db);
  const service = new RoundsService({
    store: rounds,
    authority: new RoundAuthority({
      roleOf: (task, round, ferret) => rounds.roleOf(task, round, ferret),
      parentOf: async ferret => (await input.ferrets.get(ferret as FerretId))?.parent,
    }),
  });
  return { rounds, service };
}
