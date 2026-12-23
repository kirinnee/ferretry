/**
 * The route-test harness: today's helpers by name, over the new handler map. A request is matched against the
 * manifest's own descriptors (the kernel's route table), admitted by Gate's stand-in admission with a Gate standing,
 * and handed to the handler, so a case still reads as today's: who calls, what they send, what comes back.
 *
 * A caller is a standing now, not headers: the owner's CLI and app hold the admin token, a ferret its own token, a
 * paired device its key. A case may still add real headers (`x-ferretry-…`) beside the caller.
 */
import {
  deviceStanding,
  ferretStanding,
  ownerStanding,
  StandInAdmission,
  wardenStanding,
} from '@ferretry/core-gate/contract/testing';
import {
  ApiError,
  type ApiRequest,
  type ApiResponse,
  type CallStanding,
  errorResponse,
  type FerretId,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { owner, RouteTable, testArrival } from '@ferretry/kernel/testing';
import manifest from '../../../../manifest.ts';

/** The human's CLI: the admin token at the machine. */
export const human: CallStanding = ownerStanding('cli');
/** A ferret, on its own token. */
export const agentIn = (sessionId: string): CallStanding => ferretStanding(sessionId as FerretId);
/** A paired device. */
export const device = (id = 'phone'): CallStanding => deviceStanding(id);
/** The warden token. */
export const warden: CallStanding = wardenStanding('w1' as FerretId);

export interface RequestOverrides {
  readonly method?: string;
  readonly path?: string;
  /** Who calls (a standing), with any real request headers beside it. */
  readonly headers?: CallStanding | Readonly<Record<string, unknown>>;
  readonly body?: string;
  /** The daemon build the dispatcher would stamp on the request. */
  readonly build?: string;
  readonly query?: readonly (readonly [string, string])[];
  /** Send no `x-fy-request-id`. A client always sends one (a fresh one per call), so the harness does unless this says not. */
  readonly withoutRequestId?: true;
}

const STANDING_KEYS = new Set([
  'actor',
  'credential',
  'presentation',
  'governance',
  'wardenRemedy',
  'spendStepUp',
  'spendFreshStepUp',
  'claimFreshStepUp',
  'claimStoredProof',
]);

/** Splits what a case passed as `headers` into the caller's standing and the real headers. */
function callerOf(given: RequestOverrides['headers']): {
  standing: CallStanding | undefined;
  headers: Map<string, string>;
} {
  const headers = new Map<string, string>();
  if (given === NO_CALLER) return { standing: undefined, headers };
  const standing: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given ?? human)) {
    if (STANDING_KEYS.has(key)) standing[key] = value;
    else if (typeof value === 'string') headers.set(key.toLowerCase(), value);
  }
  return { standing: Object.keys(standing).length === 0 ? human : (standing as CallStanding), headers };
}

/** Dispatches requests to these handlers as the daemon would: route table, admission, handler, error answer. */
/**
 * Many tests make several topics with one title through the route. A ferret's topic that repeats its own open one is refused (the near
 * check), so a fixture says it is a different one, unless the test opts back in with the header `x-test-near: on`.
 */
const request0 = (overrides: RequestOverrides): { method: string; path: string; near: boolean } => ({
  method: overrides.method ?? 'GET',
  path: overrides.path ?? '/',
  near: JSON.stringify(overrides.headers ?? {}).includes('x-test-near'),
});
const withFixtureReason = (request: { method: string; path: string; near: boolean }, body: string): string => {
  if (request.method !== 'POST' || request.path !== '/v1/topics' || request.near || body === '') return body;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    return parsed.newItem === undefined ? JSON.stringify({ ...parsed, newItem: { reason: 'a fixture topic' } }) : body;
  } catch {
    return body;
  }
};

export function routeDispatcher(handlers: Readonly<Record<string, RouteHandler>>) {
  const declared = (manifest.actions?.routes ?? []).filter(route => handlers[route.key] !== undefined);
  const table = new RouteTable(declared);
  return async (overrides: RequestOverrides = {}): Promise<ApiResponse> => {
    const { standing, headers } = callerOf(overrides.headers);
    if (overrides.withoutRequestId !== true && !headers.has('x-fy-request-id'))
      headers.set('x-fy-request-id', crypto.randomUUID());
    const query = new Map<string, string[]>();
    for (const [key, value] of overrides.query ?? []) query.set(key, [...(query.get(key) ?? []), value]);
    const request: ApiRequest = {
      method: overrides.method ?? 'GET',
      path: overrides.path ?? '/',
      query,
      headers,
      arrival: testArrival(owner()),
      text: async () => withFixtureReason(request0(overrides), overrides.body ?? ''),
      ...(overrides.build === undefined ? {} : { build: overrides.build }),
    };
    const found = table.lookup(request.method, request.path);
    if (found.kind === 'not-found') return errorResponse(404, 'not found', 'not_found');
    if (found.kind === 'method-not-allowed') return errorResponse(405, 'method not allowed', 'method_not_allowed');
    const decision = new StandInAdmission(() => standing).admit({
      table: 'route',
      descriptor: found.route,
      request,
      params: found.params,
    });
    if (decision.outcome === 'refused') return decision.response;
    const handler = handlers[found.route.key];
    if (handler === undefined) return errorResponse(404, 'not found', 'not_found');
    let response: ApiResponse;
    try {
      response = await handler({ request, params: found.params, ...(standing ?? {}) });
    } catch (error) {
      // As the kernel's dispatcher: a refusal is answered as itself, anything else is the daemon's fault.
      response =
        error instanceof ApiError
          ? errorResponse(error.status, error.message, error.code, error.extra)
          : errorResponse(500, 'the daemon failed to handle this request', 'internal_error');
    }
    return found.route.noStore === true
      ? { ...response, headers: new Map([...response.headers, ['cache-control', 'no-store']]) }
      : response;
  };
}

export function jsonBody(response: ApiResponse): Record<string, unknown> {
  return JSON.parse(response.body) as Record<string, unknown>;
}

/** No credential at all: Gate answers 401. */
export const NO_CALLER = { [Symbol.for('no-caller')]: true } as const;
