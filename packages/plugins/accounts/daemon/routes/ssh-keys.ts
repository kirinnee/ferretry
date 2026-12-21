/**
 * The routes of an SSH key account (W3-3b). The owner's are written through {@link owned}: a ferret is refused before the body is
 * read. The ferret's one door is `POST /v1/ssh-plan`: it answers the command to run, never a key, and a caller that is not a
 * ferret is refused (the owner at a shell has no shim, and no ferret to ask for).
 */
import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import { ApiError, type ApiResponse, type CallContext, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import {
  AddSshServerRequestSchema,
  AnswerSshGrantRequestSchema,
  PinHostKeyRequestSchema,
  PutSshKeyRequestSchema,
  SshGrantAnswerSchema,
  SshGrantListSchema,
  SshPlanAnswerSchema,
  SshPlanRequestSchema,
  SshServerIdSchema,
} from '../../contract/routes/index.ts';
import { parseBody } from '../lib/body.ts';
import type { SshGrants } from '../lib/ssh-keys/grants.ts';
import type { SshKeyService } from '../lib/ssh-keys/service.ts';
import type { SshUse } from '../lib/ssh-keys/use.ts';
import { owned, pathAccountId } from './accounts.ts';

type Handler = (call: CallContext) => Promise<ApiResponse>;

export interface SshRouteDeps {
  readonly keys: SshKeyService;
  readonly use: SshUse;
  readonly grants: SshGrants;
}

function pathServerId(call: CallContext) {
  const parsed = SshServerIdSchema.safeParse(decodeParameter(call.params.get('server') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(400, 'the server in the path is not usable', 'invalid_server');
  return parsed.data;
}

export function sshKeyRoutes(deps: SshRouteDeps) {
  return {
    'POST /v1/accounts/:id/ssh-key': owned(
      'put an SSH key on an account',
      async call => await deps.keys.putKey(pathAccountId(call), await parseBody(call.request, PutSshKeyRequestSchema)),
    ),
    'POST /v1/accounts/:id/ssh-servers': owned('add a server to an SSH key', async call => {
      const { target } = await parseBody(call.request, AddSshServerRequestSchema);
      return await deps.keys.addServer(pathAccountId(call), target);
    }),
    'DELETE /v1/accounts/:id/ssh-servers/:server': owned(
      'remove a server from an SSH key',
      async call => await deps.keys.removeServer(pathAccountId(call), pathServerId(call)),
    ),
    // The host keys the server shows now, for the owner to compare. It pins nothing.
    'GET /v1/accounts/:id/ssh-servers/:server/host-key': owned(
      'look at a server’s host key',
      async call => await deps.keys.lookAtHostKeys(pathAccountId(call), pathServerId(call)),
    ),
    // The owner pins the host key whose fingerprint they confirmed: only this act ever pins one.
    'PUT /v1/accounts/:id/ssh-servers/:server/pin': owned('pin a server’s host key', async call => {
      const { fingerprint } = await parseBody(call.request, PinHostKeyRequestSchema);
      return await deps.keys.pinHostKey(pathAccountId(call), pathServerId(call), fingerprint);
    }),
    'GET /v1/ssh-grants': owned('see the SSH key requests', async () =>
      SshGrantListSchema.parse({ cards: await deps.grants.cards() }),
    ),
    'POST /v1/ssh-grants/:ask/answer': owned('answer an SSH key request', async call => {
      const body = await parseBody(call.request, AnswerSshGrantRequestSchema);
      if (decodeParameter(call.params.get('ask') ?? '') !== body.ask)
        throw new ApiError(400, 'the request in the path is not the one answered', 'bad_request');
      return SshGrantAnswerSchema.parse({ kind: await deps.grants.answer(body.ask, body.revision, body.yes) });
    }),
    // A ferret's `ssh` asks what to run. Only a ferret asks: its callsign is the grant's and the audit's subject.
    'POST /v1/ssh-plan': (async call => {
      if (!isFerretCall(call)) throw new ApiError(403, 'only a ferret’s ssh asks for a plan', 'forbidden');
      const { argv } = await parseBody(call.request, SshPlanRequestSchema);
      const ferret = ferretOf(call);
      if (ferret === undefined) throw new ApiError(403, 'only a ferret’s ssh asks for a plan', 'forbidden');
      return jsonResponse(SshPlanAnswerSchema.parse(await deps.use.plan(ferret, argv)));
    }) satisfies Handler,
  };
}
