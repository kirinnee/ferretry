import { ferretOf, OWNER_ONLY_CODE } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  parseOptionalBody,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  GIT_ACCOUNT_CODES,
  MergeGrantFerretSchema,
  MergeGrantRequestSchema,
  MergeGrantsAnswerSchema,
} from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { MergeGrants } from './grants.ts';

const BODY_LIMIT = { maxBytes: 1024 } as const;

/** What Ferrets says an id or a callsign addresses (`FerretsApi.resolve`), as far as a grant needs. */
type FerretReference =
  | { readonly kind: 'ferret'; readonly id: string }
  | { readonly kind: 'ambiguous'; readonly message: string }
  | { readonly kind: 'unknown' };

export interface MergeGrantRouteDeps {
  readonly grants: Pick<MergeGrants, 'grant' | 'revoke' | 'list'>;
  readonly resolve: (reference: string) => Promise<FerretReference>;
  /** The project of a ferret's own folder, when it has one. */
  readonly projectOf: (ferret: string) => Promise<string | undefined>;
  readonly projectExists: (project: string) => Promise<boolean>;
}

/** The owner's name in the log and on a grant: `host`, or `device:<id>`. The same words an agenda answer carries. */
const ownerOf = (call: CallContext): string => {
  const actor = actorOf(call);
  return actor.kind === 'device' && actor.deviceId !== undefined ? `device:${actor.deviceId}` : actor.kind;
};

/**
 * The owner's per-session merge grants (point 21): `GET|PUT|DELETE /v1/git-accounts/merge-grants[/:ferret]`.
 * The manifest makes each a person's route behind `secrets.configure` (a passkey step-up from a paired device); the handler
 * refuses a ferret again, so a route table that is ever loosened still cannot let a ferret grant itself or another ferret.
 */
export function mergeGrantRoutes(deps: MergeGrantRouteDeps) {
  const ownerOnly = (call: CallContext): void => {
    if (ferretOf(call) !== undefined)
      throw new ApiError(403, 'Only the owner can grant or take back leave to merge.', OWNER_ONLY_CODE);
  };
  const answer = async (project?: string) =>
    jsonResponse(MergeGrantsAnswerSchema.parse({ grants: await deps.grants.list(project) }));
  const ferretOfCall = async (call: CallContext, strict: boolean): Promise<string> => {
    const reference = decodeParameter(call.params.get('ferret') ?? '') ?? '';
    const found = await deps.resolve(reference);
    if (found.kind === 'ambiguous') throw new ApiError(409, found.message, GIT_ACCOUNT_CODES.invalidRequest);
    if (found.kind === 'ferret') return found.id;
    // A revoke must reach a grant whose ferret Ferrets no longer lists, by the id the grant was filed under.
    if (!strict && MergeGrantFerretSchema.safeParse(reference).success) return reference;
    throw new ApiError(404, 'No ferret has that id or callsign.', GIT_ACCOUNT_CODES.invalidRequest);
  };
  return {
    'GET /v1/git-accounts/merge-grants': async (call: CallContext) => {
      ownerOnly(call);
      return await answer();
    },
    'PUT /v1/git-accounts/merge-grants/:ferret': async (call: CallContext) => {
      ownerOnly(call);
      const request = await parseOptionalBody(call.request, MergeGrantRequestSchema, BODY_LIMIT);
      const ferret = await ferretOfCall(call, true);
      const project = request.project ?? (await deps.projectOf(ferret));
      if (project === undefined)
        throw new ApiError(
          400,
          'Ferretry cannot tell which project this ferret works in. Name it with --project.',
          GIT_ACCOUNT_CODES.invalidRequest,
        );
      if (!(await deps.projectExists(project)))
        throw new ApiError(404, 'No project has that id.', GIT_ACCOUNT_CODES.invalidRequest);
      const granted = await deps.grants.grant(ferret, project, ownerOf(call));
      if (!granted.ok) throw new ApiError(granted.status, granted.sentence, GIT_ACCOUNT_CODES.invalidRequest);
      return await answer();
    },
    'DELETE /v1/git-accounts/merge-grants/:ferret': async (call: CallContext) => {
      ownerOnly(call);
      await deps.grants.revoke(await ferretOfCall(call, false));
      return await answer();
    },
  } satisfies Record<string, RouteHandler>;
}
