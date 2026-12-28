import { ApiError, type ApiResponse, type CallContext, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import { ANSWER_RIGHT } from '@ferretry/core-asks/contract/v2';
import { CAPABILITIES, callerIsAgent, describeGrantRefusal, parseActor } from '@ferretry/core-gate/contract';
import type { ZodType } from 'zod';
import { BoardError, BoardUnavailableError, type BoardCaller } from '../lib/board/index.ts';
import { BoardSwitchUnavailableError } from '../lib/projects/index.ts';
import type { BoardErrorCode } from '../../contract/index.ts';

/** The header a retried click carries: a retry gets the first start's answer. */
export const FY_REQUEST_ID_HEADER = 'x-fy-request-id';

/** The HTTP status each refusal answers with. */
const BOARD_ERROR_STATUS: Readonly<Record<BoardErrorCode, number>> = {
  invalid: 400,
  'not-found': 404,
  forbidden: 403,
  'reason-required': 422,
  'blocked-by': 409,
  cycle: 409,
  'version-conflict': 409,
};

/** The first route-level fact: a body that is not the schema is a 400 naming what is wrong. */
export async function parseBody<T>(
  call: Pick<CallContext, 'request'>,
  schema: ZodType<T>,
  maxBytes?: number,
): Promise<T> {
  let raw: unknown;
  try {
    const text = await call.request.text(maxBytes);
    raw = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new ApiError(400, 'the request body is not JSON', 'invalid');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiError(
      400,
      `the request body is not usable: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
      'invalid',
    );
  }
  return parsed.data;
}

/**
 * Whether a governed device holds `fleet.configure`, the capability that starts ferrets (as `POST /v1/rounds/:task/start` asks). A caller Gate does
 * not govern, or one whose governance is not known, is recorded as before: only a device PROVED to lack it is marked (Work E6h item 6).
 */
const mayStartFerrets = (governance: CallContext['governance']): boolean =>
  governance?.governed !== true || governance.decide({ capability: CAPABILITIES.fleet, axis: 'configure' }).allowed;

/**
 * Who is writing, from the SERVER-DERIVED actor and credential, never from the body.
 *
 * - A ferret is its own bearer: such a caller is never the owner whatever its headers say.
 * - The owner is the human's own CLI or browser (`admin-cli`, `admin-ui`) or a paired device; the first two are
 *   recorded as `admin-token`, because a ferret holding that token looks exactly like them. A remote device reaches
 *   these routes only through the `fleet` capability; a loopback caller is ungoverned.
 *
 * Anything else (a warden, an agent with no ferret to name) is refused, never guessed at.
 */
export const boardCaller = (call: Pick<CallContext, 'actor' | 'credential' | 'governance'>): BoardCaller => {
  const credential = call.credential;
  if (credential?.tokenClass === 'ferret') return { kind: 'ferret', ferret: credential.ferret };
  const parsed = parseActor(call.actor ?? '');
  if (callerIsAgent(credential, call.actor)) {
    if (parsed.kind === 'ferret' && parsed.id !== undefined && parsed.id !== '')
      return { kind: 'ferret', ferret: parsed.id };
    throw new ApiError(403, 'an agent acts on the board only from its own ferret', 'forbidden');
  }
  if (parsed.kind === 'admin-cli' || parsed.kind === 'admin-ui') return { kind: 'owner', via: 'admin-token' };
  if (credential?.tokenClass === 'device' || (parsed.kind === 'device' && parsed.id !== undefined && parsed.id !== ''))
    return mayStartFerrets(call.governance) ? { kind: 'owner' } : { kind: 'owner', via: 'limited-device' };
  throw new ApiError(403, 'only a ferret in its own pane or the owner may write to the board', 'forbidden');
};

/**
 * Who gives the yes to a plan or says "more rounds": the Board's two answers. They ask the right every answering door asks (`ANSWER_RIGHT`: the
 * grant, never a passkey), here because the route's demand cannot name it. A device without it is refused in words it can read; one that has it
 * answers as the owner, also where a move of a task would still ask for a passkey.
 */
export const boardAnswerer = (call: Pick<CallContext, 'actor' | 'credential' | 'governance'>): BoardCaller => {
  const caller = boardCaller(call);
  if (caller.kind !== 'owner' || caller.via === 'admin-token' || call.governance?.governed !== true) return caller;
  const { refusal } = call.governance.decide(ANSWER_RIGHT);
  if (refusal !== 'granted') throw new ApiError(403, describeGrantRefusal(ANSWER_RIGHT, refusal, 'fy'), 'forbidden');
  return { kind: 'owner' };
};

/** Re-raises a board refusal in the API's own terms; anything else propagates as the defect it is. */
export const reraiseBoardError = (error: unknown): never => {
  if (error instanceof BoardError) {
    throw new ApiError(
      BOARD_ERROR_STATUS[error.code],
      error.message,
      error.code,
      undefined,
      error.allowed.length === 0 ? undefined : { allowed: error.allowed },
    );
  }
  if (error instanceof BoardUnavailableError) throw new ApiError(503, error.message, 'unavailable');
  if (error instanceof BoardSwitchUnavailableError) throw new ApiError(503, error.message, error.code);
  throw error;
};

export const answer = async (work: () => Promise<unknown>): Promise<ApiResponse> =>
  jsonResponse(await work().catch(reraiseBoardError));

/** The path parameter `name`, decoded; a 400 when it is missing. */
export const pathParameter = (call: Pick<CallContext, 'params'>, name: string, what: string): string => {
  const decoded = decodeParameter(call.params.get(name) ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, `the ${what} in the path is not usable`, 'invalid');
  return decoded;
};
