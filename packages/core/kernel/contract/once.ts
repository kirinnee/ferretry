/**
 * THE ONE EXACTLY-ONCE SURFACE (CORE-6d). A client sends `x-fy-request-id`; the KERNEL owns it. Routes, and the Process
 * bus's request ids (CORE-30a), follow this one rule set, and nothing else spells it:
 *
 * - **the id**: one id per logical call, reused on that call's own retries; a call to an `idempotent` route without a usable
 *   one is `400` and did nothing.
 * - **two stores, one contract** (`IdempotentRoute.via`): `'store'` — the route's data lives in a worker-db store, so the
 *   kernel hands the id INTO that store's transaction (`call.once`, {@link requestStamp}): the effect and the request row
 *   commit together or not at all, off-thread, and the kernel keeps no receipt. `'kernel'` — any other store: the kernel's own
 *   receipt (a `requests` row in `state/kernel/receipts.db`, also on a worker) is written `in-flight` before the effect and
 *   settled after it.
 * - **what is kept for an id (the 4xx rule)**: ONLY a 2xx answer, or an outcome-unknown (a throw, a 5xx, a worker timeout).
 *   A 4xx refusal is NEVER kept: the id is released, so the same id may be sent again once the cause is fixed.
 *   HANDLER DUTY: a 4xx means "nothing changed". A `via: 'store'` handler gets this for free when it answers 4xx after a
 *   mutation that rolled back (`stale`, a refusal inside the transaction) or before it; a `via: 'kernel'` handler must not
 *   change state and then answer 4xx, because the kernel cannot see the effect to keep it (it would run again).
 * - **caps (no global refusal)**: per caller only ({@link ONCE_CAPS}); a caller over its cap is `429` with a sentence and
 *   no other caller is affected. An id the caller already holds still replays.
 *
 * - **`via: 'store'` is the handler's duty, and checked**: `mutate` MUST be the sole effect of such a handler (two concurrent calls
 *   with one id both run the handler's code BEFORE the store's transaction picks a winner, so anything done outside `mutate`
 *   would run twice). The store's answer carries a `LedgerReceipt`; the handler copies it onto its 2xx answer
 *   (`ApiResponse.ledger`) and the kernel refuses a 2xx without the receipt of THIS call ({@link requireLedger}).
 *
 * A route that dedupes in its own ledger declares `naturallyIdempotent: '<reason>'` and names that ledger in the reason; it is
 * not converted to `idempotent`.
 */
import { type ApiRequest, type ApiResponse, errorResponse, jsonResponse } from './http.ts';
export type { LedgerReceipt } from './http.ts';

export const REQUEST_ID_HEADER = 'x-fy-request-id';
/** The header naming the read a client makes to learn what a call did when its answer was not kept. */
export const RECONCILE_HEADER = 'x-fy-reconcile';
export const REPLAYED_HEADER = 'x-fy-replayed';
/** What an id may be: a client's uuid or token, short. */
export const REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;

export const ONCE_CODES = {
  inFlight: 'in_flight',
  outcomeUnknown: 'outcome_unknown',
  reused: 'request_id_reused',
  missingId: 'missing_request_id',
  badId: 'invalid_request_id',
  callerFull: 'receipts_caller_full',
  unavailable: 'receipts_unavailable',
  receiptMissing: 'receipt_missing',
} as const;

/**
 * What the kernel hands a `via: 'store'` handler as `call.once`: who asked, which id, and the digest of THIS request (path,
 * query and the raw body bytes). The handler passes it to its store's `mutate` through {@link requestStamp}.
 */
export interface OnceStamp {
  readonly caller: string;
  readonly requestId: string;
  readonly digest: string;
}

/** The store's request stamp for this call: `result` is what a repeat answers ({@link storeResult}). */
export const requestStamp = (
  once: OnceStamp,
  result: string,
): { readonly caller: string; readonly requestId: string; readonly digest: string; readonly result: string } => ({
  ...once,
  result,
});

/**
 * The most ONE caller may hold, enforced inside every worker-db `mutate` (so both kinds share it). `windowHours` is the span
 * the rows count over: an id older than it no longer counts against the cap (the store still keeps it for its own retention).
 * A person is the host token, a paired device or the owner; every other caller (a ferret, a connector, the warden, an
 * anonymous one) gets the small cap, so a runaway ferret is refused alone and never takes the owner's room. (G: a ferret
 * at one write a minute holds 1,440 rows a day.)
 */
export const ONCE_CAPS = {
  ferret: { rows: 4_096, bytes: 1024 * 1024, windowHours: 24 },
  person: { rows: 20_000, bytes: 32 * 1024 * 1024, windowHours: 168 },
} as const;

/** Who may hold the long window: a person, never a ferret, the warden or a grant. */
export const isPerson = (caller: string): boolean =>
  caller === 'host' || caller === 'owner' || caller.startsWith('device:');

export const capsOf = (caller: string): (typeof ONCE_CAPS)[keyof typeof ONCE_CAPS] =>
  isPerson(caller) ? ONCE_CAPS.person : ONCE_CAPS.ferret;

/** Who sent a call: the credential Gate put on the call (never a header), else the kernel-stamped session principal. */
export function callerOf(standing: object | undefined, request: ApiRequest): string {
  const credential = (standing as { credential?: Record<string, unknown> } | undefined)?.credential;
  switch (credential?.tokenClass) {
    case 'admin':
      return 'host';
    case 'warden':
      return 'warden';
    case 'connector':
      return `connector:${String(credential.grant)}`;
    case 'ferret':
      return `ferret:${String(credential.ferret)}`;
    case 'device':
      return `device:${String((credential.principal as { holder?: unknown } | undefined)?.holder)}`;
    default:
      return request.principal === undefined
        ? 'anonymous'
        : `${request.principal.kind}:${String(request.principal.holder)}`;
  }
}

/** The id a call carries, or the refusal that did nothing (400, `noEffect`). */
export function readRequestId(
  request: ApiRequest,
): { readonly ok: true; readonly id: string } | { readonly ok: false; readonly response: ApiResponse } {
  const given = request.headers.get(REQUEST_ID_HEADER)?.trim() ?? '';
  if (given === '')
    return {
      ok: false,
      response: {
        ...errorResponse(
          400,
          `this request must carry ${REQUEST_ID_HEADER}: without it a resent request is applied twice`,
          ONCE_CODES.missingId,
        ),
        noEffect: true,
      },
    };
  if (!REQUEST_ID.test(given))
    return {
      ok: false,
      response: {
        ...errorResponse(400, `${REQUEST_ID_HEADER} is not a usable request id`, ONCE_CODES.badId),
        noEffect: true,
      },
    };
  return { ok: true, id: given };
}

/** The 4xx rule: only a 2xx answer is kept for an id. */
export const keepsAnswer = (status: number): boolean => status >= 200 && status < 300;

/** The 4xx rule's other half: an ordinary refusal (4xx) is released, never kept. */
export const isRefusal = (status: number): boolean => status >= 400 && status < 500;

/**
 * A `via: 'store'` handler's answer, checked: a 2xx must carry the store's receipt for THIS call's caller and id, else the
 * handler never put the id into its transaction and the route has no exactly-once. That is a bug in the handler, said at
 * once (500, a sentence naming the route) instead of leaving a duplicate to be found in the data.
 */
export function requireLedger(response: ApiResponse, once: OnceStamp, route: string): ApiResponse {
  if (!keepsAnswer(response.status)) return response;
  const { ledger } = response;
  if (ledger?.caller === once.caller && ledger.requestId === once.requestId) return response;
  return errorResponse(
    500,
    `${route} is a via:'store' route but answered without the store's receipt for this request id: its handler must pass call.once to mutate and copy the receipt onto its answer. This request may have changed something; read its reconcile route.`,
    ONCE_CODES.receiptMissing,
  );
}

/**
 * A repeat is the first answer again, marked: the header `x-fy-replayed: true`, and `replayed: true` in a JSON object body, so
 * a client that reads only the body can say "this was already done".
 */
export function markReplayed(response: ApiResponse): ApiResponse {
  let body = response.body;
  try {
    const parsed: unknown = JSON.parse(response.body);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
      body = JSON.stringify({ ...(parsed as Record<string, unknown>), replayed: true });
  } catch {
    // Not JSON: the header alone says it.
  }
  return { ...response, body, headers: new Map([...response.headers, [REPLAYED_HEADER, 'true']]) };
}

/** What a `via: 'store'` request row keeps, as the `result` text: the success's status and JSON body. */
export function storeResult(response: Pick<ApiResponse, 'status' | 'body'>): string {
  return JSON.stringify({ status: response.status, body: response.body });
}

/** A repeat of a `via: 'store'` request: the stored success again, marked replayed. */
export function replayedResponse(result: string): ApiResponse {
  let status = 200;
  let body = result;
  try {
    const parsed = JSON.parse(result) as { status?: unknown; body?: unknown };
    if (typeof parsed.status === 'number' && typeof parsed.body === 'string') {
      status = parsed.status;
      body = parsed.body;
    }
  } catch {
    // A result a handler stored by its own spelling: answered as it is.
  }
  return markReplayed(jsonResponseText(status, body));
}

const jsonResponseText = (status: number, body: string): ApiResponse => ({
  ...jsonResponse({}, status),
  body,
});

/** The answer a repeat gets when the first attempt may have happened and nobody can say how it ended. */
export function outcomeUnknown(reconcile: string): ApiResponse {
  const answer = errorResponse(
    409,
    `the first attempt of this request may have happened and its answer was not kept; read ${reconcile} to see, and do not send it again under a new id`,
    ONCE_CODES.outcomeUnknown,
    { reconcile },
  );
  return { ...answer, headers: new Map([...answer.headers, [RECONCILE_HEADER, reconcile]]) };
}

export const requestIdReused = (): ApiResponse =>
  errorResponse(422, 'that request id was already used for a different request', ONCE_CODES.reused);
