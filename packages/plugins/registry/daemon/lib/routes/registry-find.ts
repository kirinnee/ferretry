/**
 * `GET /v1/registry-find`: one search over many lists, one page at a time. A read: it changes nothing and calls no list.
 *
 * It sits on `fleet.use`, as the list of installs does. This machine's OWN registries are part of the answer only for a
 * caller who may also read them (`sharing.use`, as `GET /v1/registries` asks); for any other they are not there.
 */
import { CAPABILITIES } from '@ferretry/core-gate/contract';
import { ApiError, type CapabilityDemand, jsonResponse, queryValue } from '@ferretry/kernel/contract';
import { type RegistryFindAnswer, type RegistryFindQuery, RegistryFindQuerySchema } from '../../../contract/find.ts';
import { FindIndexUnavailable } from '../find/port.ts';
import { FindCursorRefused } from '../find/service.ts';
import type { ApiRoute, RouteContext } from '../http.ts';

export interface RegistryFindSubsystem {
  search(query: RegistryFindQuery, includeYours: boolean): Promise<RegistryFindAnswer>;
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

export function registryFindRoutes(find: RegistryFindSubsystem): readonly ApiRoute[] {
  return [
    {
      method: 'GET',
      path: '/v1/registry-find',
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_USE,
      noStore: true,
      handle: async context => {
        const query = queryOf(context);
        const mayReadOwn = context.governance?.decide(SHARING_USE).allowed === true;
        try {
          return jsonResponse(await find.search(query, mayReadOwn));
        } catch (error) {
          if (error instanceof FindCursorRefused) throw new ApiError(400, error.message, 'invalid_cursor');
          if (error instanceof FindIndexUnavailable)
            throw new ApiError(503, 'search is not ready; try again in a moment', 'find_unavailable');
          throw error;
        }
      },
    },
  ];
}
