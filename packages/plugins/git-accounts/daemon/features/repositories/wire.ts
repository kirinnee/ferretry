import type { Instant } from '@ferretry/std';
import { epochMs } from '@ferretry/std';
import type { GitAccountsService } from '../../lib/service.ts';
import { RepositoryService } from './service.ts';

/** The repository list over the accounts service: held in memory only; a person's routes (`routes.ts`) read it. */
export function repositoryService(accounts: GitAccountsService, clock: { now(): Instant }): RepositoryService {
  return new RepositoryService({
    accounts: {
      find: async id => await accounts.find(id),
      api: async (id, call) => await accounts.api(id, call),
      signInEpoch: id => accounts.signInEpoch(id),
    },
    now: () => epochMs(clock.now()),
  });
}
