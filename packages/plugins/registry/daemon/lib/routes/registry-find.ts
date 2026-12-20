/**
 * `GET /v1/registry-find`: one search over many lists, one page at a time, and `GET /v1/registry-find/:id`: one row and
 * where it opens. Both are reads: they change nothing and call no list.
 *
 * It sits on `fleet.use`, as the list of installs does. This machine's OWN registries are part of the answer only for a
 * caller who may also read them (`sharing.use`, as `GET /v1/registries` asks); for any other they are not there.
 */
import { CAPABILITIES } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type ApiResponse,
  type CapabilityDemand,
  decodeParameter,
  jsonResponse,
  queryValue,
} from '@ferretry/kernel/contract';
import {
  type RegistryFindAnswer,
  RegistryFindItemIdSchema,
  type RegistryFindOpened,
  type RegistryFindQuery,
  RegistryFindQuerySchema,
} from '../../../contract/find.ts';
import { FindIndexUnavailable } from '../find/port.ts';
import { FindCursorRefused } from '../find/service.ts';
import type { ApiRoute, RouteContext } from '../http.ts';

export interface RegistryFindSubsystem {
  search(query: RegistryFindQuery, includeYours: boolean): Promise<RegistryFindAnswer>;
  open(id: string, includeYours: boolean): Promise<RegistryFindOpened | undefined>;
}

const FLEET_USE = { capability: CAPABILITIES.fleet, axis: 'use' } as const satisfies CapabilityDemand;
const SHARING_USE = { capability: CAPABILITIES.sharing, axis: 'use' } as const satisfies CapabilityDemand;

const FIELDS = ['q', 'kind', 'list', 'installed', 'limit', 'cursor'] as const;

/** The query string as the schema's input: a field given empty is a field not given. */
function queryOf(context: RouteContext): RegistryFindQuery {
  const input: Record<string, string> = {};
  for (const field of FIELDS) {
    const value = queryValue(context.request, field);
    if (value !== undefined && value !== '') input[field] = value;
  }
  const parsed = RegistryFindQuerySchema.safeParse(input);
  if (parsed.success) return parsed.data;
  // The field's name only: what was typed is never echoed back.
  const field = parsed.error.issues[0]?.path.join('.') ?? 'query';
  throw new ApiError(400, `the search is not usable: check ${field}`, 'invalid_request');
}

/** Whether this caller may read this machine's own registries. */
const mayReadOwn = (context: RouteContext): boolean => context.governance?.decide(SHARING_USE).allowed === true;

/** Find's refusals in the HTTP vocabulary. */
async function answer(work: () => Promise<unknown>): Promise<ApiResponse> {
  try {
    return jsonResponse(await work());
  } catch (error) {
    if (error instanceof FindCursorRefused) throw new ApiError(400, error.message, 'invalid_cursor');
    if (error instanceof FindIndexUnavailable)
      throw new ApiError(503, 'search is not ready; try again in a moment', 'find_unavailable');
    throw error;
  }
}

const unknownItem = (): ApiError => new ApiError(404, 'search no longer has that item', 'find_item_unknown');

export function registryFindRoutes(find: RegistryFindSubsystem): readonly ApiRoute[] {
  const read = {
    method: 'GET',
    minimum: 'operator',
    caller: 'any',
    capability: FLEET_USE,
    noStore: true,
  } as const;
  return [
    {
      ...read,
      path: '/v1/registry-find',
      handle: async context => {
        const query = queryOf(context);
        return await answer(() => find.search(query, mayReadOwn(context)));
      },
    },
    {
      ...read,
      path: '/v1/registry-find/:id',
      handle: async context => {
        const id = RegistryFindItemIdSchema.safeParse(decodeParameter(context.params.get('id') ?? '') ?? '').data;
        if (id === undefined) throw unknownItem();
        return await answer(async () => {
          const found = await find.open(id, mayReadOwn(context));
          if (found === undefined) throw unknownItem();
          return found;
        });
      },
    },
  ];
}
