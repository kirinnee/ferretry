import {
  COMPOSER_OCCUPIED_CODE,
  type ComposerDraftRequest,
  ComposerDraftRequestSchema,
  type ComposerDraftResult,
  FY_REQUEST_ID_HEADER,
  type InterruptCause,
  InterruptSessionRequestSchema,
  type PeerMessageLabel,
  type QueuedMessage,
  QueueEditRequestSchema,
  SEND_UNCONFIRMED_CODE,
  SendCancelRequestSchema,
  type SendRecord,
  type SendRequest,
  SendRequestSchema,
  type SendResult,
  SendRetryRequestSchema,
  SendEnterRequestSchema,
  type SessionHandoff,
  SessionHandoffNameSchema,
  type SessionView,
  SessionSendError,
  type SessionSendFailure,
} from '../../../../contract/index.ts';

export { SessionSendError, type SessionSendFailure };
import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import { type FerretId, type LaunchOrigin, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import { createHash } from 'node:crypto';
import type { SentDraftClearer } from '../../../../contract/index.ts';
import { parseBody } from '../../api.ts';
import { ApiError } from '../../api.ts';
import { answerWhenChanged, type ApiResponse, decodeParameter, headerValue } from '../../api.ts';
import { jsonResponse } from '../../api.ts';
import type { MountRoute, RouteContext } from '../../api.ts';
import { queuePage } from '../../../../contract/index.ts';
import {
  DEFAULT_SEND_PAGE,
  MAX_SEND_PAGE,
  type SendPage,
  type SendPageQuery,
  sendPage,
} from '../../../../contract/index.ts';

/**
 * Talking to a session that is already running: `POST /v1/ferrets/:ferretId/send` and
 * `POST /v1/ferrets/:ferretId/interrupt`.
 *
 * THE DAEMON COULD NOT BE TOLD ANYTHING AFTER TURN ONE. The lifecycle delivers the first turn and the
 * revive replaces a dead pane; between them there was no verb at all, so `IFyApiClient.send` posted
 * here and got `unknown_route`. The consequences were not confined to a missing feature:
 *
 *   * A DECLARED WAIT ON A PEER COULD NEVER END. `SessionSignalService.park` resolves the session
 *     whose reply ends the wait, and that reply is a send. Every `--peer` park ran to its deadline no
 *     matter how promptly the peer answered, which made request/response between teammates a pattern
 *     the product declared and could not perform.
 *   * THREE CLI CONTROLLERS SHIPPED AGAINST A 404 — `send-controller.ts`, its `--ask` park, and
 *     `answer-controller.ts` — complete, tested, and calling nothing.
 *
 * WHAT IS STILL NOT HERE. `POST /v1/sessions/:id/answer` is NOT mounted, and that is a decision rather
 * than an omission: answering a structured question means driving the harness's own rendered form and
 * confirming the keys took, and nothing in this daemon ever writes a pending question in the first
 * place (the monitor loop that would is survey section F). A mounted `answer` would be a route that
 * could only ever refuse. The same reasoning bounds the interrupt below: it stops a turn, and it
 * declines to ABANDON a rendered question.
 *
 * WHO SENDS. The SENDER is the server-derived actor, never the body: a ferret's own session credential
 * makes it that ferret whatever any header says (`caller: 'any'`), and the admin token plus
 * `x-ferretry-session-id` is the older honest-client form of the same (Gate stamps `ferret:<id>` for both). Being a ferret buys a SENDER
 * identity, never a different TARGET's: the path names where the message goes, as for every caller.
 */

/** Talking to one running session. Both requests are the parsed wire shapes, unchanged. */
export interface SessionSendSubsystem {
  send(sessionId: string, request: SendInput): Promise<SendResult>;
  /**
   * `cause` is the caller's word for why, when a machine rule stops the turn (voice mode's `speech-wins`); none is a person.
   * `by: 'ferret'`: a ferret's own call, so no words of the owner are on their way.
   */
  interrupt(sessionId: string, cause?: InterruptCause, by?: 'ferret'): Promise<SessionView>;
  /** Every send this session's ledger holds, newest first, each with the fate proven so far. */
  sends(sessionId: string): Promise<readonly SendRecord[]>;
  /**
   * The page of sends `query` asks for, cut without reading the whole ledger (`daemon/lib/delivery/sends-pager.ts`); the
   * answer is the one `sendPage` gives over `sends`. Left out by a subsystem that cannot: its page is cut from `sends`.
   */
  sendsPage?(sessionId: string, query: SendPageQuery): Promise<SendPage | undefined>;
  /** One send by its id — how a sender learns where its message settled. */
  sendStatus(sessionId: string, sendId: string, options?: SendStatusWait): Promise<SendRecord>;
  /**
   * What the ledger is NOW, as a cheap token that moves with every line appended (a stat of its file, after the look
   * that settles fates), so a poll that finds nothing new is answered `304` without reading the ledger. Left out by a
   * subsystem that cannot say, whose ledger is always read.
   */
  sendsStamp?(sessionId: string): Promise<string>;
  /** Every message the session's durable queue holds, oldest first (`lib/session/queue`). */
  queue(sessionId: string): Promise<readonly QueuedMessage[]>;
  /** The same for the durable queue; refuses a ferret that is unknown and holds nothing, as `queue` does. */
  queueStamp?(sessionId: string): Promise<string>;
  /** New words for a queued message that is still waiting; refused once a key has gone to the pane. */
  editQueued(sessionId: string, messageId: string, text: string): Promise<QueuedMessage>;
  /** Takes back a queued message that is still waiting; nothing of it was ever typed. */
  cancelQueued(sessionId: string, messageId: string): Promise<QueuedMessage>;
  /** Re-attempts one send under its original id, as a person asked. */
  retry(sessionId: string, sendId: string, force: boolean): Promise<SendRecord>;
  /** Takes back one send not proven delivered, erasing it from the composer when it is typed there. */
  cancel(sessionId: string, sendId: string): Promise<SendRecord>;
  /** Presses Enter once for a send sitting typed, and not sent, in the agent's composer. */
  submit(sessionId: string, sendId: string): Promise<SendRecord>;
  /** Presses Enter on, or erases, the person's own draft — only while the composer holds exactly it. */
  composer(sessionId: string, request: ComposerDraftRequest): Promise<ComposerDraftResult>;
  /** What the person sent in one hand-off document (`turn-008`, `queued-<send id>`). */
  handoff(sessionId: string, name: string): Promise<SessionHandoff>;
}

/** A send as the route hands it over: the client's body, plus the two facts only the route knows. */
interface SendInput {
  readonly message: string;
  readonly attachmentIds?: readonly string[] | undefined;
  /** The name each attached file goes by in THIS message, in the order of `attachmentIds` (the number a person wrote: `picture-4-lamp.jpg`). Absent: each file's stored name. Used at the intake only. */
  readonly attachmentNames?: readonly string[] | undefined;
  readonly now?: boolean | undefined;
  readonly replyExpected?: boolean | undefined;
  /** A ferret's label for the message (`fy send --kind`); set only when a ferret made the call. */
  readonly label?: PeerMessageLabel | undefined;
  /** The caller's own idempotency key, from the request-id header. */
  readonly sendId: string;
  /** The SESSION that made this call, derived from the credential — never from the body. */
  readonly senderSessionId?: string | undefined;
  /** Who the send is FOR, from the admitted credential (never the body): a revive it causes launches as this origin. */
  readonly origin: LaunchOrigin;
}

/** The HTTP status and code each refusal answers with. */
const REFUSALS: Readonly<Record<SessionSendFailure, { readonly status: number; readonly code: string }>> = {
  invalid: { status: 400, code: 'invalid_request' },
  not_found: { status: 404, code: 'not-found' },
  refused: { status: 409, code: 'send_refused' },
  // `503`, not `409`: the session is not refusing, it is not ready yet, and the difference is exactly
  // what tells a caller to retry rather than to change what they asked for.
  pending: { status: 503, code: 'session_launching' },
  // `409` like a refusal, because the caller's next move is a decision about THIS send — press Enter on
  // it, clear it, retry it — and never a blind re-post, which is what a `5xx` invites.
  unconfirmed: { status: 409, code: SEND_UNCONFIRMED_CODE },
  failed: { status: 500, code: 'session_send_failed' },
};

/** Restates a send refusal in the HTTP vocabulary. */
function refuse(error: unknown): never {
  if (error instanceof SessionSendError) {
    // The person's draft rides in the body so the app can act on exactly that text; the message alone
    // quotes only its start.
    if (error.failure === 'refused' && error.draft !== undefined)
      throw new ApiError(409, error.message, COMPOSER_OCCUPIED_CODE, undefined, { draft: error.draft });
    if (error.failure === 'unconfirmed' && error.sendId !== undefined)
      throw new ApiError(409, error.message, SEND_UNCONFIRMED_CODE, undefined, { sendId: error.sendId });
    const refusal = REFUSALS[error.failure];
    throw new ApiError(refusal.status, error.message, refusal.code);
  }
  throw error;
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
 * The idempotency key, REQUIRED rather than generated.
 *
 * A send the daemon keyed by an id it invented itself would be idempotent against nothing: the whole
 * protection is that the CLIENT sends the same key on a retry, so a request whose answer was lost in
 * transit does not become a second message the agent reads and acts on twice. The client already
 * sends this header on every request.
 */
function sendId(context: RouteContext): string {
  const value = headerValue(context.request, FY_REQUEST_ID_HEADER)?.trim() ?? '';
  if (value === '')
    throw new ApiError(
      400,
      `a send must carry ${FY_REQUEST_ID_HEADER}: without it a retried request becomes a second message`,
      'missing_request_id',
    );
  return value;
}

/**
 * The session that made this call, when a teammate did rather than a person.
 *
 * Taken from Gate's own reading of the standing (`ferretOf`, as Agenda and Tidy do), never from the body
 * and never parsed here: a ferret's own credential names the ferret first, and only an agent admin call
 * falls back to the `ferret:<id>` actor Gate stamped. A warden or a person is no sender. `from` decides
 * two things that matter — how the message is attributed to the receiver, and whose declared wait it
 * ends — and a caller able to name itself could end any other session's park.
 */
function senderSessionId(context: RouteContext): string | undefined {
  return ferretOf(context);
}

/** What a send may carry when a guest writes it: their words and the message's own key. */
const GUEST_FIELDS: ReadonlySet<string> = new Set(['message', 'sendId']);

/**
 * A guest's send is words alone. Every other field acts for somebody else: it cuts a turn, takes the owner's draft, names a file or
 * a label. Refused rather than dropped, so nobody believes it was done; a field this route learns later is refused too.
 */
function refuseGuestFields(request: SendRequest): void {
  const other = Object.entries(request).find(([field, value]) => value !== undefined && !GUEST_FIELDS.has(field))?.[0];
  if (other !== undefined)
    throw new ApiError(403, `a guest sends words alone, not ${other}. Nothing was sent.`, 'guest_field');
}

/** Hands a running session its next turn. */
async function send(
  subsystem: SessionSendSubsystem,
  context: RouteContext,
  clearDraft: SentDraftClearer | undefined,
): Promise<ApiResponse> {
  const id = pathSessionId(context);
  const request = await parseBody(context.request, SendRequestSchema);
  const { guest } = context;
  if (guest !== undefined) refuseGuestFields(request);
  const sender = senderSessionId(context);
  const requestId = sendId(context);
  // The key lives in the header; a body that names a different one is two requests in one, so neither is honoured.
  if (request.sendId !== undefined && request.sendId !== requestId)
    throw new ApiError(
      400,
      `the body's sendId and ${FY_REQUEST_ID_HEADER} name two different sends; send one`,
      'invalid_request',
    );
  const result = await subsystem
    .send(id, {
      message: request.message,
      sendId: requestId,
      ...(guest === undefined ? {} : { guest }),
      ...(request.attachmentIds === undefined ? {} : { attachmentIds: request.attachmentIds }),
      ...(request.attachmentNames === undefined ? {} : { attachmentNames: request.attachmentNames }),
      ...(request.now === undefined ? {} : { now: request.now }),
      ...(request.replyExpected === undefined ? {} : { replyExpected: request.replyExpected }),
      // A label is a ferret's: the owner's and the daemon's messages are never held, so one is not honoured.
      ...(sender === undefined || request.label === undefined ? {} : { label: request.label }),
      ...(sender === undefined ? {} : { senderSessionId: sender }),
      // The credential decides whether a revive this send causes is an agent's: a Warden token has no sender yet is one.
      origin: isFerretCall(context)
        ? { kind: 'agent', ...(sender === undefined ? {} : { ferret: sender as FerretId }) }
        : PERSON_ORIGIN,
    })
    .catch(refuse);
  // Only once the send is accepted, and never at the send's expense: a draft that moved on, or a clearer
  // that refused, leaves the message exactly as sent.
  if (request.sharedDraft !== undefined && clearDraft !== undefined) {
    const outcome = await clearDraft(id, context.actor, requestId, request.sharedDraft).catch(() => undefined);
    if (outcome === 'invalid')
      throw new ApiError(400, 'the shared draft a send carries is not a draft position', 'invalid_request');
  }
  return jsonResponse(result);
}

/**
 * Stops the current turn.
 *
 * The body is parsed even though every field in it is optional, because `toolUseId` is not: a client
 * that names the question it means to abandon is asking for the bound-abandon path, and answering it
 * with a plain turn-stop would report success for an operation that never happened. It is refused
 * with the reason, which the header explains.
 */
async function interrupt(subsystem: SessionSendSubsystem, context: RouteContext): Promise<ApiResponse> {
  const id = pathSessionId(context);
  const request = await parseBody(context.request, InterruptSessionRequestSchema);
  if (request.toolUseId !== undefined)
    throw new ApiError(
      501,
      `abandoning structured question ${request.toolUseId} is not served: cancelling a rendered ` +
        'question means positively re-binding THAT question on the terminal before releasing it, and ' +
        'this daemon has no pane matchers, so it cannot tell the question you named from one that ' +
        'appeared afterwards — releasing the wrong overlay is worse than refusing',
      'question_abandon_unsupported',
    );
  const stopping = isFerretCall(context)
    ? subsystem.interrupt(id, request.cause, 'ferret')
    : subsystem.interrupt(id, request.cause);
  const view = await stopping.catch(refuse);
  return jsonResponse(view);
}

/**
 * `admin` scope — see the header for why a session cannot yet sign for itself.
 *
 * `noStore` because both answers are a live session view whose status is exactly what the call
 * changed; a cached one shows the session as it was before the turn started or stopped.
 */
export function sessionSendRoutes(
  subsystem: SessionSendSubsystem,
  clearDraft?: SentDraftClearer,
): readonly MountRoute[] {
  return [
    {
      method: 'POST',
      path: '/v1/ferrets/:ferretId/send',
      handle: async context => await send(subsystem, context, clearDraft),
    },
    {
      method: 'POST',
      path: '/v1/ferrets/:ferretId/interrupt',
      handle: async context => await interrupt(subsystem, context),
    },
    ...sendLedgerRoutes(subsystem),
  ];
}

/** The send id in the path, decoded. */
function pathSendId(context: RouteContext): string {
  const decoded = decodeParameter(context.params.get('sendId') ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the send id in the path is not usable', 'invalid_send_id');
  return decoded;
}

/** The queued message id in the path, decoded. */
function pathMessageId(context: RouteContext): string {
  const decoded = decodeParameter(context.params.get('messageId') ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the message id in the path is not usable', 'invalid_message_id');
  return decoded;
}

/** The longest a `GET …/sends/:sendId` is held open for its fate (`fy send --wait` asks again, ten rounds at most). */
const MAX_STATUS_WAIT_MS = 30_000;

/** A send-status read that waits for the send's fate to settle: for how long, and who is waiting. */
interface SendStatusWait {
  readonly waitMs: number;
  /** The waiter: the calling ferret, or the kind of caller. One waiter per caller and send. */
  readonly caller: string;
}

/** `?waitMs=` of a send-status read: a whole number from 1 to {@link MAX_STATUS_WAIT_MS}, or none. */
function statusWait(context: RouteContext): number | undefined {
  const { query } = context.request;
  for (const [name] of query) {
    if (name !== 'waitMs') throw new ApiError(400, `unknown send parameter ${name}`, 'unknown_parameter');
  }
  const raw = query.get('waitMs')?.[0];
  if (raw === undefined) return undefined;
  const waitMs = Number(raw);
  if (!Number.isSafeInteger(waitMs) || waitMs < 1 || waitMs > MAX_STATUS_WAIT_MS)
    throw new ApiError(400, `waitMs must be a whole number from 1 to ${MAX_STATUS_WAIT_MS}`, 'invalid_wait');
  return waitMs;
}

/** The page a sends or queue read asks for: `limit` (1 to {@link MAX_SEND_PAGE}) and `before`, the cursor a previous page named. */
function pageQuery(context: RouteContext, noun: string): SendPageQuery {
  const { query } = context.request;
  for (const [name] of query) {
    if (name !== 'limit' && name !== 'before')
      throw new ApiError(400, `unknown ${noun} parameter ${name}`, 'unknown_parameter');
  }
  const raw = query.get('limit')?.[0];
  const limit = raw === undefined ? DEFAULT_SEND_PAGE : Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SEND_PAGE)
    throw new ApiError(400, `a ${noun} limit must be a whole number from 1 to ${MAX_SEND_PAGE}`, 'invalid_limit');
  const before = query.get('before')?.[0];
  if (before === '') throw new ApiError(400, `a ${noun} cursor must not be empty`, 'invalid_cursor');
  return before === undefined ? { limit } : { limit, before };
}

/**
 * The validator of one page of a log, from the log's stamp and the page asked for (a different `limit` or cursor is a
 * different body), never from the page itself.
 */
const pageTag = (kind: 'sends' | 'queue', sessionId: string, stamp: string, query: SendPageQuery): string =>
  `"${createHash('sha256')
    .update(JSON.stringify([kind, sessionId, stamp, query.limit, query.before ?? null]))
    .digest('base64url')}"`;

/** One page of a session's sends, or the refusal of a cursor that names none of them. */
async function sendsPage(subsystem: SessionSendSubsystem, context: RouteContext): Promise<ApiResponse> {
  const query = pageQuery(context, 'sends');
  const sessionId = pathSessionId(context);
  const build = async (): Promise<ApiResponse> => {
    const page =
      subsystem.sendsPage === undefined
        ? sendPage(await subsystem.sends(sessionId).catch(refuse), query)
        : await subsystem.sendsPage(sessionId, query).catch(refuse);
    if (page === undefined) throw new ApiError(400, `no send ${query.before ?? ''} to page from`, 'invalid_cursor');
    return jsonResponse(page);
  };
  // The tag is read BEFORE the ledger, so a send settled in between leaves the body newer than its tag, never older.
  const stamp = await subsystem.sendsStamp?.(sessionId).catch(refuse);
  return stamp === undefined
    ? await build()
    : await answerWhenChanged(context.request, pageTag('sends', sessionId, stamp, query), build);
}

/** One page of a session's durable queue, or the refusal of a cursor that names none of its messages. */
async function queueMessagesPage(subsystem: SessionSendSubsystem, context: RouteContext): Promise<ApiResponse> {
  const query = pageQuery(context, 'queue');
  const sessionId = pathSessionId(context);
  const build = async (): Promise<ApiResponse> => {
    const page = queuePage(await subsystem.queue(sessionId).catch(refuse), query, sessionId);
    if (page === undefined)
      throw new ApiError(400, `no queued message ${query.before ?? ''} to page from`, 'invalid_cursor');
    return jsonResponse(page);
  };
  const stamp = await subsystem.queueStamp?.(sessionId).catch(refuse);
  return stamp === undefined
    ? await build()
    : await answerWhenChanged(context.request, pageTag('queue', sessionId, stamp, query), build);
}

/**
 * `operator` minimum on the three ledger routes, for the reason the send itself carries it: a send
 * row is the message text, and a retry types it into a live terminal again.
 *
 * `noStore` because every answer is a fate that may change on the next look.
 */
function sendLedgerRoutes(subsystem: SessionSendSubsystem): readonly MountRoute[] {
  return [
    {
      method: 'GET',
      path: '/v1/ferrets/:ferretId/sends',
      // A page, not the whole ledger (`session/send/page.ts`): the newest sends and every open one.
      handle: async context => await sendsPage(subsystem, context),
    },
    // The durable queue every message will go through. Read-only until delivery moves onto it, and the
    // same words as the ledger rows above, so the same minimum.
    {
      method: 'GET',
      path: '/v1/ferrets/:ferretId/queue',
      // A page, not the whole log (`session/queue/page.ts`): the same window the sends above answer.
      handle: async context => await queueMessagesPage(subsystem, context),
    },
    // Editing or taking back a message only while it waits: the words are the sender's until a key goes
    // to the pane, and the agent's after. Governed as the send itself is.
    {
      method: 'PATCH',
      path: '/v1/ferrets/:ferretId/queue/:messageId',
      handle: async context => {
        const id = pathSessionId(context);
        const messageId = pathMessageId(context);
        const request = await parseBody(context.request, QueueEditRequestSchema);
        return jsonResponse(await subsystem.editQueued(id, messageId, request.text).catch(refuse));
      },
    },
    {
      method: 'DELETE',
      path: '/v1/ferrets/:ferretId/queue/:messageId',
      handle: async context =>
        jsonResponse(await subsystem.cancelQueued(pathSessionId(context), pathMessageId(context)).catch(refuse)),
    },
    {
      method: 'GET',
      path: '/v1/ferrets/:ferretId/sends/:sendId',
      handle: async context => {
        const waitMs = statusWait(context);
        // One waiter per caller and send: a ferret is named by the credential it came with, anyone else by its kind.
        const caller = senderSessionId(context) ?? context.actor ?? 'caller';
        return jsonResponse(
          await subsystem
            .sendStatus(
              pathSessionId(context),
              pathSendId(context),
              waitMs === undefined ? undefined : { waitMs, caller },
            )
            .catch(refuse),
        );
      },
    },
    // The message behind a pointer the transcript records. It is the same words the send row above
    // carries — the turn document is where a send writes them — so it takes the same minimum.
    {
      method: 'GET',
      path: '/v1/ferrets/:ferretId/handoffs/:name',
      handle: async context => {
        const name = SessionHandoffNameSchema.safeParse(decodeParameter(context.params.get('name') ?? ''));
        if (!name.success) throw new ApiError(400, 'the hand-off name in the path is not usable', 'invalid_handoff');
        return jsonResponse(await subsystem.handoff(pathSessionId(context), name.data).catch(refuse));
      },
    },
    {
      method: 'POST',
      path: '/v1/ferrets/:ferretId/sends/:sendId/retry',
      handle: async context => {
        const id = pathSessionId(context);
        const sendId = pathSendId(context);
        const request = await parseBody(context.request, SendRetryRequestSchema);
        return jsonResponse(await subsystem.retry(id, sendId, request.force === true).catch(refuse));
      },
    },
    // Cancel and Enter finish or take back a send, so they are governed exactly as the send and its
    // retry are: `operator`, no capability of their own. Each touches only the composer, and only
    // when it holds exactly that send's text — the service refuses anything else.
    {
      method: 'POST',
      path: '/v1/ferrets/:ferretId/sends/:sendId/cancel',
      handle: async context => {
        const id = pathSessionId(context);
        const sendId = pathSendId(context);
        await parseBody(context.request, SendCancelRequestSchema);
        return jsonResponse(await subsystem.cancel(id, sendId).catch(refuse));
      },
    },
    {
      method: 'POST',
      path: '/v1/ferrets/:ferretId/sends/:sendId/enter',
      handle: async context => {
        const id = pathSessionId(context);
        const sendId = pathSendId(context);
        await parseBody(context.request, SendEnterRequestSchema);
        return jsonResponse(await subsystem.submit(id, sendId).catch(refuse));
      },
    },
    // The person's own draft is not a send: no ledger row is behind it, and Enter or an erase is a key
    // into the agent's pane on text Ferretry did not type. So it is governed as every other key into
    // that pane is — `terminal.use` (docs/grants.md) — and audited as `terminal.input`, never with
    // the text. The service acts only while the composer still holds exactly `draft`.
    {
      method: 'POST',
      path: '/v1/ferrets/:ferretId/composer',
      handle: async context => {
        const id = pathSessionId(context);
        const request = await parseBody(context.request, ComposerDraftRequestSchema);
        return jsonResponse(await subsystem.composer(id, request).catch(refuse));
      },
    },
  ];
}
