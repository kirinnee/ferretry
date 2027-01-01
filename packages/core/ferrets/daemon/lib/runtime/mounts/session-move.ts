import { ferretOf } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type ApiRequest,
  type ApiResponse,
  type CallContext,
  decodeParameter,
  headerValue,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { launchOriginOf } from '../../ferrets/launch-origin.ts';
import type { LaunchOrigin } from '../../../../contract/launch-origin.ts';
import { parseBody, parseOptionalBody } from '../../http/body.ts';
import { ferretSummaryOfSessionView } from '../../moves/ferret-view.ts';
import { FY_REQUEST_ID_HEADER } from '../../protocol/headers.ts';
import type { SessionRelaunchSettings, SessionView } from '../../protocol/session.ts';
import {
  AskToStopJobsRequestSchema,
  type AgentJob,
  type StoppedAgentJobs,
  type AskToStopJobsResult,
  type ContextDowngrade,
  type ConversionPreview,
  ConversionPreviewRequestSchema,
  MoveSessionRequestSchema,
  type MoveConversation,
  type MoveRefusal,
} from '../../../../contract/move.ts';
import {
  MOVE_REPLAY_MAX_ENTRIES,
  MoveReplayCapacityError,
  MoveReplayGuard,
  MoveReplayMismatchError,
} from '../../moves/replay-guard.ts';

type RouteContext = CallContext;

/**
 * Moving a live session onto another account: `POST /v1/ferrets/:ferretId/move`.
 *
 * `MovePreflight` — the gate that inventories a pane's in-flight work and REFUSES to destroy
 * work it cannot show will survive the relaunch — was built, fully tested, constructed in the world
 * as `movePreflight`, and called by nothing. The protocol client's `move()` has always spoken
 * this route, and the daemon answered `unknown_route`, so the one safety gate in the product guarded
 * an operation the product could not perform.
 *
 * WHAT A MOVE IS HERE. The session keeps its id, its directory, its journal and its whole
 * conversation on disk; what changes is the account and model its NEXT incarnation runs under. The
 * old pane is snapshotted and killed, the configuration document is restamped, and the replacement
 * agent is handed a turn document pointing at the forensic report of what the kill interrupted.
 *
 * THE GATE IS FORCED ONLY BY AN EXPLICIT `forceInflight: true`, and the default is the refusal. A
 * `destructive_to_interrupt` or `unknown` verdict is a 409 `move_refused` carrying the inventory
 * as data (`inflight`) so a person can read what is running; the PWA's "Restart anyway" resends the
 * request with the flag after an explicit confirm. A forced move is journalled
 * (`session.move_forced`) with the inventory it went past, and the forensic report says FORCED. A refusal is journalled too
 * (`session.move_refused`: target, verdict, cause, the blockers it stopped on, who asked) so refusals can be counted;
 * it is the only write a refusal makes.
 * The unattended callers — the warden's failover and the quota loop — send `false` and cannot
 * choose otherwise: a loop with no human watching may not decide that work is expendable. That holds
 * for `autoMove.forceStopBackground` too: it lets the Warden stop the ferret's own background jobs
 * (`stopJobs`), and the move that follows is unforced, so anything else in the way still
 * refuses it.
 *
 * A MOVE IS SAME-KIND, and `harness_mismatch` is the refusal that makes that true. The CLI has
 * always described this operation as continuing a session on another same-kind account while the
 * daemon checked nothing, so the constraint the product promised was the one constraint it did not
 * have. It is decided where the account is resolved — the only place that knows both families — and it
 * is a pre-destruction refusal like the two gates above: nothing is written, and the same request id
 * may be presented again once the caller names an account of the right family.
 *
 * `allowContextDowngrade` is NOT that force flag: it answers a different question — whether the
 * caller accepts a target whose context window is smaller than the one this session is running in,
 * which silently truncates the conversation the move exists to preserve.
 */

/** Why a move could not be performed. */
export type SessionMoveFailure =
  /** The id is not one the state-home layout would accept, so it must never become a path. */
  | 'invalid'
  /** No such session. */
  | 'not_found'
  /** The session's own documents do not satisfy the protocol, so nothing can be restamped safely. */
  | 'unusable'
  /** No account in the fleet manifest is published under the requested agent. */
  | 'unknown_agent'
  /** The account cannot serve a session right now, or this host cannot run its wrapper. */
  | 'unavailable'
  /**
   * The caller named a model the target account does not serve.
   *
   * Separate from `unavailable` for the reason the start's own taxonomy separates them: the account
   * is fine and would take this session for any model it declares, so answering `503` would invite a
   * retry of a request that cannot succeed.
   */
  | 'unservable_model'
  /** The caller's `keep` (the model and effort the move must not change) no longer holds, or the plan would change them. */
  | 'keep_changed'
  /** The preflight found in-flight work it will not destroy, or could not rule some out. */
  | 'refused'
  /**
   * The account is not the session's own harness family, or one of the two families could not be
   * recognised. See {@link harnessMoveRefusal} for why crossing families is unrecoverable
   * rather than merely untidy.
   */
  | 'harness_mismatch'
  /** The target's context window is smaller and the caller did not accept the truncation. */
  | 'context_downgrade'
  /**
   * The conversation the session is bound to cannot go with it, and the caller did not choose to
   * start a fresh one. A Restart that silently opened a new conversation is the defect this names.
   */
  | 'unresumable'
  /** The relaunch under the new account was attempted and failed. The session records why. */
  | 'failed'
  /**
   * The relaunch under the new account came up and its program ENDED at its start (its pane is gone, or holds only a dead
   * program). Proved, never guessed: a start that is only slow, a turn that could not be typed into a live pane and typing held
   * are all `failed`/`refused` and say nothing of it.
   */
  | 'ended_at_start'
  /**
   * Asked to have the agent stop its background jobs, the daemon looked again and found none of the
   * agent's own jobs in the way — they finished, or what blocks is something else. Nothing was queued.
   */
  | 'no_jobs';

/** A refusal raised by the composition root's mover, in a taxonomy `src/lib` may name. */
export class SessionMoveError extends Error {
  constructor(
    readonly failure: SessionMoveFailure,
    message: string,
    /** The data behind the sentence: the inventory on a `refused`, the two windows on a `context_downgrade` (none when the target's window is unknown). */
    readonly data?: { readonly inflight?: MoveRefusal; readonly downgrade?: ContextDowngrade | undefined },
    /** The safety check refused it while the ferret was working ({@link InflightReport.working}); never sent to a caller. */
    readonly atWork = false,
  ) {
    super(message);
    this.name = 'SessionMoveError';
  }
}

/**
 * Moving one session onto another account.
 *
 * The request is passed through as the protocol parsed it rather than as three arguments, because
 * every field is a decision the composition root makes against the fleet manifest and this host —
 * which account, which model, and whether a smaller context window is acceptable — and none of them
 * is a decision this mount is entitled to make on the caller's behalf.
 */
export interface SessionMoveSubsystem {
  move(
    sessionId: string,
    request: {
      readonly agent: string;
      readonly model?: string;
      /** The thinking level to run on after the move (a model change in a chat names one). Never set by the route. */
      readonly effort?: string;
      /** A model or effort change in a chat, on the runtime the ferret is already on: relaunched with it, not refused as a Restart is. Never set by the route. */
      readonly retune?: true;
      readonly allowContextDowngrade: boolean;
      readonly forceInflight: boolean;
      /** The validated source; checked under the same serial lock as manual moves. Never set by the route. */
      readonly expectedAgent?: string;
      /** What the move must not change (`MoveOptions.keep`): refused under the lock, before any stop, when the plan would. Never set by the route. */
      readonly keep?: { readonly model: string; readonly effort?: string };
      /** The `fy` process that made the request, when it sent its pid: see `requesterCall`. Honoured only for a self-move (`movedBy` is `session:<this session>`). */
      readonly requesterPid?: number;
      /** Omitted, the bound conversation is resumed or the move refused. */
      readonly conversation?: MoveConversation;
      /** Words that open the turn the relaunched agent is handed — why it was moved. Never set by the route. */
      readonly note?: string;
      /** Asked as the last thing before the live pane is let go (`MoveOptions.lastLook`), and once before anything is written: a sentence refuses. Never set by the route. */
      readonly lastLook?: (when: 'first' | 'last') => Promise<string | undefined>;
      /** Asked once the old pane is gone (`MoveOptions.afterPane`): words that join what the ferret is told. Never set by the route. */
      readonly afterPane?: () => Promise<string | undefined>;
      /** Who moved it, so that turn is drawn as theirs. Never set by the route: the Warden's own moves only. */
      readonly actor?: 'warden';
      /** Who asked, as the journal records it: `owner`, `session:<id>` of the calling ferret, or `warden` for its own moves. */
      readonly movedBy?: string;
      /**
       * Who the relaunch is FOR, from the admitted credential (never a field of the request body): required, so a mount
       * that does not say who is asking does not compile, and the relaunch binds its folder as that origin.
       */
      readonly origin: LaunchOrigin;
    },
  ): Promise<SessionView>;
  /**
   * Whether the session's process runs on the settings a Restart would relaunch it with — the
   * question Info › Runtime answers with "Running with older settings — Restart to apply".
   */
  relaunchSettings(sessionId: string): Promise<SessionRelaunchSettings>;
  /**
   * What converting the conversation onto `agent` (a cross-harness move) would carry, or why it cannot
   * be made — the preview a person confirms before "Move to Codex…" changes anything. Writes nothing.
   */
  conversionPreview(
    sessionId: string,
    request: { readonly agent: string; readonly model?: string },
  ): Promise<ConversionPreview>;
  /**
   * The remedy for a refusal whose only blockers are the agent's own background jobs: look again, and
   * queue ONE message asking the agent to stop the ones still in the way, or to say why not. It kills
   * nothing and forces nothing — the person runs the safety check again once the agent has answered.
   */
  askToStopJobs(sessionId: string): Promise<AskToStopJobsResult>;
  /**
   * What the Warden reads before it moves a ferret: the agent's own background jobs the move's report POSITIVELY identifies.
   * Advisory — the move's own gate stays the final authority; no route serves it.
   */
  blockingJobs(sessionId: string): Promise<readonly AgentJob[]>;
  /** The model and effort a move must not change (`MoveOptions.keep`); `undefined` when they are not known. No route serves it. */
  keep(sessionId: string): Promise<{ readonly model: string; readonly effort?: string } | undefined>;
  /**
   * The sentence a move onto `agent` would be refused with before its safety check, or `undefined`: decided by the move's own code, from
   * reads alone. It says nothing of what runs in the pane. No route serves it.
   */
  refusal(
    sessionId: string,
    request: {
      readonly agent: string;
      readonly model: string;
      readonly keep: { readonly model: string; readonly effort?: string };
    },
  ): Promise<string | undefined>;
  /** Stops exactly those jobs, read afresh, once `stillMay` says yes right before the first signal. */
  stopJobs(sessionId: string, stillMay: () => Promise<boolean>): Promise<StoppedAgentJobs>;
}

/** The HTTP status and code each refusal answers with. */
const REFUSALS: Readonly<Record<SessionMoveFailure, { readonly status: number; readonly code: string }>> = {
  invalid: { status: 400, code: 'invalid_session_id' },
  not_found: { status: 404, code: 'not-found' },
  unusable: { status: 409, code: 'session_unusable' },
  unknown_agent: { status: 404, code: 'unknown_agent' },
  unavailable: { status: 503, code: 'agent_unavailable' },
  // 409 for the same reason as `harness_mismatch` below: the account is a good target and this
  // particular pairing is not, so the remedy is a different request rather than the same one later.
  unservable_model: { status: 409, code: 'unservable_model' },
  keep_changed: { status: 409, code: 'keep_changed' },
  // 409 rather than 403: the session's own condition refuses this, and it is answerable — the
  // caller waits for the work to finish, or stops it deliberately, and asks again.
  refused: { status: 409, code: 'move_refused' },
  // 409 rather than 404 or 400: the account exists, is available, and is a perfectly good target for
  // a NEW session — it is this session that cannot go there. The caller's remedy is to name an
  // account of the same family, which is a different request, not a different spelling of this one.
  harness_mismatch: { status: 409, code: 'harness_mismatch' },
  context_downgrade: { status: 409, code: 'context_downgrade_refused' },
  // 409 like the refusals above it: the session's own condition, answerable by a different request —
  // `conversation: 'fresh'` — that only the person may make.
  unresumable: { status: 409, code: 'conversation_unresumable' },
  failed: { status: 500, code: 'session_move_failed' },
  ended_at_start: { status: 500, code: 'session_move_ended_at_start' },
  // 409: the session's own condition — there is nothing of the agent's to ask about — and the remedy is
  // the safety check the caller was about to run again anyway.
  no_jobs: { status: 409, code: 'no_background_jobs' },
};

/** Restates a move refusal in the HTTP vocabulary. */
function refuse(error: unknown): never {
  if (error instanceof SessionMoveError) {
    const refusal = REFUSALS[error.failure];
    throw new ApiError(refusal.status, error.message, refusal.code, undefined, error.data);
  }
  // 409: the id is usable, but it already names a different move, and the caller has to decide
  // which one it meant. Not 400 — the request itself is well formed.
  if (error instanceof MoveReplayMismatchError) throw new ApiError(409, error.message, 'request_id_reused');
  // 503: the request is valid and the caller did nothing wrong — this daemon has simply recorded as
  // many moves as it will hold, and it refuses to start another rather than discard a receipt and
  // let some later retry relaunch a session twice. NOTHING WAS DESTROYED to produce this answer.
  //
  // 503 rather than 429, because this is not a rate: waiting does not clear it. The ledger frees a
  // slot only when a move is refused before it touches the pane, and otherwise not until the
  // process restarts — which the message says outright, since it is the operator's actual remedy.
  if (error instanceof MoveReplayCapacityError) throw new ApiError(503, error.message, 'move_ledger_full');
  throw error;
}

/**
 * Whether a rejection arrived AFTER the move destroyed the pane.
 *
 * Only `failed` is: its own doc comment says "the relaunch under the new account was attempted and
 * failed. The session records why" — the kill and the restamp are already behind it, so an automatic
 * retry would relaunch a session that has no pane left. Every other failure in the taxonomy is
 * decided before anything is touched: `invalid` and `not_found` never reach the session, `unusable`
 * is refused precisely because nothing can be restamped safely, `unknown_agent`, `unavailable` and
 * `harness_mismatch` reject the target before the session is read for anything, and
 * `refused`/`context_downgrade`/`unresumable` are the gates that exist to stop the destruction happening. Those
 * must stay retryable so the sheet's "Retry safety check" re-evaluates.
 *
 * An error outside the taxonomy — a bug, an I/O fault mid-relaunch — is retained. It cannot be
 * placed relative to the point of no return, and the safe assumption about an unplaceable failure in
 * a destructive operation is that the destruction happened.
 */
function committedAfterDestruction(error: unknown): boolean {
  return error instanceof SessionMoveError ? error.failure === 'failed' : true;
}

/**
 * Who a request came from, in the words the journal keeps: a calling ferret's session, else the owner. The ferret is
 * the one Gate's standing names (its credential, else its actor), never a field of the request.
 */
export function moverOf(call: Parameters<typeof ferretOf>[0]): string {
  const ferret = ferretOf(call);
  return ferret === undefined ? 'owner' : `session:${ferret}`;
}

/** The raw path parameter, decoded. A parameter that regains a separator never reaches the service. */
function pathSessionId(context: RouteContext): string {
  const raw = context.params.get('ferretId') ?? '';
  const decoded = decodeParameter(raw);
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the session id in the path is not usable', 'invalid_session_id');
  return decoded;
}

/**
 * The logical request id this move is identified by.
 *
 * MANDATORY, for the same reason the start's is: the protocol client retries this POST up to three
 * times on transport failure, and a move kills and relaunches a pane. A request that cannot be
 * recognised on its second arrival cannot be protected from performing its destruction twice, so the
 * daemon refuses to begin one rather than accept a caller's word that it will never retry.
 */
function requestId(request: ApiRequest): string {
  const value = headerValue(request, FY_REQUEST_ID_HEADER)?.trim() ?? '';
  if (value === '')
    throw new ApiError(
      400,
      `a move must carry ${FY_REQUEST_ID_HEADER}: without it a retried request relaunches the session a second time`,
      'missing_request_id',
    );
  return value;
}

/** Moves a session, or answers a stated refusal — at most once per logical request id. */
async function move(
  subsystem: SessionMoveSubsystem,
  guard: MoveReplayGuard,
  context: RouteContext,
): Promise<ApiResponse> {
  const sessionId = pathSessionId(context);
  const request = await parseBody(context.request, MoveSessionRequestSchema);
  const id = requestId(context.request);
  const target = {
    agent: request.agent,
    ...(request.model === undefined ? {} : { model: request.model }),
    allowContextDowngrade: request.allowContextDowngrade,
    forceInflight: request.forceInflight,
    ...(request.requesterPid === undefined ? {} : { requesterPid: request.requesterPid }),
    ...(request.conversation === undefined ? {} : { conversation: request.conversation }),
    movedBy: moverOf(context),
    origin: launchOriginOf(context),
  };
  // The fingerprint is the PARSED target, not the raw bytes: the start's digest has to hash the bytes
  // because a third party presents it later as proof, whereas this only ever compares two requests
  // the daemon parsed itself — and two spellings of one target are the same move.
  const fingerprint = JSON.stringify([
    target.agent,
    target.model ?? null,
    target.allowContextDowngrade,
    target.forceInflight,
    target.conversation ?? 'resume',
  ]);
  const view = await guard
    .run({ sessionId, requestId: id }, fingerprint, async () => await subsystem.move(sessionId, target))
    .catch(refuse);
  // The wire answers the ferret's summary; the ledger keeps the view, so every replay answers the same summary.
  return jsonResponse(ferretSummaryOfSessionView(view));
}

/** The four route keys, exactly as `manifest.ts` declares them. */
export const SESSION_MOVE_ROUTES = [
  { method: 'GET', path: '/v1/ferrets/:ferretId/relaunch-settings' },
  { method: 'POST', path: '/v1/ferrets/:ferretId/conversion-preview' },
  { method: 'POST', path: '/v1/ferrets/:ferretId/move' },
  { method: 'POST', path: '/v1/ferrets/:ferretId/move/ask-to-stop-jobs' },
] as const;

/** A mounted handler, keyed by method and path; the descriptors (operator, no-store, audit, guard) are the manifest's. */
export interface SessionMoveRoute {
  readonly method: (typeof SESSION_MOVE_ROUTES)[number]['method'];
  readonly path: (typeof SESSION_MOVE_ROUTES)[number]['path'];
  readonly handle: RouteHandler;
}

/**
 * The four handlers. Their descriptors live in `manifest.ts`, field for field as today's: `operator` for all four, for
 * the same reason the start, the stop and the revive are `admin` scope — a move kills one agent process holding the
 * daemon's own privileges and launches another under a different account — and `noStore` because the answer is a live
 * ferret whose agent, model and state are exactly what the call changed; a cached one describes the account the ferret
 * just left. The ask-to-stop-jobs route is audited `agent.prompted`: it puts Ferretry's words in the agent's queue, so
 * it prompts the agent as a send does and is recorded the same way.
 *
 * The body is MANDATORY on the move, unlike the revive's: a move with no target agent is not a move with a default, it
 * is a request that names nothing to move to.
 *
 * `maxReplayEntries` exists so a test can reach the ledger's admission limit in three requests instead of four
 * thousand. Production never passes it.
 */
export function sessionMoveRoutes(
  subsystem: SessionMoveSubsystem,
  maxReplayEntries: number = MOVE_REPLAY_MAX_ENTRIES,
): readonly SessionMoveRoute[] {
  // One guard per mount, so it lives as long as the daemon does. A guard created per request would
  // recognise nothing, which is the bug this route had.
  const guard = new MoveReplayGuard(committedAfterDestruction, maxReplayEntries);
  return [
    {
      // A read of what a Restart (a move onto the same account) would change, so it lives with
      // the move: the answer describes how this session's process was launched, which is the move's own business.
      method: 'GET',
      path: '/v1/ferrets/:ferretId/relaunch-settings',
      handle: async context => jsonResponse(await subsystem.relaunchSettings(pathSessionId(context)).catch(refuse)),
    },
    {
      // A read, though a POST: it names an account and a model. No request id, because it writes nothing and a
      // repeat costs only the read.
      method: 'POST',
      path: '/v1/ferrets/:ferretId/conversion-preview',
      handle: async context => {
        const request = await parseBody(context.request, ConversionPreviewRequestSchema);
        return jsonResponse(
          await subsystem
            .conversionPreview(pathSessionId(context), {
              agent: request.agent,
              ...(request.model === undefined ? {} : { model: request.model }),
            })
            .catch(refuse),
        );
      },
    },
    {
      method: 'POST',
      path: '/v1/ferrets/:ferretId/move',
      handle: async context => await move(subsystem, guard, context),
    },
    {
      // No request id, because the queue id is derived from the jobs themselves, so a repeat answers with the
      // message already queued.
      method: 'POST',
      path: '/v1/ferrets/:ferretId/move/ask-to-stop-jobs',
      handle: async context => {
        await parseOptionalBody(context.request, AskToStopJobsRequestSchema);
        return jsonResponse(await subsystem.askToStopJobs(pathSessionId(context)).catch(refuse));
      },
    },
  ];
}

/**
 * What the session-move module adds to the daemon: the four move routes.
 *
 * The move registers beside the revive it is built on: both are one-segment patterns under `/v1/ferrets/:ferretId`
 * that differ only in their final literal, so neither can shadow the other, and both belong above the deeper per-session
 * subsystems.
 */
export function sessionMoveContribution(subsystem: SessionMoveSubsystem): {
  readonly routes: readonly SessionMoveRoute[];
} {
  return { routes: sessionMoveRoutes(subsystem) };
}
