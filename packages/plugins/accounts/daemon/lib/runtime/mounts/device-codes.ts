import { ApiError, type ApiResponse, jsonResponse } from '@ferretry/kernel/contract';
import { type DeviceCode, DeviceCodeListSchema, DeviceCodeSchema } from '../../../../contract/routes/index.ts';
import { DeviceCodeIdSchema } from '../../../../contract/wire.ts';
import { type RouteContext, ownerActorOf, refusedAccountNames } from '../../http/grants.ts';
import type { MountedRoute } from '../../http/routes.ts';
import type { DeviceCodeService } from '../../device-codes/service.ts';

/**
 * THE OWNER'S ROUTES FOR DEVICE CODES (W3-2): read the requests the cards are drawn from, and "Not me". Every route is a person's:
 * a ferret's credential is refused `owner_only` before a path is read, so the code reaches the owner and no one else. Without
 * `secrets.use` the account is left out, as for a phone approval. There is no route that approves: the owner approves on
 * their phone, at the service.
 */

const FERRET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function paramsOf(context: RouteContext): { ferret: string; id: string } {
  const ferret = context.params.get('ferretId') ?? '';
  const id = DeviceCodeIdSchema.safeParse(context.params.get('requestId') ?? '');
  if (!FERRET.test(ferret) || !id.success)
    throw new ApiError(400, 'the request in the path is not usable', 'bad_request');
  return { ferret, id: id.data };
}

export function deviceCodeRoutes(service: DeviceCodeService): readonly MountedRoute[] {
  const shown = (context: RouteContext, request: DeviceCode): DeviceCode => {
    const { account: _account, ...rest } = request;
    return DeviceCodeSchema.parse(
      refusedAccountNames(context, 'read the account a device code is for') === undefined ? request : rest,
    );
  };
  return [
    {
      method: 'GET',
      path: '/v1/device-codes',
      handle: async (context): Promise<ApiResponse> => {
        ownerActorOf(context, 'sees a device code');
        return jsonResponse(DeviceCodeListSchema.parse({ requests: service.list().map(each => shown(context, each)) }));
      },
    },
    {
      method: 'POST',
      path: '/v1/ferrets/:ferretId/device-codes/:requestId/dismiss',
      handle: async (context): Promise<ApiResponse> => {
        ownerActorOf(context, 'answers a device code');
        const { ferret, id } = paramsOf(context);
        const done = await service.dismiss(ferret, id);
        if (done === undefined) throw new ApiError(404, 'there is no such device-code request', 'not_found');
        return jsonResponse(shown(context, done));
      },
    },
  ];
}
