import { ApiError, type ApiResponse, type CallContext, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import { type AuditActor, HostsViewSchema, LocalHostBodySchema, type EnrollRefusal } from '../../../contract/index.ts';
import { auditActorOf } from '../audit/policy.ts';
import type { HostRegistry } from './registry.ts';

/** Bounds a body to what a host name and key need. */
const BODY_MAX_BYTES = 4 * 1024;

const REFUSAL_SENTENCES: Readonly<Record<EnrollRefusal, readonly [number, string]>> = {
  'reserved-name': [422, 'that name is one this log keeps for something else; choose another'],
  'key-in-use': [409, 'this key is already paired as a host'],
  'too-many': [409, 'this machine already has the most paired hosts it keeps; revoke one first'],
  'not-saved': [503, 'the host could not be saved, so nothing was paired'],
};

/** The audit actor a call stands for, from the credential admission derived — never from anything the caller sent. */
const actorOf = (call: CallContext): AuditActor => auditActorOf(call.credential);

/** The handlers for Gate's three host routes. */
export function hostRoutes(registry: HostRegistry) {
  return {
    'GET /v1/hosts': async (): Promise<ApiResponse> =>
      jsonResponse(HostsViewSchema.parse({ hosts: await registry.list() })),

    'DELETE /v1/hosts/:id': async (call: CallContext): Promise<ApiResponse> => {
      const id = decodeParameter(call.params.get('id') ?? '');
      if (id === undefined || (await registry.revoke(id, actorOf(call))) === 'unknown')
        throw new ApiError(404, 'no paired host has this id', 'host_not_found');
      return jsonResponse({ revoked: id });
    },

    // `privilegedOnly`: only the admin token through the local listener reaches it (`arrivedOnHost`, decided by the
    // carrier). No peer address, `Host` header or URL is read.
    'POST /v1/hosts/local': async (call: CallContext): Promise<ApiResponse> => {
      let body: unknown;
      try {
        body = JSON.parse(await call.request.text(BODY_MAX_BYTES));
      } catch {
        throw new ApiError(400, 'the request body is not JSON', 'invalid_json');
      }
      const parsed = LocalHostBodySchema.safeParse(body);
      if (!parsed.success) throw new ApiError(422, 'the request body is not a host name and key', 'invalid_body');
      const enrolled = await registry.enrollLocal(parsed.data, actorOf(call));
      if (enrolled.ok) return jsonResponse(enrolled.host);
      const [status, sentence] = REFUSAL_SENTENCES[enrolled.refusal];
      throw new ApiError(status, sentence, 'host_refused');
    },
  };
}
