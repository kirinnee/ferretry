import { serveEndpoints } from '@ferretry/kernel/manifest';
import { GitRepositoryEndpoints } from '../../../contract/index.ts';
import { accountOf } from '../../routes.ts';
import type { RepositoryService } from './service.ts';

/**
 * The repositories an account may see (a PERSON's routes: the manifest says caller person, minimum operator, the account list's
 * capability, never stored). Nothing is audited or logged: a private repository's name is not for a record.
 */
export function repositoryRoutes(service: RepositoryService) {
  return serveEndpoints(GitRepositoryEndpoints, {
    read: async ({ params }) => await service.read(accountOf(params.id)),
    refresh: async ({ params }) => await service.refresh(accountOf(params.id)),
    // read-scoped: none — answers repository names (and their owners) of one account's own list; no file, command output or conversation text of a ferret goes through it
    search: async ({ params, body }) => await service.search(accountOf(params.id), body.words),
  });
}
