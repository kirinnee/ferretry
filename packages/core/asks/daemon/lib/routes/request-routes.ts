import {
  type ApiResponse,
  type CallContext,
  NoEffectError,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { AskIdSchema, EndReasonSchema, PromoteSchema, isOwner } from '../../../contract/v2/index.ts';
import { z } from 'zod';
import type { RequestsService } from '../requests/service.ts';
import { actorId, refusal, requestIdOf } from './ask-routes.ts';
import { ownerDoorRefusal, type SubFerretDirectory } from '../sub-ferret/index.ts';
import { parseBody } from './body.ts';

type Call = CallContext;

const EndSchema = z.strictObject({ reason: EndReasonSchema });

const pathId = (call: Call): string => {
  const parsed = AskIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
  if (!parsed.success) throw new NoEffectError(400, 'the id in the path is not an ask id', 'invalid');
  return parsed.data;
};

/**
 * The Request routes: the stack the Requests modal and the list draw (the owner's alone), a lead's one-time promotion of a ferret's raise,
 * and the end of a Request whose cause ended. `service` acts as the `asks` transport; the rules (who may promote, who may close) are the
 * service's and the store's own.
 */
export function requestRoutes(
  service: RequestsService,
  /** Who started whom, and Ferretry's own item: a lead that works by itself may not promote an agenda to the owner ({@link ownerDoorRefusal}). */
  subFerrets?: SubFerretDirectory,
  passToOwner?: (ferret: string, question: string) => Promise<unknown>,
) {
  const guarded =
    (handle: (call: Call) => Promise<ApiResponse>): RouteHandler =>
    async call => {
      try {
        return await handle(call);
      } catch (error) {
        return refusal(error);
      }
    };
  return {
    'GET /v1/requests': guarded(async call => {
      if (!isOwner(actorId(call))) throw new NoEffectError(404, 'not found', 'not-found');
      return jsonResponse({ rows: await service.list() });
    }),
    'POST /v1/agendas/:id/promote': guarded(async call => {
      const by = actorId(call);
      if (subFerrets !== undefined && !isOwner(by)) {
        const quiet = await ownerDoorRefusal(
          subFerrets,
          by,
          {
            words: `The agenda ^${pathId(call)} that your helper wrote needs the owner; you asked for it to become a Request.`,
          },
          passToOwner,
        );
        if (quiet !== null) throw new NoEffectError(403, quiet, 'forbidden');
      }
      const body = await parseBody(call.request, PromoteSchema);
      return jsonResponse(
        await service.promote('asks', pathId(call) as never, body, { requestId: requestIdOf(call), by: actorId(call) }),
      );
    }),
    'POST /v1/requests/:id/end': guarded(async call => {
      const body = await parseBody(call.request, EndSchema);
      return jsonResponse(
        await service.end('asks', pathId(call) as never, body.reason, {
          requestId: requestIdOf(call),
          by: actorId(call),
        }),
      );
    }),
  } as const;
}
