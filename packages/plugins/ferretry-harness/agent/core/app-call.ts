/**
 * An MCP App's request, as the runner relays it (`_ferretry/app_call`): the one place an app's call meets the ferret's own
 * permission path. The browser's consent sheet is a convenience of the page; THIS is the gate that cannot be skipped by posting to
 * the route directly: a `tools/call` is a `session/request_permission` on the session that showed the app, so it runs under that
 * ferret's permission mode (the runner auto-allows `allow-once`, shows the person under `ask`) and is visible to Warden, and it runs
 * only when the answer is an explicit allow. A `resources/read` of the app's own `ui://` resource is a read and is not asked.
 *
 * The app is found by the hash in the SESSION'S OWN journal (the tool result that named it), never by anything the caller says, and
 * the daemon's `server` must be the server that result named.
 *
 * AN ASK ENDS WITH ITS REQUEST. The daemon's request has a deadline; an ask or a call that outlived it would run a tool the app was
 * already told had failed (a late Allow, then a retry: a second card, a second run). So both are bounded by the session's lifetime AND
 * by the deadline minus a margin; the ask has less still (the call's own time is kept back), so a person's Allow always leaves the
 * call room to finish before the daemon gives up. Past the deadline the answer is a refusal and the tool is never called. Every refusal is a fixed sentence: nothing a server or an argument
 * said is ever put in an error.
 */
import {
  APP_CALL_DEADLINE_MS,
  APP_CALL_MARGIN_MS,
  APP_CALL_TIMEOUT_MS,
  AppCallRequestSchema,
  type AppRef,
  type AppResult,
  AppServerSchema,
  type McpHost,
  Sha256Schema,
} from '../../contract/index.ts';
import { randomUUID } from 'node:crypto';
import { allowed } from './permission.ts';
import { INVALID_PARAMS, NOT_FOUND, RpcError, type RpcAnswer } from './rpc.ts';
import { boundInput } from './updates.ts';

/** A refusal the person's allow did not cover (denied, cancelled, the server not reachable): the app's call did not run. */
const APP_CALL_REFUSED = -32003;

export interface AppCallSession {
  /** Aborted when the session closes: an ask or a call still waiting then ends. */
  readonly signal: AbortSignal;
  /** The app this session showed under that hash. */
  appOf(sha256: string): AppRef | undefined;
  /** `session/request_permission` for this session; resolves `cancelled` when `signal` aborts. */
  ask(toolCall: Record<string, unknown>, signal: AbortSignal): Promise<RpcAnswer | 'cancelled'>;
  /** The MCP host's own answer (F): it checks the server, the tool's `app` visibility, the bounds, and masks the result. */
  call: McpHost['callFromApp'];
}

/** How long the whole request, and the ask alone, may take (overridable only by a test). */
export interface AppCallLimits {
  readonly requestMs: number;
  readonly askMs: number;
}
export const APP_CALL_LIMITS: AppCallLimits = {
  requestMs: APP_CALL_DEADLINE_MS - APP_CALL_MARGIN_MS,
  askMs: APP_CALL_DEADLINE_MS - APP_CALL_MARGIN_MS - APP_CALL_TIMEOUT_MS,
};

export async function handleAppCall(
  raw: unknown,
  find: (sha256: string) => AppCallSession | undefined,
  limits: AppCallLimits = APP_CALL_LIMITS,
): Promise<AppResult> {
  const fields = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const sha256 = Sha256Schema.safeParse(fields.sha256);
  const server = AppServerSchema.safeParse(fields.server);
  const request = AppCallRequestSchema.safeParse({ method: fields.method, params: fields.params });
  if (!sha256.success || !server.success || server.data === undefined || !request.success)
    throw new RpcError(INVALID_PARAMS, 'the app call is not one this agent takes');
  const session = find(sha256.data);
  const app = session?.appOf(sha256.data);
  if (session === undefined || app === undefined) throw new RpcError(NOT_FOUND, 'this ferret has not shown that app');
  // The daemon names the server from the runner's own record of the app: it must be the server that served it.
  if (app.server !== server.data) throw new RpcError(APP_CALL_REFUSED, 'that app was not served by that MCP server');
  const call = request.data;
  // The session's lifetime, and the request's own deadline: whichever ends first ends the ask and the call.
  const deadline = AbortSignal.any([session.signal, AbortSignal.timeout(limits.requestMs)]);
  if (call.method === 'tools/call') {
    const asking = AbortSignal.any([session.signal, AbortSignal.timeout(limits.askMs)]);
    const answer = await session.ask(
      {
        toolCallId: `app_call_${randomUUID()}`,
        title: `app ${app.server}: ${call.params.name}`,
        kind: 'other',
        rawInput: boundInput({ server: app.server, tool: call.params.name, arguments: call.params.arguments ?? {} }),
      },
      asking,
    );
    // A cancelled ask, an answer that came after the deadline, and a refusal are the same: the tool is not called.
    if (answer === 'cancelled' || answer.error !== undefined || !allowed(answer.result) || deadline.aborted)
      throw new RpcError(APP_CALL_REFUSED, 'the app’s tool call was not allowed');
  }
  const done = await session.call({ sha256: sha256.data, server: app.server, request: call, signal: deadline });
  // F's sentence is already masked and holds no argument text; it is still not passed on: the person's card said what was asked.
  if (!done.ok) throw new RpcError(APP_CALL_REFUSED, 'the app’s call could not be made');
  return done.result;
}
