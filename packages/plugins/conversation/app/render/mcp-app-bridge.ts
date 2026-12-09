/**
 * The host half of an MCP App's conversation: the state machine that answers what the app asks and sends what the
 * app may be told. No DOM and no daemon — everything it can DO is a port handed in, so each rule below is a unit
 * test and the security review reads one file.
 *
 * WHAT IT ANSWERS (everything else is `-32601`): `ui/initialize` (theme, display, size, locale — no identity, no ids),
 * `ping`, `tools/call`, `resources/read`, `ui/message`, `ui/open-link`; and it hears `ui/notifications/initialized`
 * and `ui/notifications/size-changed`. `ui/update-model-context`, `ui/request-display-mode`, sampling, downloads —
 * refused. Names the app sends are data, never code paths: a method not in the switch is a refusal.
 *
 * WHAT IT SENDS, in the spec's order and no sooner: nothing before `ui/notifications/initialized`; then
 * `tool-partial`s while the arguments stream, `tool-input` ONCE, then `tool-result` (the masked text the chat shows).
 * `ui/resource-teardown` goes before a frame is removed.
 *
 * THE CONSENT RULE: an app's `tools/call` reaches the daemon only after the PERSON said yes, in a sheet the PARENT
 * draws (outside the frame, naming the tool and every argument). "Allow this tool for this ferret until it stops" is
 * remembered in a `McpAppGrants` the parent owns; nothing the app says can write to it. Sheets are asked one at a
 * time, so two calls in flight cannot race a "this tool" answer into a second prompt being skipped.
 *
 * `ui/message` NEVER sends: it becomes a composer DRAFT labelled with the app, and the person presses send.
 * `ui/open-link` is `https:` only, confirmed with the full address, and opened without an opener or a referrer.
 */
import {
  admitLink,
  argumentsForReview,
  clampHeight,
  InitializeParams,
  jsonBytes,
  MCP_APP_LIMITS,
  MCP_APP_PROTOCOL_VERSION,
  MessageParams,
  messageText,
  type McpAppCallRequest,
  type McpAppRef,
  OpenLinkParams,
  parseMcpAppRpc,
  RPC,
  ResourceReadParams,
  SizeParams,
  ToolCallParams,
} from './mcp-app-wire.ts';

/** The person's answer to a call sheet. */
export type McpAppConsent = 'once' | 'tool' | 'deny';

export interface McpAppToolRequest {
  readonly server: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

/** Who a remembered answer belongs to: ONE run of ONE ferret, and ONE server identity. */
export interface McpAppGrantScope {
  readonly ferretId: string;
  /** The ferret's RUN: an id that changes on every start or resume (the ACP session id / launch stamp). */
  readonly runId: string;
  /** The server's identity digest (its config), so a re-pointed server NAME is a different server. */
  readonly serverDigest: string;
}

/**
 * Remembered "Allow this tool" answers, keyed by (ferret, RUN, server digest, tool) — never a ferret id or a server
 * name alone, so a restarted ferret or a re-pointed server starts with nothing granted. Lives in the parent.
 *
 * "UNTIL THE FERRET STOPS" is the owner of this object's job: whoever mounts the hosts (J2) calls `clearRun(runId)`
 * when the ferret's stopped event arrives — not when a row happens to notice. `clearFerret(ferretId)` ends every run
 * of that ferret. A key that names a new run can never match an old grant, so a missed clear still fails safe.
 */
export class McpAppGrants {
  private readonly allowed = new Set<string>();

  private static key(scope: McpAppGrantScope, tool: string): string {
    return JSON.stringify([scope.ferretId, scope.runId, scope.serverDigest, tool]);
  }

  has(scope: McpAppGrantScope, tool: string): boolean {
    return this.allowed.has(McpAppGrants.key(scope, tool));
  }

  allow(scope: McpAppGrantScope, tool: string): void {
    this.allowed.add(McpAppGrants.key(scope, tool));
  }

  /** Ends every grant of one run (the ferret stopped). */
  clearRun(runId: string): void {
    this.clearWhere(entry => entry[1] === runId);
  }

  /** Ends every grant of every run of one ferret. */
  clearFerret(ferretId: string): void {
    this.clearWhere(entry => entry[0] === ferretId);
  }

  private clearWhere(match: (entry: readonly string[]) => boolean): void {
    for (const entry of [...this.allowed]) if (match(JSON.parse(entry) as string[])) this.allowed.delete(entry);
  }
}

interface McpAppContext {
  readonly theme: 'dark' | 'light';
  readonly locale: string;
  /** The column's width in CSS px, for `containerDimensions`. */
  readonly width: number;
}

export interface McpAppBridgeDeps {
  readonly ferretId: string;
  /** The ferret's current run id, read when a call arrives. Without it no grant is remembered (every call asks). */
  readonly runId?: () => string | undefined;
  /** Whether the ferret is still running, read when an answer arrives. A stopped ferret's grants are never stored. */
  readonly ferretActive?: () => boolean;
  readonly app: McpAppRef;
  /** The label a draft carries: "from <app>". */
  readonly appName: string;
  readonly grants: McpAppGrants;
  readonly context: () => McpAppContext;
  /**
   * Shows the sheet in the PARENT; resolves with the person's answer. `canRemember` false means the sheet must not
   * offer "allow this tool" (no run id or no server identity to scope it to).
   */
  readonly askConsent: (
    request: McpAppToolRequest,
    options: { readonly canRemember: boolean },
  ) => Promise<McpAppConsent>;
  /** Shows the link sheet; resolves true only on an explicit yes. */
  readonly confirmLink: (url: string) => Promise<boolean>;
  readonly openLink: (url: string) => void;
  /** POST …/call. Throws on a refusal; the result is already masked. */
  readonly call: (request: McpAppCallRequest) => Promise<unknown>;
  readonly draft: (draft: { readonly from: string; readonly text: string }) => void;
  readonly resize: (heightPx: number) => void;
  /** An app asked for something the host refuses, for the audit-minded: a method name, never a payload. */
  readonly onRefused?: (method: string) => void;
  /** Injected so a test can shorten the waits; the product passes nothing. */
  readonly timers?: { readonly callTimeoutMs?: number; readonly teardownMs?: number };
}

export interface McpAppBridge {
  /** Wires the outgoing side once the frame's port exists. Nothing is sent before `ui/notifications/initialized`. */
  attach(post: (message: unknown) => void): void;
  /** One message from the frame. Never throws; never trusts. */
  receive(raw: unknown): Promise<void>;
  /** The arguments, final. Sent at most once, before any result. */
  setToolInput(input: Readonly<Record<string, unknown>>): void;
  /** Best-effort partial arguments while they stream. Dropped once the final input is set. */
  setToolInputPartial(input: Readonly<Record<string, unknown>>): void;
  /** The masked text the chat shows. */
  setToolResult(text: string, isError: boolean): void;
  /** The theme changed under a running app. */
  setTheme(theme: 'dark' | 'light'): void;
  /** `ui/resource-teardown`, then the answer or a short wait. Idempotent. */
  teardown(reason: string): Promise<void>;
  /** Stops answering and sending; used when the frame is gone or navigated. */
  close(): void;
  /**
   * A fresh app instance is about to load into the same bridge (a remount): the handshake state starts over, the
   * arguments and result the host set are kept so the new instance is told them again.
   */
  reset(): void;
  /** True once the app has said `ui/notifications/initialized`. */
  readonly ready: boolean;
}

type Id = string | number;

class TimedOut extends Error {}

/** What the app is told when a call fails: a fixed sentence — never the route, a ferret id or the client's own text. */
const failureSentence = (error: unknown, fallback: string): string =>
  error instanceof TimedOut ? 'The call took too long.' : fallback;

export function createMcpAppBridge(deps: McpAppBridgeDeps): McpAppBridge {
  const callTimeoutMs = deps.timers?.callTimeoutMs ?? MCP_APP_LIMITS.callTimeoutMs;
  const teardownMs = deps.timers?.teardownMs ?? MCP_APP_LIMITS.teardownMs;

  let post: ((message: unknown) => void) | null = null;
  let closed = false;
  let initializeAnswered = false;
  let ready = false;
  let drafts = 0;
  /** Sheets open now. While one is, the app cannot move the layout under it (`size-changed` waits). */
  let sheetsOpen = 0;
  let heldHeight: number | null = null;

  let input: Readonly<Record<string, unknown>> | null = null;
  let inputSent = false;
  let partial: Readonly<Record<string, unknown>> | null = null;
  let result: { readonly text: string; readonly isError: boolean } | null = null;
  let resultSent = false;

  let teardownPromise: Promise<void> | null = null;
  let teardownWaiter: { readonly id: string; readonly done: () => void } | null = null;

  /** Serialises everything that asks the person something. */
  let asking: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
    const next = asking.then(task, task);
    asking = next.catch(() => undefined);
    return next;
  };

  const send = (message: unknown): void => {
    if (closed || post === null) return;
    try {
      post(message);
    } catch {
      // A port that closed under us: the frame is gone and the watchdog or the parent says so.
    }
  };
  const reply = (id: Id, result_: unknown): void => send({ id, jsonrpc: '2.0', result: result_ });
  const fail = (id: Id, code: number, message: string): void => send({ error: { code, message }, id, jsonrpc: '2.0' });
  const notify = (method: string, params: unknown): void => send({ jsonrpc: '2.0', method, params });

  const flush = (): void => {
    if (!ready) return;
    if (!inputSent) {
      if (input !== null) {
        inputSent = true;
        partial = null;
        notify('ui/notifications/tool-input', { arguments: input });
      } else if (partial !== null) {
        notify('ui/notifications/tool-input-partial', { arguments: partial });
        partial = null;
      }
    }
    // The result waits for the final input: "tool-input at most once, before tool-result".
    if (inputSent && result !== null && !resultSent) {
      resultSent = true;
      notify('ui/notifications/tool-result', {
        content: [{ text: result.text, type: 'text' }],
        ...(result.isError ? { isError: true } : {}),
      });
    }
  };

  /** Runs a sheet and tracks that it is open; a height the app asked for meanwhile is applied once none is. */
  const withSheet = async <T>(task: () => Promise<T>): Promise<T> => {
    sheetsOpen += 1;
    try {
      return await task();
    } finally {
      sheetsOpen -= 1;
      if (sheetsOpen === 0 && heldHeight !== null && !closed) {
        const height = heldHeight;
        heldHeight = null;
        deps.resize(height);
      }
    }
  };

  const withTimeout = async <T>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new TimedOut()), callTimeoutMs);
    });
    try {
      return await Promise.race([work, limit]);
    } finally {
      clearTimeout(timer);
    }
  };

  const bounded = (value: unknown): { readonly ok: true } | { readonly ok: false } => {
    const size = jsonBytes(value);
    return size !== null && size <= MCP_APP_LIMITS.resultBytes ? { ok: true } : { ok: false };
  };

  /** The key a grant is stored under, or `null` when this call has no run or no server identity to scope it to. */
  const grantScope = (): McpAppGrantScope | null => {
    const runId = deps.runId?.();
    const serverDigest = deps.app.serverDigest;
    if (runId === undefined || runId === '' || serverDigest === undefined || serverDigest === '') return null;
    return { ferretId: deps.ferretId, runId, serverDigest };
  };

  const handleToolCall = async (id: Id, params: unknown): Promise<void> => {
    const parsed = ToolCallParams.safeParse(params);
    if (!parsed.success) return fail(id, RPC.invalidParams, 'tools/call needs a tool name and an object of arguments.');
    const args = parsed.data.arguments ?? {};
    const size = jsonBytes(args);
    if (size === null || size > MCP_APP_LIMITS.argumentsBytes)
      return fail(id, RPC.invalidParams, 'The arguments are too large to show or to send.');
    // A cut-off argument is one the person did not agree to: past the readable cap the call is denied unseen.
    if (argumentsForReview(args).bytes > MCP_APP_LIMITS.argumentsReviewBytes)
      return fail(id, RPC.denied, 'The arguments are too large to review, so the call was denied.');
    const request: McpAppToolRequest = { arguments: args, server: deps.app.server, tool: parsed.data.name };

    const decision = await inTurn(async (): Promise<McpAppConsent> => {
      if (closed) return 'deny';
      const scope = grantScope();
      if (scope !== null && deps.grants.has(scope, request.tool)) return 'tool';
      const answer = await withSheet(() => deps.askConsent(request, { canRemember: scope !== null }));
      // Stored under the scope the sheet was OPENED for, and only while the ferret still runs: a grant made after the
      // stop would never be cleared, because the stop has already come and gone.
      if (answer === 'tool' && scope !== null && !closed && (deps.ferretActive?.() ?? true))
        deps.grants.allow(scope, request.tool);
      return answer === 'tool' && scope === null ? 'once' : answer;
    });
    if (decision === 'deny' || closed) return fail(id, RPC.denied, 'The person did not allow this call.');

    try {
      const outcome = await withTimeout(
        deps.call({ method: 'tools/call', params: { arguments: args, name: parsed.data.name } }),
      );
      if (!bounded(outcome).ok) return fail(id, RPC.internal, 'The tool result is too large.');
      reply(id, outcome);
    } catch (error) {
      fail(id, RPC.internal, failureSentence(error, 'The call failed.'));
    }
  };

  const handleResourceRead = async (id: Id, params: unknown): Promise<void> => {
    const parsed = ResourceReadParams.safeParse(params);
    if (!parsed.success || !parsed.data.uri.startsWith('ui://'))
      return fail(id, RPC.invalidParams, 'Only ui:// resources of this app’s own server can be read.');
    try {
      const outcome = await withTimeout(deps.call({ method: 'resources/read', params: { uri: parsed.data.uri } }));
      if (!bounded(outcome).ok) return fail(id, RPC.internal, 'The resource is too large.');
      reply(id, outcome);
    } catch (error) {
      fail(id, RPC.internal, failureSentence(error, 'The read failed.'));
    }
  };

  const handleMessage = (id: Id, params: unknown): void => {
    const parsed = MessageParams.safeParse(params);
    if (!parsed.success) {
      fail(id, RPC.invalidParams, 'ui/message takes one user text message.');
      return;
    }
    if (drafts >= MCP_APP_LIMITS.draftsPerApp) {
      fail(id, RPC.denied, 'This app has written enough drafts.');
      return;
    }
    const text = messageText(parsed.data.content);
    if (text === null) {
      fail(id, RPC.invalidParams, 'The message is too long for a draft.');
      return;
    }
    drafts += 1;
    deps.draft({ from: deps.appName, text });
    reply(id, {});
  };

  const handleOpenLink = async (id: Id, params: unknown): Promise<void> => {
    const parsed = OpenLinkParams.safeParse(params);
    if (!parsed.success) return fail(id, RPC.invalidParams, 'ui/open-link takes one url.');
    const admitted = admitLink(parsed.data.url);
    if (!admitted.ok) return fail(id, RPC.invalidParams, admitted.reason);
    const yes = await inTurn(() =>
      closed ? Promise.resolve(false) : withSheet(() => deps.confirmLink(admitted.url.href)),
    );
    if (!yes || closed) return fail(id, RPC.denied, 'Link opening denied by user');
    deps.openLink(admitted.url.href);
    reply(id, {});
  };

  const handleInitialize = (id: Id, params: unknown): void => {
    if (!InitializeParams.safeParse(params).success) {
      fail(id, RPC.invalidParams, 'ui/initialize is malformed.');
      return;
    }
    if (initializeAnswered) {
      fail(id, RPC.invalidRequest, 'Already initialised.');
      return;
    }
    initializeAnswered = true;
    const context = deps.context();
    reply(id, {
      hostCapabilities: { openLinks: {}, serverResources: {}, serverTools: {} },
      hostContext: {
        availableDisplayModes: ['inline'],
        containerDimensions: {
          maxHeight: MCP_APP_LIMITS.maxHeightPx,
          ...(context.width > 0 ? { width: Math.round(context.width) } : {}),
        },
        displayMode: 'inline',
        locale: context.locale,
        platform: 'web',
        theme: context.theme,
      },
      hostInfo: { name: 'ferretry', version: '1' },
      protocolVersion: MCP_APP_PROTOCOL_VERSION,
    });
  };

  const receive = async (raw: unknown): Promise<void> => {
    if (closed) return;
    const rpc = parseMcpAppRpc(raw);
    // Once the app has been told to tear down, the only thing still heard is its answer.
    if (teardownPromise !== null && rpc?.type !== 'response') return;
    if (rpc === null) {
      // A malformed request with an id we can read still deserves its refusal; anything else is ignored.
      const id = (raw as { id?: unknown } | null)?.id;
      if (typeof id === 'string' || typeof id === 'number') fail(id, RPC.invalidRequest, 'Not a JSON-RPC 2.0 message.');
      return;
    }
    if (rpc.type === 'response') {
      if (teardownWaiter !== null && String(rpc.id) === teardownWaiter.id) teardownWaiter.done();
      return;
    }
    if (rpc.type === 'notification') {
      if (rpc.method === 'ui/notifications/initialized') {
        if (initializeAnswered && !ready) {
          ready = true;
          flush();
        }
        return;
      }
      if (rpc.method === 'ui/notifications/size-changed') {
        const size = SizeParams.safeParse(rpc.params);
        if (size.success && size.data.height !== undefined) {
          const height = clampHeight(size.data.height);
          // While a sheet is open the app cannot move the layout under it: the height waits for the answer.
          if (sheetsOpen > 0) heldHeight = height;
          else deps.resize(height);
        }
        return;
      }
      deps.onRefused?.(rpc.method);
      return;
    }
    const { id, method, params } = rpc;
    if (method === 'ping') return reply(id, {});
    if (method === 'ui/initialize') return handleInitialize(id, params);
    // Everything below needs the handshake the spec requires first.
    const known = ['tools/call', 'resources/read', 'ui/message', 'ui/open-link'];
    if (!known.includes(method)) {
      deps.onRefused?.(method);
      return fail(id, RPC.methodNotFound, 'Method not found.');
    }
    if (!ready) return fail(id, RPC.notInitialized, 'Send ui/notifications/initialized first.');
    switch (method) {
      case 'tools/call':
        return await handleToolCall(id, params);
      case 'resources/read':
        return await handleResourceRead(id, params);
      case 'ui/message':
        return handleMessage(id, params);
      default:
        return await handleOpenLink(id, params);
    }
  };

  return {
    attach(next) {
      post = next;
    },
    close() {
      closed = true;
      post = null;
      teardownWaiter?.done();
    },
    receive,
    reset() {
      closed = false;
      post = null;
      initializeAnswered = false;
      ready = false;
      drafts = 0;
      sheetsOpen = 0;
      heldHeight = null;
      inputSent = false;
      resultSent = false;
      teardownPromise = null;
      teardownWaiter = null;
    },
    get ready() {
      return ready;
    },
    setTheme(theme) {
      if (ready) notify('ui/notifications/host-context-changed', { theme });
    },
    setToolInput(next) {
      if (inputSent || input !== null) return;
      input = next;
      flush();
    },
    setToolInputPartial(next) {
      if (inputSent || input !== null) return;
      partial = next;
      flush();
    },
    setToolResult(text, isError) {
      if (result !== null) return;
      result = { isError, text };
      flush();
    },
    teardown(reason) {
      teardownPromise ??= (async () => {
        if (closed || post === null || !ready) return;
        const id = `teardown-${Math.random().toString(36).slice(2, 10)}`;
        const answered = new Promise<void>(resolve => {
          teardownWaiter = { done: resolve, id };
        });
        send({ id, jsonrpc: '2.0', method: 'ui/resource-teardown', params: { reason } });
        await Promise.race([answered, new Promise<void>(resolve => setTimeout(resolve, teardownMs))]);
      })();
      return teardownPromise;
    },
  };
}
