import { type AuthenticatedCredential, ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type ApiResponse,
  type CallContext,
  decodeParameter,
  jsonResponse,
  type RouteHandler,
  type SocketAccept,
  type SocketDownstream,
  type SocketHandler,
} from '@ferretry/kernel/contract';
import {
  type CloseFinishedTerminalsResponse,
  type CloseTerminalResponse,
  type CreateTerminalRequest,
  CreateTerminalRequestSchema,
  RenameTerminalRequestSchema,
  type SurfaceOpener,
  type TerminalErrorCode,
  type TerminalHoldersView,
  TerminalIdSchema,
  type TerminalListView,
  type TerminalView,
} from '../../../../contract/index.ts';
import { parseBody, parseOptionalBody } from '../../api/body.ts';
import type { TerminalCloseTrigger } from '../../terminal/contracts.ts';
import { decideTerminalOpener, type TerminalOpenerCredential } from '../../terminal/ownership.ts';
import { terminalClosedBy, type TerminalClosedBy } from '../../terminal/closed-notice.ts';
import { TerminalPolicyError } from '../../terminal/policy.ts';

/**
 * The credential the ownership decision reads, from Gate's standing (today's `context.credential`): a ferret's own
 * token names the ferret, a paired device its holder. Server-derived, never the request body.
 */
export function openerCredential(call: CallContext): TerminalOpenerCredential | undefined {
  const credential = (call as { readonly credential?: AuthenticatedCredential }).credential;
  if (credential === undefined) return undefined;
  if (credential.tokenClass === 'connector') return undefined;
  if (credential.tokenClass === 'ferret') return { tokenClass: 'session', sessionId: credential.ferret };
  if (credential.tokenClass === 'device') return { tokenClass: 'device', deviceId: credential.principal.holder };
  return { tokenClass: credential.tokenClass };
}

/**
 * Independent shell terminals attached to a session's working directory.
 *
 * The lifecycle service, the tmux runtime behind it and the sizing, titling and idle policies were
 * built and fully tested by PR #21, and nothing constructed them: the daemon could not open a
 * terminal at all. This mounts the LIFECYCLE — open one, list them, retitle one, close one — over
 * the routes the protocol's terminal contracts describe.
 *
 * INPUT AND OUTPUT ARE A SOCKET, and now that the API has a socket seam they are served here too —
 * see `terminalSocketRoutes`. They are NOT an HTTP endpoint: the protocol gives raw bytes their own
 * frame type and reserves JSON for the resize control frame, so a `POST …/input` route would have
 * been a second, slower, lossier input path that the protocol never described.
 *
 * SIZE AND TITLE ARE THE SERVICE'S TO DECIDE. The schemas below refuse a body outside the protocol's
 * bounds, and the service then normalises what survives — clamping a size, defaulting a title — so a
 * client that omits both still gets a usable terminal rather than an argument.
 */

/**
 * The terminal lifecycle as the routes need it.
 *
 * Declared here rather than imported because `ManagedTerminalService` is an ADAPTER and `src/lib`
 * may not import `src/adapters`. The service satisfies this structurally, so the composition root
 * hands one over behind a thin translation of its error taxonomy — see `TerminalMountError`.
 */
export interface TerminalSubsystem {
  /** Who holds the open terminals across every session, and how many slots remain. */
  holders(): Promise<TerminalHoldersView>;
  /** Closes the terminals of every finished or removed ferret; the live ones are never touched. */
  closeFinished(trigger: TerminalCloseTrigger): Promise<CloseFinishedTerminalsResponse>;
  list(sessionId: string): Promise<TerminalListView>;
  /**
   * Opens a terminal, recording the opener the MOUNT derived — not one the body
   * asked for. The request's `agentSessionId` never reaches the service; it is an
   * input to that derivation and nothing more.
   */
  create(
    sessionId: string,
    input: CreateTerminalRequest & { readonly folder?: string },
    openedBy?: SurfaceOpener,
  ): Promise<TerminalView>;
  get(sessionId: string, terminalId: string): Promise<TerminalView>;
  rename(sessionId: string, terminalId: string, title: string): Promise<TerminalView>;
  /** Closes one terminal. `closedBy`, when the route knows it, is who asked (from the credential, never the request). */
  close(sessionId: string, terminalId: string, closedBy?: TerminalClosedBy): Promise<void>;
  /** Types bytes into the terminal, exactly as a viewer's keystrokes would arrive. */
  write(sessionId: string, terminalId: string, bytes: Uint8Array): Promise<void>;
  /** The terminal's last `lines` lines as plain text. */
  text(sessionId: string, terminalId: string, lines: number): Promise<string>;
  /** The name of the program in the terminal's foreground — its shell when nothing is running. */
  foreground(sessionId: string, terminalId: string): Promise<string>;
  /**
   * Attaches one viewer socket to a terminal the caller has ALREADY been authorized for.
   *
   * It answers with a handler rather than doing the streaming, for the same reason the rest of this
   * interface is declared here: what drives a socket is `TerminalStreamBridge`, an adapter, and a
   * route in `src/lib` may not import one. The mount decides who may stream and which terminal; the
   * composition root supplies the thing that turns pane bytes into frames.
   */
  stream(sessionId: string, terminalId: string, downstream: SocketDownstream): Promise<SocketHandler>;
}

/**
 * A terminal refusal, in the protocol's own vocabulary.
 *
 * The service and the tmux runtime raise their own error classes, and both live in `src/adapters`
 * where a route may not look. The composition root translates them into this once, so the mount
 * answers `capacity` with 409 instead of turning a full terminal list into a 500 about tmux.
 */
export class TerminalMountError extends Error {
  constructor(
    readonly code: TerminalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TerminalMountError';
  }
}

/**
 * How each refusal is reported.
 *
 * `capacity` is a CONFLICT rather than a bad request — the request was well-formed and the fleet's
 * current terminal count is what refused it — so a client can tell "close one and retry" apart from
 * "you asked wrongly". `upstream_failed` is 502: tmux answered, and it answered with a failure, which
 * is not the caller's fault and not a bug in the daemon either.
 */
const TERMINAL_ERROR_STATUS: Readonly<Record<TerminalErrorCode, number>> = {
  bad_request: 400,
  forbidden: 403,
  not_found: 404,
  capacity: 409,
  conflict: 409,
  unavailable: 503,
  upstream_failed: 502,
};

/** Re-raises a terminal refusal as its HTTP answer, and anything else as itself so a genuine bug
 *  still becomes a 500 rather than being blamed on the caller. */
function reraise(error: unknown): never {
  if (error instanceof TerminalMountError)
    throw new ApiError(TERMINAL_ERROR_STATUS[error.code], error.message, error.code);
  // A policy refusal is always about the values in the request — a title of control characters, a
  // size that is not a number — so it is the caller's mistake wherever it is raised.
  if (error instanceof TerminalPolicyError) throw new ApiError(400, error.message, 'bad_request');
  throw error;
}

/** A decoded path parameter. `decodeParameter` refuses a traversal or a separator, so a crafted
 *  value can never name a terminal outside the session that owns it. */
function pathParameter(context: CallContext, name: string, code: string): string {
  const decoded = decodeParameter(context.params.get(name) ?? '');
  if (decoded === undefined || decoded === '') throw new ApiError(400, `the ${name} in the path is not usable`, code);
  return decoded;
}

const pathSessionId = (context: CallContext): string => pathParameter(context, 'ferretId', 'invalid_session_id');

/**
 * The terminal named in the path.
 *
 * The id is PARSED against the protocol's own shape rather than passed through: a terminal id is a
 * twelve-character hex string, and anything else cannot name a terminal this daemon ever minted, so
 * it is refused as a bad request instead of being looked up and reported as a 404 the caller would
 * read as "it was closed".
 */
function pathTerminalId(context: CallContext): string {
  const raw = pathParameter(context, 'terminalId', 'invalid_terminal_id');
  const parsed = TerminalIdSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, 'the terminalId in the path is not a terminal id', 'bad_request');
  return parsed.data;
}

/** Who holds the open terminals across every session. */
async function holders(subsystem: TerminalSubsystem): Promise<ApiResponse> {
  return jsonResponse(await subsystem.holders().catch(reraise));
}

/** Closes what finished ferrets left open, and says who held it. */
async function closeFinished(subsystem: TerminalSubsystem): Promise<ApiResponse> {
  return jsonResponse(await subsystem.closeFinished('owner').catch(reraise));
}

/** Every terminal the session owns, with the limits the caller is being held to. */
async function list(subsystem: TerminalSubsystem, context: CallContext): Promise<ApiResponse> {
  const sessionId = pathSessionId(context);
  return jsonResponse(await subsystem.list(sessionId).catch(reraise));
}

/**
 * Opens one terminal in the session's own working directory, and records who opened it.
 *
 * OWNERSHIP IS DECIDED HERE BECAUSE THIS IS WHERE THE CREDENTIAL IS. `context.credential` is
 * server-derived — the dispatcher sets it from the token that authenticated the request — so a class
 * derived from it is evidence, while anything read out of the body would be a claim. The refusal
 * matters as much as the derivation: a paired device that names an agent owner is answered 403
 * rather than silently recorded as a human, because a reader who consults ownership before typing
 * into a shell is owed a refusal instead of a plausible wrong answer.
 */
async function create(subsystem: TerminalSubsystem, context: CallContext): Promise<ApiResponse> {
  const sessionId = pathSessionId(context);
  // Every field is optional, so an empty body means "open me a terminal, you choose" rather than a
  // malformed request — which is exactly what a PWA button sends.
  const request = await parseOptionalBody(context.request, CreateTerminalRequestSchema);
  const decision = decideTerminalOpener(openerCredential(context), request.agentSessionId);
  if (decision.outcome === 'refused') throw new ApiError(403, decision.reason, 'forbidden');
  const opened =
    decision.outcome === 'attributed'
      ? await subsystem.create(sessionId, request, decision.openedBy).catch(reraise)
      : await subsystem.create(sessionId, request).catch(reraise);
  return jsonResponse(opened, 201);
}

/** One terminal, as it stands now. */
async function detail(subsystem: TerminalSubsystem, context: CallContext): Promise<ApiResponse> {
  const sessionId = pathSessionId(context);
  const terminalId = pathTerminalId(context);
  return jsonResponse(await subsystem.get(sessionId, terminalId).catch(reraise));
}

/** Retitles one terminal. */
async function rename(subsystem: TerminalSubsystem, context: CallContext): Promise<ApiResponse> {
  const sessionId = pathSessionId(context);
  const terminalId = pathTerminalId(context);
  const request = await parseBody(context.request, RenameTerminalRequestSchema);
  return jsonResponse(await subsystem.rename(sessionId, terminalId, request.title).catch(reraise));
}

/** Closes one terminal, killing the shell behind it. */
async function close(subsystem: TerminalSubsystem, call: CallContext): Promise<ApiResponse> {
  const sessionId = pathSessionId(call);
  const terminalId = pathTerminalId(call);
  // Who asked is read from Gate's standing on the call, never from the request.
  const closedBy = terminalClosedBy({
    warden: (call as { readonly credential?: AuthenticatedCredential }).credential?.tokenClass === 'warden',
    ferret: ferretOf(call),
    agent: isFerretCall(call),
    terminalOwner: sessionId,
  });
  await subsystem.close(sessionId, terminalId, closedBy).catch(reraise);
  const response: CloseTerminalResponse = { closed: true, id: terminalId };
  return jsonResponse(response);
}

/**
 * The route handlers, keyed as the manifest declares them. `operator` throughout: a terminal is an unsupervised
 * shell in the ferret's working directory, which is the most powerful thing this API can hand out. `noStore` (the
 * descriptor's) because the list is what a person is looking at to decide whether to open another.
 */
export function terminalRouteHandlers(subsystem: TerminalSubsystem) {
  return {
    'GET /v1/terminals': async () => await holders(subsystem),
    'POST /v1/terminals/close-finished': async () => await closeFinished(subsystem),
    'GET /v1/ferrets/:ferretId/terminals': async (call: CallContext) => await list(subsystem, call),
    'POST /v1/ferrets/:ferretId/terminals': async (call: CallContext) => await create(subsystem, call),
    'GET /v1/ferrets/:ferretId/terminals/:terminalId': async (call: CallContext) => await detail(subsystem, call),
    'PATCH /v1/ferrets/:ferretId/terminals/:terminalId': async (call: CallContext) => await rename(subsystem, call),
    'DELETE /v1/ferrets/:ferretId/terminals/:terminalId': async (call: CallContext) => await close(subsystem, call),
  } as const satisfies Readonly<Record<string, RouteHandler>>;
}

/**
 * Terminal input and output, over the socket transport the protocol always described for them.
 *
 * AUTHORIZATION AND EXISTENCE ARE BOTH PROVEN BEFORE THE SWITCH. `accept` runs on the admitted call, and it reads the
 * terminal through `get` — the same lookup the detail route serves — so an upgrade aimed at a terminal that was never
 * opened, or at a ferret this daemon does not hold, is refused with the 404 a viewer can act on.
 */
export function terminalStreamAccept(subsystem: TerminalSubsystem): SocketAccept {
  return async call => {
    const sessionId = pathSessionId(call);
    const terminalId = pathTerminalId(call);
    await subsystem.get(sessionId, terminalId).catch(reraise);
    return async downstream => await subsystem.stream(sessionId, terminalId, downstream);
  };
}
