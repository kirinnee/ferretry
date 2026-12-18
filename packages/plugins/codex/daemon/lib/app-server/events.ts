/**
 * What `codex app-server` says, as ONE closed union the rest of the plugin (and the Ferret-tail's `Translator<E>`)
 * can switch on. PURE: a string in, a value out; no transport, no clock, no I/O.
 *
 * The rules this file keeps:
 * - A line is parsed ONCE, here. A method this client does not read is {@link CodexIgnored}, never a throw.
 * - A method it reads, with a USED field of the wrong type, is {@link CodexWireError}: the caller degrades the
 *   channel (typed route) instead of acting on a half-understood message. Unknown extra fields are tolerated.
 * - A wire error names the method, the id and the field PATHS that failed. It never carries a value from the
 *   message: a log of it holds nothing but method names, ids and field names.
 * - Every event carries `threadId` (account-level `rate-limits` carries `null`), and, where the wire has them,
 *   `turnId`, `itemId` and `rpcId` (the JSON-RPC id of a server request).
 * - The readers are checked against the GENERATED 0.174.0 types at compile time (`reads`).
 */
import { z } from 'zod';
import type {
  AccountRateLimitsUpdatedNotification,
  AgentMessageDeltaNotification,
  CommandExecutionRequestApprovalParams,
  ErrorNotification,
  FileChangeRequestApprovalParams,
  ItemCompletedNotification,
  ItemStartedNotification,
  PermissionsRequestApprovalParams,
  ServerRequestResolvedNotification,
  ThreadQueueAddResponse,
  ThreadQueueChangedNotification,
  ThreadStartResponse,
  ThreadStatusChangedNotification,
  ThreadTokenUsageUpdatedNotification,
  ToolRequestUserInputParams,
  TurnCompletedNotification,
  TurnStartedNotification,
  TurnStartResponse,
} from '../../../contract/app-server/generated/0.174.0/index.ts';
import { reads } from './wire-check.ts';

/** A JSON-RPC id as the app-server writes it. */
export type CodexRpcId = string | number;

/** What a thread is doing, as the server reports it (`unknown` is only ever the view's own word for "not heard yet"). */
export type CodexThreadStatus = 'notLoaded' | 'idle' | 'systemError' | 'active';

/** Why a thread is active but not working: it waits on a person. */
export type CodexActiveFlag = 'waitingOnApproval' | 'waitingOnUserInput';

export type CodexTurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress';

/** The four kinds of question the server can put to a client. The words are the tail's `ApprovalKind`. */
export type CodexApprovalKind = 'command' | 'file-change' | 'permission' | 'user-input';

export interface CodexTokenCounts {
  readonly total: number;
  readonly input: number;
  readonly cachedInput: number;
  readonly output: number;
  readonly reasoningOutput: number;
}

interface CodexRateWindow {
  readonly usedPercent: number;
  readonly windowMinutes: number | null;
  readonly resetsAt: number | null;
}

/** One rate-limit snapshot. A field the server left out of a sparse update is absent, never "cleared". */
export interface CodexRateLimits {
  readonly limitId?: string;
  readonly primary?: CodexRateWindow;
  readonly secondary?: CodexRateWindow;
  readonly planType?: string;
  readonly reachedType?: string;
}

/** Fields every parsed event may carry. `at` is the server's own `emittedAtMs` (epoch ms), when it wrote one. */
interface Stamp {
  readonly at?: number;
}

interface CodexThreadStarted extends Stamp {
  readonly type: 'thread-started';
  readonly threadId: string;
}

/** The thread as a `thread/start` or `thread/resume` reply describes it: the re-sync point after a reconnect. */
export interface CodexThreadSnapshot extends Stamp {
  readonly type: 'thread-snapshot';
  readonly threadId: string;
  readonly status: CodexThreadStatus;
  readonly flags: readonly CodexActiveFlag[];
  /** The newest turn still in progress, when the reply lists one. */
  readonly activeTurnId?: string;
}

interface CodexThreadStatusChanged extends Stamp {
  readonly type: 'thread-status';
  readonly threadId: string;
  readonly status: CodexThreadStatus;
  readonly flags: readonly CodexActiveFlag[];
}

interface CodexTurnStarted extends Stamp {
  readonly type: 'turn-started';
  readonly threadId: string;
  readonly turnId: string;
}

interface CodexTurnCompleted extends Stamp {
  readonly type: 'turn-completed';
  readonly threadId: string;
  readonly turnId: string;
  readonly status: CodexTurnStatus;
  /** The turn's own error message, when it carries one. */
  readonly error?: string;
}

interface CodexItemEvent extends Stamp {
  readonly type: 'item-started' | 'item-completed';
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  /** The item's own tag (`agentMessage`, `commandExecution`, …): open, so a new kind never fails a parse. */
  readonly itemType: string;
  /** The whole text, for an `agentMessage` item only. */
  readonly text?: string;
  readonly phase?: string;
}

interface CodexAgentDelta extends Stamp {
  readonly type: 'agent-delta';
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  readonly delta: string;
}

interface CodexTokenUsage extends Stamp {
  readonly type: 'token-usage';
  readonly threadId: string;
  readonly turnId: string;
  readonly total: CodexTokenCounts;
  readonly last: CodexTokenCounts;
  readonly contextWindow: number | null;
}

/** Account-level: it belongs to no thread, so `threadId` is `null`. */
interface CodexRateLimitsUpdated extends Stamp {
  readonly type: 'rate-limits';
  readonly threadId: null;
  readonly rateLimits: CodexRateLimits;
}

interface CodexApprovalRequested extends Stamp {
  readonly type: 'approval-requested';
  readonly threadId: string;
  readonly turnId: string;
  readonly itemId: string;
  /** The server request's JSON-RPC id: the id an answer must carry. */
  readonly rpcId: CodexRpcId;
  readonly approval: CodexApprovalKind;
  /** One line for a person. NOT masked here; whoever shows it masks it. */
  readonly summary: string;
  /** The decisions the server lists (command approvals), by name. */
  readonly decisions?: readonly string[];
}

interface CodexRequestResolved extends Stamp {
  readonly type: 'request-resolved';
  readonly threadId: string;
  readonly rpcId: CodexRpcId;
}

interface CodexTurnError extends Stamp {
  readonly type: 'turn-error';
  readonly threadId: string;
  readonly turnId: string;
  readonly message: string;
  readonly willRetry: boolean;
}

/**
 * The thread's queue of next-turn messages changed (`thread/queue/changed`). The notification names only the thread, not
 * the new contents: whoever needs them asks `thread/queue/list`.
 */
interface CodexQueueChanged extends Stamp {
  readonly type: 'queue-changed';
  readonly threadId: string;
}

/** Said by the link, never parsed: the connection to this thread's server was lost and re-opened. Deltas in between are gone. */
interface CodexReconnected extends Stamp {
  readonly type: 'reconnected';
  readonly threadId: string;
}

export type CodexEvent =
  | CodexThreadStarted
  | CodexThreadSnapshot
  | CodexThreadStatusChanged
  | CodexTurnStarted
  | CodexTurnCompleted
  | CodexItemEvent
  | CodexAgentDelta
  | CodexTokenUsage
  | CodexRateLimitsUpdated
  | CodexApprovalRequested
  | CodexRequestResolved
  | CodexTurnError
  | CodexQueueChanged
  | CodexReconnected;

/** A well-formed message this client does not read. `request` is true for a server REQUEST (it still wants an answer). */
interface CodexIgnored {
  readonly type: 'ignored';
  readonly method: string;
  readonly request: boolean;
  readonly rpcId?: CodexRpcId;
}

/** A message that was not understood. `reason` is field paths only, never a value. */
export interface CodexWireError {
  readonly type: 'wire-error';
  readonly method?: string;
  readonly rpcId?: CodexRpcId;
  readonly reason: string;
}

/** The answer to one of OUR requests. */
interface CodexReply {
  readonly type: 'reply';
  readonly rpcId: CodexRpcId;
  readonly result: unknown;
}

/** The server refused one of OUR requests. */
interface CodexRpcFailure {
  readonly type: 'rpc-error';
  readonly rpcId: CodexRpcId;
  readonly code?: number;
  readonly message: string;
}

export type CodexMessage = CodexEvent | CodexIgnored | CodexWireError | CodexReply | CodexRpcFailure;

/** What a `thread/queue/add` reply proves: the server queued the message for the next turn and named it. */
export interface CodexQueued {
  readonly type: 'queued';
  readonly submissionId: string;
  readonly clientUserMessageId: string;
}

/** What a `turn/start` reply proves: the server accepted the turn and named it. */
export interface CodexTurnAccepted {
  readonly type: 'turn-accepted';
  readonly turnId: string;
  readonly status: CodexTurnStatus;
}

// ── wire readers (every one checked against the generated type it reads) ────────────────────────────────────────────

const rpcId = z.union([z.string(), z.number()]);
const flagName = z.enum(['waitingOnApproval', 'waitingOnUserInput']);
const turnStatusName = z.enum(['completed', 'interrupted', 'failed', 'inProgress']);

const turnWire = z.looseObject({
  id: z.string(),
  status: turnStatusName,
  error: z.looseObject({ message: z.string() }).nullish(),
});
const threadStatusWire = z.discriminatedUnion('type', [
  z.looseObject({ type: z.literal('notLoaded') }),
  z.looseObject({ type: z.literal('idle') }),
  z.looseObject({ type: z.literal('systemError') }),
  z.looseObject({ type: z.literal('active'), activeFlags: z.array(flagName) }),
]);
const tokenBreakdown = z.looseObject({
  totalTokens: z.number(),
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  outputTokens: z.number(),
  reasoningOutputTokens: z.number(),
});
const rateWindow = z.looseObject({
  usedPercent: z.number(),
  windowDurationMins: z.number().nullable(),
  resetsAt: z.number().nullable(),
});
const itemWire = z.looseObject({
  type: z.string(),
  id: z.string(),
  text: z.string().optional(),
  phase: z.string().nullish(),
});

const threadStatusChanged = reads<ThreadStatusChangedNotification>()(
  z.looseObject({ threadId: z.string(), status: threadStatusWire }),
);
const turnStarted = reads<TurnStartedNotification>()(z.looseObject({ threadId: z.string(), turn: turnWire }));
const turnCompleted = reads<TurnCompletedNotification>()(z.looseObject({ threadId: z.string(), turn: turnWire }));
const itemStarted = reads<ItemStartedNotification>()(
  z.looseObject({ threadId: z.string(), turnId: z.string(), item: itemWire }),
);
const itemCompleted = reads<ItemCompletedNotification>()(
  z.looseObject({ threadId: z.string(), turnId: z.string(), item: itemWire }),
);
const agentDelta = reads<AgentMessageDeltaNotification>()(
  z.looseObject({ threadId: z.string(), turnId: z.string(), itemId: z.string(), delta: z.string() }),
);
const tokenUsage = reads<ThreadTokenUsageUpdatedNotification>()(
  z.looseObject({
    threadId: z.string(),
    turnId: z.string(),
    tokenUsage: z.looseObject({
      total: tokenBreakdown,
      last: tokenBreakdown,
      modelContextWindow: z.number().nullable(),
    }),
  }),
);
const rateLimitsUpdated = reads<AccountRateLimitsUpdatedNotification>()(
  z.looseObject({
    rateLimits: z.looseObject({
      limitId: z.string().nullable(),
      primary: rateWindow.nullable(),
      secondary: rateWindow.nullable(),
      planType: z.string().nullable(),
      rateLimitReachedType: z.string().nullable(),
    }),
  }),
);
const errorNotification = reads<ErrorNotification>()(
  z.looseObject({
    threadId: z.string(),
    turnId: z.string(),
    willRetry: z.boolean(),
    error: z.looseObject({ message: z.string() }),
  }),
);
const requestResolved = reads<ServerRequestResolvedNotification>()(
  z.looseObject({ threadId: z.string(), requestId: rpcId }),
);
const threadStarted = reads<{ thread: ThreadStartResponse['thread'] }>()(
  z.looseObject({ thread: z.looseObject({ id: z.string() }) }),
);

const commandApproval = reads<CommandExecutionRequestApprovalParams>()(
  z.looseObject({
    threadId: z.string(),
    turnId: z.string(),
    itemId: z.string(),
    reason: z.string().nullish(),
    command: z.string().nullish(),
    availableDecisions: z.array(z.union([z.string(), z.looseObject({})])).nullish(),
  }),
);
const fileChangeApproval = reads<FileChangeRequestApprovalParams>()(
  z.looseObject({
    threadId: z.string(),
    turnId: z.string(),
    itemId: z.string(),
    reason: z.string().nullish(),
    grantRoot: z.string().nullish(),
  }),
);
const permissionsApproval = reads<PermissionsRequestApprovalParams>()(
  z.looseObject({ threadId: z.string(), turnId: z.string(), itemId: z.string(), reason: z.string().nullable() }),
);
const userInputRequest = reads<ToolRequestUserInputParams>()(
  z.looseObject({
    threadId: z.string(),
    turnId: z.string(),
    itemId: z.string(),
    questions: z.array(z.looseObject({ header: z.string(), question: z.string() })),
  }),
);

// ── the shared parts of a reply to thread/start and thread/resume, and of turn/start ────────────────────────────────

const threadReply = reads<ThreadStartResponse>()(
  z.looseObject({
    thread: z.looseObject({ id: z.string(), status: threadStatusWire, turns: z.array(turnWire) }),
  }),
);
const turnReply = reads<TurnStartResponse>()(z.looseObject({ turn: turnWire }));
const queueReply = reads<ThreadQueueAddResponse>()(
  z.looseObject({ queuedSubmission: z.looseObject({ id: z.string(), clientUserMessageId: z.string() }) }),
);
const queueChanged = reads<ThreadQueueChangedNotification>()(z.looseObject({ threadId: z.string() }));

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A summary line is one line and bounded: a command can be a whole script. */
const MAX_SUMMARY = 1000;

const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > MAX_SUMMARY ? `${flat.slice(0, MAX_SUMMARY - 1)}…` : flat;
};

const or = (...candidates: readonly (string | null | undefined)[]): string => {
  for (const candidate of candidates)
    if (candidate !== undefined && candidate !== null && candidate.trim() !== '') return candidate;
  return '';
};

/** Field paths of a failed parse, never its values (a zod message can quote what it saw; a path cannot). */
const reasonOf = (error: z.ZodError): string =>
  [...new Set(error.issues.map(issue => (issue.path.length === 0 ? '(root)' : issue.path.join('.'))))].join(', ');

const counts = (wire: z.infer<typeof tokenBreakdown>): CodexTokenCounts => ({
  total: wire.totalTokens,
  input: wire.inputTokens,
  cachedInput: wire.cachedInputTokens,
  output: wire.outputTokens,
  reasoningOutput: wire.reasoningOutputTokens,
});

const window = (wire: z.infer<typeof rateWindow>): CodexRateWindow => ({
  usedPercent: wire.usedPercent,
  windowMinutes: wire.windowDurationMins,
  resetsAt: wire.resetsAt,
});

const statusOf = (
  wire: z.infer<typeof threadStatusWire>,
): { status: CodexThreadStatus; flags: readonly CodexActiveFlag[] } =>
  wire.type === 'active' ? { status: 'active', flags: wire.activeFlags } : { status: wire.type, flags: [] };

const decisionName = (decision: string | object): string =>
  typeof decision === 'string' ? decision : (Object.keys(decision)[0] ?? '');

// ── notifications ───────────────────────────────────────────────────────────────────────────────────────────────────

type Handler = (params: unknown) => CodexEvent | z.ZodError;

/** Run one schema; a failure is handed back as the error, a success goes to `build`. */
const via =
  <S>(schema: z.ZodType<S>, build: (wire: S) => CodexEvent): Handler =>
  params => {
    const parsed = schema.safeParse(params);
    return parsed.success ? build(parsed.data) : parsed.error;
  };

const itemEvent =
  (type: CodexItemEvent['type']) =>
  (wire: z.infer<typeof itemStarted>): CodexItemEvent => ({
    type,
    threadId: wire.threadId,
    turnId: wire.turnId,
    itemId: wire.item.id,
    itemType: wire.item.type,
    ...(wire.item.type === 'agentMessage' && wire.item.text !== undefined ? { text: wire.item.text } : {}),
    ...(wire.item.phase === undefined || wire.item.phase === null ? {} : { phase: wire.item.phase }),
  });

const NOTIFICATIONS: Readonly<Record<string, Handler>> = {
  'thread/started': via(threadStarted, wire => ({ type: 'thread-started', threadId: wire.thread.id })),
  'thread/status/changed': via(threadStatusChanged, wire => ({
    type: 'thread-status',
    threadId: wire.threadId,
    ...statusOf(wire.status),
  })),
  'turn/started': via(turnStarted, wire => ({ type: 'turn-started', threadId: wire.threadId, turnId: wire.turn.id })),
  'turn/completed': via(turnCompleted, wire => ({
    type: 'turn-completed',
    threadId: wire.threadId,
    turnId: wire.turn.id,
    status: wire.turn.status,
    ...(wire.turn.error ? { error: wire.turn.error.message } : {}),
  })),
  'item/started': via(itemStarted, itemEvent('item-started')),
  'item/completed': via(itemCompleted, itemEvent('item-completed')),
  'item/agentMessage/delta': via(agentDelta, wire => ({
    type: 'agent-delta',
    threadId: wire.threadId,
    turnId: wire.turnId,
    itemId: wire.itemId,
    delta: wire.delta,
  })),
  'thread/tokenUsage/updated': via(tokenUsage, wire => ({
    type: 'token-usage',
    threadId: wire.threadId,
    turnId: wire.turnId,
    total: counts(wire.tokenUsage.total),
    last: counts(wire.tokenUsage.last),
    contextWindow: wire.tokenUsage.modelContextWindow,
  })),
  'account/rateLimits/updated': via(rateLimitsUpdated, wire => ({
    type: 'rate-limits',
    threadId: null,
    rateLimits: {
      ...(wire.rateLimits.limitId === null ? {} : { limitId: wire.rateLimits.limitId }),
      ...(wire.rateLimits.primary === null ? {} : { primary: window(wire.rateLimits.primary) }),
      ...(wire.rateLimits.secondary === null ? {} : { secondary: window(wire.rateLimits.secondary) }),
      ...(wire.rateLimits.planType === null ? {} : { planType: wire.rateLimits.planType }),
      ...(wire.rateLimits.rateLimitReachedType === null ? {} : { reachedType: wire.rateLimits.rateLimitReachedType }),
    },
  })),
  error: via(errorNotification, wire => ({
    type: 'turn-error',
    threadId: wire.threadId,
    turnId: wire.turnId,
    message: wire.error.message,
    willRetry: wire.willRetry,
  })),
  'thread/queue/changed': via(queueChanged, wire => ({ type: 'queue-changed', threadId: wire.threadId })),
  'serverRequest/resolved': via(requestResolved, wire => ({
    type: 'request-resolved',
    threadId: wire.threadId,
    rpcId: wire.requestId,
  })),
};

// ── server requests: the questions the server puts to a client ──────────────────────────────────────────────────────

type RequestHandler = (params: unknown, id: CodexRpcId) => CodexEvent | z.ZodError;

const asking =
  <S extends { readonly threadId: string; readonly turnId: string; readonly itemId: string }>(
    schema: z.ZodType<S>,
    approval: CodexApprovalKind,
    describe: (wire: S) => string,
    decisions?: (wire: S) => readonly string[] | undefined,
  ): RequestHandler =>
  (params, id) => {
    const parsed = schema.safeParse(params);
    if (!parsed.success) return parsed.error;
    const wire = parsed.data;
    const named = decisions?.(wire);
    return {
      type: 'approval-requested',
      threadId: wire.threadId,
      turnId: wire.turnId,
      itemId: wire.itemId,
      rpcId: id,
      approval,
      summary: oneLine(describe(wire)),
      ...(named === undefined ? {} : { decisions: named }),
    };
  };

const REQUESTS: Readonly<Record<string, RequestHandler>> = {
  'item/commandExecution/requestApproval': asking(
    commandApproval,
    'command',
    wire => or(wire.command, wire.reason) || 'Run a command',
    wire => wire.availableDecisions?.map(decisionName),
  ),
  'item/fileChange/requestApproval': asking(
    fileChangeApproval,
    'file-change',
    wire => or(wire.reason) || (wire.grantRoot ? `Write under ${wire.grantRoot}` : 'Change files'),
  ),
  'item/permissions/requestApproval': asking(
    permissionsApproval,
    'permission',
    wire => or(wire.reason) || 'Extra permissions',
  ),
  'item/tool/requestUserInput': asking(
    userInputRequest,
    'user-input',
    wire => or(wire.questions[0]?.question, wire.questions[0]?.header) || 'A question',
  ),
};

// ── the entry points ────────────────────────────────────────────────────────────────────────────────────────────────

const envelope = z.looseObject({
  id: rpcId.optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number().optional(), message: z.string().optional() }).optional(),
  emittedAtMs: z.number().optional(),
});

/** The failure a handler returned, as the caller's value. */
const wireError = (reason: string, method?: string, id?: CodexRpcId): CodexWireError => ({
  type: 'wire-error',
  reason,
  ...(method === undefined ? {} : { method }),
  ...(id === undefined ? {} : { rpcId: id }),
});

/**
 * Parse one text frame (or stdio line) from the server.
 * Total: it never throws, whatever the input.
 */
export function parseServerMessage(raw: string): CodexMessage {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return wireError('not JSON');
  }
  const head = envelope.safeParse(json);
  if (!head.success) return wireError(reasonOf(head.error));
  const { id, method, params, result, error, emittedAtMs } = head.data;
  if (method !== undefined) {
    const handled = id === undefined ? NOTIFICATIONS[method]?.(params) : REQUESTS[method]?.(params, id);
    if (handled === undefined)
      return { type: 'ignored', method, request: id !== undefined, ...(id === undefined ? {} : { rpcId: id }) };
    if (handled instanceof z.ZodError) return wireError(reasonOf(handled), method, id);
    return emittedAtMs === undefined ? handled : { ...handled, at: emittedAtMs };
  }
  if (id === undefined) return wireError('neither a method nor an id');
  if (error !== undefined) {
    return {
      type: 'rpc-error',
      rpcId: id,
      message: error.message ?? 'the server refused the request',
      ...(error.code === undefined ? {} : { code: error.code }),
    };
  }
  if (result === undefined) return wireError('a reply with neither result nor error', undefined, id);
  return { type: 'reply', rpcId: id, result };
}

/** Read the result of `thread/start` or `thread/resume` as a re-sync point for the view. */
export function parseThreadReply(result: unknown): CodexThreadSnapshot | CodexWireError {
  const parsed = threadReply.safeParse(result);
  if (!parsed.success) return wireError(reasonOf(parsed.error));
  const { thread } = parsed.data;
  const active = thread.turns.findLast(turn => turn.status === 'inProgress');
  return {
    type: 'thread-snapshot',
    threadId: thread.id,
    ...statusOf(thread.status),
    ...(active === undefined ? {} : { activeTurnId: active.id }),
  };
}

/** Read the result of `turn/start`: the turn id is the proof the server took the message as a new turn. */
export function parseTurnStartReply(result: unknown): CodexTurnAccepted | CodexWireError {
  const parsed = turnReply.safeParse(result);
  if (!parsed.success) return wireError(reasonOf(parsed.error));
  return { type: 'turn-accepted', turnId: parsed.data.turn.id, status: parsed.data.turn.status };
}

/** Read the result of `thread/queue/add`: the submission id is the proof the message waits for the next turn. */
export function parseQueueAddReply(result: unknown): CodexQueued | CodexWireError {
  const parsed = queueReply.safeParse(result);
  if (!parsed.success) return wireError(reasonOf(parsed.error));
  const { queuedSubmission } = parsed.data;
  return {
    type: 'queued',
    submissionId: queuedSubmission.id,
    clientUserMessageId: queuedSubmission.clientUserMessageId,
  };
}
