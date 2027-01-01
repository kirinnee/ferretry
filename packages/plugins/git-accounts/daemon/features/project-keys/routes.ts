import { ApiError } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { GIT_ACCOUNT_CODES, GitKeyEndpoints, GitKeyKindSchema } from '../../../contract/index.ts';
import { accountOf } from '../../routes.ts';
import type { GpgKeyService } from '../gpg-keys/service.ts';
import type { ProjectKeyService } from './service.ts';

/**
 * `GET /v1/git-accounts/project-keys`: the keys Ferretry made for projects, what is waiting to be deleted at the host, and
 * the keys that should exist and could not be made. Public facts only.
 * `POST /v1/git-accounts/:id/keys` and `DELETE /v1/git-accounts/:id/keys/:purpose`: an account's GPG signing key.
 */
export function keyRoutes(projectKeys: ProjectKeyService, gpg: GpgKeyService, changed: () => Promise<void>) {
  /** What a ferret that runs signs with follows the key, also when only a part of the act went through. */
  const then = async <T>(act: Promise<T>): Promise<T> => await act.finally(() => void changed());
  return serveEndpoints(GitKeyEndpoints, {
    projectKeys: async () => await projectKeys.read(),
    createKey: async ({ params, body }) => await then(gpg.create(accountOf(params.id), body)),
    removeKey: async ({ params }) => {
      const kind = GitKeyKindSchema.safeParse(params.purpose);
      if (!kind.success || kind.data !== 'signing')
        throw new ApiError(
          404,
          'only the signing key of an account can be removed here',
          GIT_ACCOUNT_CODES.invalidRequest,
        );
      return await then(gpg.remove(accountOf(params.id)));
    },
  });
}
