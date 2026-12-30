/**
 * The routes of the own accounts of a tool that signs in by itself: the list for whoever reads the logins, the changes for a person who
 * may set this computer up. Each change asks a paired device for its passkey before anything is written, as a sign-in does; switching an
 * account off is the stricter side and asks nobody. No answer says where an account's folder is.
 */
import { openLooseningAct } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  LoginIdSchema,
  mayReadEmail,
  ToolLoginAddSchema,
  type ToolLoginChanged,
  ToolLoginChangedSchema,
  ToolLoginEditSchema,
  ToolLoginListSchema,
} from '../../../contract/index.ts';
import { ToolLoginRefusal, type ToolLoginService } from '../tool-logins/service.ts';
import { parseBody } from './body.ts';

const loginId = (params: ReadonlyMap<string, string>): string => {
  const id = LoginIdSchema.safeParse(decodeParameter(params.get('loginId') ?? ''));
  if (!id.success) throw new ApiError(400, 'the login id in the path is not usable', 'bad_request');
  return id.data;
};

async function answered<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ToolLoginRefusal)
      throw new ApiError(error.code === 'tool_login_unknown' ? 404 : 409, error.message, error.code);
    throw error;
  }
}

/** One change inside the ONE act the person allowed: without their yes nothing is written. */
async function acting(call: CallContext, what: string, work: () => Promise<ToolLoginChanged>) {
  const act = openLooseningAct(call, what);
  if ('refused' in act) return act.refused;
  try {
    return jsonResponse(ToolLoginChangedSchema.parse(await answered(work)));
  } finally {
    act.end();
  }
}

export function toolLoginRoutes(
  service: Pick<ToolLoginService, 'list' | 'assertNew' | 'add' | 'edit' | 'assertFree' | 'remove'>,
) {
  return {
    'GET /v1/logins/tool': (async call => {
      const list = ToolLoginListSchema.parse(await service.list());
      return jsonResponse(
        mayReadEmail(call)
          ? list
          : { ...list, toolLogins: list.toolLogins.map(({ label: _label, ...login }) => login) },
      );
    }) satisfies RouteHandler,
    'POST /v1/logins/tool': (async call => {
      const body = await parseBody(call.request, ToolLoginAddSchema);
      return await answered(async () => {
        // As a removal: what cannot be made is refused before anybody is asked for a passkey.
        await service.assertNew(body);
        return await acting(call, 'add an account', async () => await service.add(body));
      });
    }) satisfies RouteHandler,
    'PATCH /v1/logins/tool/:loginId': (async call => {
      const id = loginId(call.params);
      const edit = await parseBody(call.request, ToolLoginEditSchema);
      const work = async () => await service.edit(id, edit);
      const offAlone = edit.disabled === true && edit.label === undefined;
      return offAlone
        ? jsonResponse(ToolLoginChangedSchema.parse(await answered(work)))
        : await acting(call, 'change this account', work);
    }) satisfies RouteHandler,
    'DELETE /v1/logins/tool/:loginId': (async call => {
      const id = loginId(call.params);
      return await answered(async () => {
        // A removal that cannot be made is refused before anybody is asked for a passkey.
        await service.assertFree(id);
        return await acting(call, 'remove this account', async () => await service.remove(id));
      });
    }) satisfies RouteHandler,
  };
}
