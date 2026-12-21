import { RuntimeControlError, type FerretsApi, type RuntimeControlFailure } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import {
  ApiError,
  decodeParameter,
  headerValue,
  jsonResponse,
  type ApiResponse,
  type CallContext,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { RuntimeControlRequestSchema } from '../../contract/index.ts';
import { parseBody } from './body.ts';

const FY_REQUEST_ID_HEADER = 'x-fy-request-id';

/**
 * What these two routes serve: Ferrets' own `runtimeControl` (the model, effort and fast-mode control of a running ferret,
 * over its harness). The route restates the caller (a ferret's token, or the admin token with a ferret behind it, or nobody
 * for a person) and the refusals; WHO MAY SWITCH WHOSE is Ferrets' rule, applied inside the call.
 */
export type FerretRuntimeSubsystem = NonNullable<FerretsApi['runtimeControl']>;

const unavailableFerretRuntime: FerretRuntimeSubsystem = {
  models: async () => {
    throw new RuntimeControlError('catalog_unavailable', 'Runtime model discovery is not offered by this Ferrets.');
  },
  control: async () => {
    throw new RuntimeControlError('refused', 'Runtime controls are not offered by this Ferrets.');
  },
};

/**
 * Changing the model and the reasoning level of a session that is already running, and reading what
 * it may be changed TO: `GET /v1/ferrets/:id/runtime-models` and
 * `POST /v1/ferrets/:id/runtime`.
 *
 * BOTH ROUTES WERE DECLARED DEFECTS BEFORE THIS MOUNT EXISTED. The browser ships the whole surface —
 * a model chip and a reasoning chip, each with its own sheet, each with per-harness semantics — and
 * every one of them dialled a `404`. The repository's own route-agreement contract carried the two
 * addresses as known disagreements, so closing this costs exactly those two lines.
 *
 * THE TWO CHIPS ARE INDEPENDENT AND THAT IS THE FEATURE, not an implementation detail. The request
 * union says so: `{action:'effort'}` changes a level without naming a model, `{action:'model'}` names
 * a model and may name a level with it, and a bare `{action:'model'}` opens the harness's own picker
 * and claims nothing about what a human then chose. Nothing here folds one into the other.
 *
 * WHAT THE CATALOG IS NOT. It is not a table in this repository. A Claude account's choices come from
 * the published fleet manifest; a Codex account's come from that account's own app-server, which is
 * the same list its picker is built from. A catalog that could not be read is a stated failure rather
 * than an empty success — the browser has a native-picker fallback for exactly this, and an empty
 * list would send the reader to it while implying the account genuinely offers nothing.
 *
 * WHY A BUSY PANE IS REFUSED RATHER THAN QUEUED. A runtime control is not a message: typing `/model`
 * behind an active turn would either be swallowed or arrive as conversation. The browser already
 * promises a refusal, and a queued control that silently applied three minutes later — to whatever
 * turn was running by then — is worse than being told to wait.
 */

/**
 * The HTTP status and code each refusal answers with.
 *
 * THE ONLY THING THIS FILE OWNS ABOUT REFUSALS. The taxonomy itself lives with the service that
 * raises it: "the harness cannot express this" is a fact about sessions, true whichever transport
 * asked, while "that is a 422" is a fact about HTTP and belongs here and nowhere else.
 */
const REFUSALS: Readonly<Record<RuntimeControlFailure, { readonly status: number; readonly code: string }>> = {
  invalid: { status: 400, code: 'invalid_request' },
  not_found: { status: 404, code: 'not-found' },
  refused: { status: 409, code: 'runtime_control_refused' },
  // The pane is mid-turn. The browser already promises a refusal, so it answers as `refused` does: only a caller that
  // can wait (a ferret changing its own settings, through Ferrets) reads the difference.
  busy: { status: 409, code: 'runtime_control_refused' },
  // `422`, not `400`: the request is well formed and the harness simply cannot express it, which is
  // what tells the browser to offer its native-picker escape hatch rather than to fix the body.
  unsupported: { status: 422, code: 'runtime_control_unsupported' },
  // `503`: the account has a catalog, and reading it did not work THIS TIME.
  catalog_unavailable: { status: 503, code: 'runtime_catalog_unavailable' },
  // The same code the start's retry contract answers with, because it is the same mistake: an id
  // that already means one operation cannot be made to mean a second one.
  conflict: { status: 409, code: 'request_id_reused' },
  // `409` as well: the request cannot be served AS ASKED and no retry of it will help. Its own code,
  // because "you reused an id" and "your id already happened" call for opposite reactions from the
  // caller — one is a bug in the client, the other is a session it should re-read.
  unsettled: { status: 409, code: 'runtime_control_unsettled' },
  failed: { status: 500, code: 'runtime_control_failed' },
};

/** Restates a runtime refusal in the HTTP vocabulary. */
function refuse(error: unknown): never {
  if (error instanceof RuntimeControlError) {
    const refusal = REFUSALS[error.failure];
    throw new ApiError(refusal.status, error.message, refusal.code);
  }
  throw error;
}

/** The raw path parameter, decoded. A parameter that regains a separator never reaches the service. */
function pathFerretId(context: CallContext): string {
  const raw = context.params.get('id') ?? '';
  const decoded = decodeParameter(raw);
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_ferret_id');
  return decoded;
}

/**
 * The idempotency key, REQUIRED rather than generated.
 *
 * The client already sends one on every runtime call, and it is the only thing standing between a
 * retry whose answer was lost and a second keystroke sequence typed into a live modal. A key the
 * daemon invented for itself would be idempotent against nothing.
 */
function requestId(context: CallContext): string {
  const value = headerValue(context.request, FY_REQUEST_ID_HEADER)?.trim() ?? '';
  if (value === '')
    throw new ApiError(
      400,
      `a runtime control must carry ${FY_REQUEST_ID_HEADER}: without it a retried request drives the harness twice`,
      'missing_request_id',
    );
  return value;
}

/** What this session may be switched to, as its own account advertises it. */
async function models(subsystem: FerretRuntimeSubsystem, context: CallContext): Promise<ApiResponse> {
  const catalog = await subsystem.models(ferretOf(context), pathFerretId(context)).catch(refuse);
  return jsonResponse(catalog);
}

/** Applies one control and answers with the session it changed. */
async function control(subsystem: FerretRuntimeSubsystem, context: CallContext): Promise<ApiResponse> {
  const sessionId = pathFerretId(context);
  const request = await parseBody(context.request, RuntimeControlRequestSchema);
  const view = await subsystem.control(ferretOf(context), sessionId, request, requestId(context)).catch(refuse);
  return jsonResponse(view);
}

/**
 * `operator` on both, matching every other route that reaches into a running session.
 *
 * NO CAPABILITY DEMAND, deliberately, and for the reason every other route into a running session
 * declares none. The capabilities an operator is asked about are enumerated once, by the protocol,
 * and changing which model a session the operator already controls is running is not among them.
 * Naming a new one here would put a second copy of the route table inside the grant document.
 *
 * `noStore` on both. The catalog is read LIVE from the account, and the control answers with a
 * session view whose status is exactly what the call just changed; a cached copy of either describes
 * a session that has already moved on.
 */
export function ferretRuntimeRoutes(subsystem: FerretRuntimeSubsystem = unavailableFerretRuntime) {
  return {
    'GET /v1/ferrets/:id/runtime-models': async call => await models(subsystem, call),
    'POST /v1/ferrets/:id/runtime': async call => await control(subsystem, call),
  } satisfies Record<string, RouteHandler>;
}
