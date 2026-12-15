import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  GIT_ACCOUNT_CODES,
  GitAccountIdSchema,
  GitGpgKeyResultSchema,
  GitKeyKindSchema,
  GitKeyRemovedSchema,
  GitKeyRequestSchema,
  GitProjectKeysAnswerSchema,
  GPG_KEY_BLOCK_MAX,
} from '../../../contract/index.ts';
import type { GpgKeyService } from '../gpg-keys/service.ts';
import type { ProjectKeyService } from './service.ts';

/** A key request is a purpose, a format and, at most, one armored secret key to keep. */
const MAX_BODY_BYTES = GPG_KEY_BLOCK_MAX + 1024;

function accountOf(call: CallContext) {
  const id = GitAccountIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
  if (!id.success) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
  return id.data;
}

async function requestOf(call: CallContext) {
  let text: string;
  try {
    text = await call.request.text(MAX_BODY_BYTES);
  } catch {
    throw new ApiError(400, 'the request body could not be read', GIT_ACCOUNT_CODES.invalidRequest);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'the request body is not JSON', GIT_ACCOUNT_CODES.invalidRequest);
  }
  const parsed = GitKeyRequestSchema.safeParse(json);
  // The refusal names no value: a rejected body may hold a pasted private key.
  if (!parsed.success)
    throw new ApiError(
      400,
      'a key request is a GPG signing key: a purpose of signing, a format of gpg and an optional key block. SSH keys are made for each project, not asked for here',
      GIT_ACCOUNT_CODES.invalidRequest,
    );
  return parsed.data;
}

/**
 * `GET /v1/git-accounts/project-keys`: the keys Ferretry made for projects, what is waiting to be deleted at the host, and
 * the keys that should exist and could not be made. Public facts only.
 * `POST /v1/git-accounts/:id/keys` and `DELETE /v1/git-accounts/:id/keys/:purpose`: an account's GPG signing key.
 */
export function keyRoutes(projectKeys: ProjectKeyService, gpg: GpgKeyService) {
  return {
    'GET /v1/git-accounts/project-keys': async () =>
      jsonResponse(GitProjectKeysAnswerSchema.parse(await projectKeys.read())),
    'POST /v1/git-accounts/:id/keys': async (call: CallContext) => {
      const id = accountOf(call);
      const request = await requestOf(call);
      return jsonResponse(GitGpgKeyResultSchema.parse(await gpg.create(id, request)));
    },
    'DELETE /v1/git-accounts/:id/keys/:purpose': async (call: CallContext) => {
      const kind = GitKeyKindSchema.safeParse(decodeParameter(call.params.get('purpose') ?? ''));
      if (!kind.success || kind.data !== 'signing')
        throw new ApiError(
          404,
          'only the signing key of an account can be removed here',
          GIT_ACCOUNT_CODES.invalidRequest,
        );
      const id = accountOf(call);
      return jsonResponse(GitKeyRemovedSchema.parse(await gpg.remove(id)));
    },
  } satisfies Record<string, RouteHandler>;
}
