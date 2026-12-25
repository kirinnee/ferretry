import { ferretOf, OWNER_ONLY_CODE } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import {
  GIT_ACCOUNT_CODES,
  GitMergeGrantEndpoints,
  MERGE_GRANTS_ENDED,
  MERGE_GRANTS_ENDED_WITHOUT_TOPICS,
  MergeGrantFerretSchema,
} from '../../../contract/index.ts';
import type { EndedGrants } from './grants.ts';

/** What Ferrets says an id or a callsign addresses (`FerretsApi.resolve`), as far as a grant needs. */
type FerretReference =
  | { readonly kind: 'ferret'; readonly id: string }
  | { readonly kind: 'ambiguous'; readonly message: string }
  | { readonly kind: 'unknown' };

export interface MergeGrantRouteDeps {
  readonly grants: Pick<EndedGrants, 'list' | 'remove'>;
  readonly resolve: (reference: string) => Promise<FerretReference>;
  /** Whether the Topics plugin is on, asked at each call. Absent: on. */
  readonly topicsLive?: () => boolean;
}

/**
 * The old per-session merge grants: `GET|PUT|DELETE /v1/git-accounts/merge-grants[/:ferret]`. A grant can no longer be given
 * (`PUT` says what replaced it); the list and the delete are for the records written before. The manifest makes each a
 * person's route; the handler refuses a ferret again.
 */
export function mergeGrantRoutes(deps: MergeGrantRouteDeps) {
  const ownerOnly = (call: CallContext): void => {
    if (ferretOf(call) !== undefined)
      throw new ApiError(403, 'Only the owner can read or delete the old merge grants.', OWNER_ONLY_CODE);
  };
  const answer = async () => ({ grants: [...(await deps.grants.list())] });
  const ferretOfCall = async (reference: string): Promise<string> => {
    const found = await deps.resolve(reference);
    if (found.kind === 'ambiguous') throw new ApiError(409, found.message, GIT_ACCOUNT_CODES.invalidRequest);
    if (found.kind === 'ferret') return found.id;
    // A delete must reach a record whose ferret Ferrets no longer lists, by the id it was filed under.
    if (MergeGrantFerretSchema.safeParse(reference).success) return reference;
    throw new ApiError(404, 'No ferret has that id or callsign.', GIT_ACCOUNT_CODES.invalidRequest);
  };
  return serveEndpoints(GitMergeGrantEndpoints, {
    grants: async ({ call }) => {
      ownerOnly(call);
      return await answer();
    },
    grant: async ({ call }) => {
      ownerOnly(call);
      throw new ApiError(
        410,
        deps.topicsLive?.() === false ? MERGE_GRANTS_ENDED_WITHOUT_TOPICS : MERGE_GRANTS_ENDED,
        GIT_ACCOUNT_CODES.invalidRequest,
      );
    },
    revoke: async ({ call, params }) => {
      ownerOnly(call);
      await deps.grants.remove(await ferretOfCall(params.ferret));
      return await answer();
    },
  });
}
