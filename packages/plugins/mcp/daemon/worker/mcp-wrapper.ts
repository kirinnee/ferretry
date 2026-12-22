/**
 * THE MCP WRAPPER PROCESS (docs/mcp-oauth.md › One wrapper per server): one signed-in remote MCP server, one process.
 * The daemon starts it as `fyd --plugin-child mcp-wrapper` and speaks to it in lines on stdin (`McpWrapperCommand`); it
 * answers in lines on stdout (`McpWrapperEvent`). The first command says which server to stand in for and where to
 * listen; the rest are credentials to accept and the server's token. NOTHING here is read from the argument list or the
 * environment, and nothing is written to a file or a log: the token exists in this process's memory and in the request
 * it sends to the server. All behaviour is `WrapperProxy`; this file only wires it to the process.
 *
 * It lives outside the daemon's loop on purpose: a slow or hanging server stalls this process's calls and nothing in the
 * daemon. When stdin closes (the daemon ended, however it ended) the wrapper leaves, so it cannot outlive the daemon.
 *
 * The same file is a declared worker program of the MCP plugin (so a compiled `fyd` embeds it, and `fyd --check` proves
 * it is there): started as a worker thread it answers the check's probe and does nothing else.
 */
import { isMainThread } from 'node:worker_threads';
import { McpWrapperCommandSchema, type McpWrapperEvent } from '../../contract/wrapper.ts';
import { WRAPPER_MAX_BODY_BYTES, WrapperProxy } from '../lib/wrapper/proxy.ts';

declare const self: {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  postMessage(message: unknown): void;
};

/** Bun closes an idle connection after this many seconds unless told otherwise; an MCP stream can be quiet for longer (its maximum). */
const IDLE_SECONDS = 255;
/** Listening without a completed replay is a failed start, retried through the lane's normal crash budget. */
const REPLAY_TIMEOUT_MS = 10_000;

if (!isMainThread) {
  self.onmessage = () => self.postMessage({ probe: true, ok: true });
} else {
  void run();
}

function emit(event: McpWrapperEvent): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

async function run(): Promise<void> {
  let proxy: WrapperProxy | undefined;
  let granted = false;
  let replayDeadline: ReturnType<typeof setTimeout> | undefined;
  const handle = async (line: string): Promise<void> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const command = McpWrapperCommandSchema.safeParse(parsed);
    if (!command.success) return;
    const message = command.data;
    if (message.type === 'configure') {
      if (proxy !== undefined) return;
      const own = new WrapperProxy({
        upstream: message.upstream,
        send: request => fetch(request),
        clock: {
          nowMs: () => Date.now(),
          after: (delayMs, fn) => {
            const timer = setTimeout(fn, delayMs);
            return () => clearTimeout(timer);
          },
        },
        ask: reason => emit({ type: 'renew', reason }),
      });
      proxy = own;
      let server: ReturnType<typeof Bun.serve>;
      try {
        server = Bun.serve({
          hostname: message.host,
          port: message.port,
          idleTimeout: IDLE_SECONDS,
          // A chunked body is read whole before any size check of ours: the server refuses it past the limit as it arrives.
          maxRequestBodySize: WRAPPER_MAX_BODY_BYTES,
          // Listening precedes replay: a still-valid credential must not provoke the harness's own OAuth with a 401.
          fetch: request =>
            granted
              ? own.handle(request)
              : new Response(
                  JSON.stringify({
                    jsonrpc: '2.0',
                    id: null,
                    error: { code: -32_000, message: 'Ferretry is restoring this server. Reconnect shortly.' },
                  }),
                  { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '1' } },
                ),
        });
      } catch (error) {
        // The port is held by another process: say so (the daemon starts on another port) and leave. Nothing was handed over yet.
        const taken = (error as { code?: string }).code === 'EADDRINUSE';
        const event: McpWrapperEvent = { type: 'port-taken' };
        // Leave only once the line is written, so the daemon reads why.
        process.stdout.write(taken ? `${JSON.stringify(event)}\n` : '', () => process.exit(1));
        return;
      }
      replayDeadline = setTimeout(() => process.exit(1), REPLAY_TIMEOUT_MS);
      emit({ type: 'ready', port: server.port as number });
      return;
    }
    if (proxy === undefined) return;
    if (message.type === 'grant') proxy.grant(message.digest);
    else if (message.type === 'revoke') proxy.revoke(message.digest);
    else if (message.type === 'granted') {
      granted = true;
      clearTimeout(replayDeadline);
    } else if (message.type === 'token') proxy.setToken(message.token, message.expiresAt);
    else proxy.unavailable(message.reason);
  };

  const decoder = new TextDecoder();
  let pending = '';
  try {
    for await (const chunk of Bun.stdin.stream()) {
      pending += decoder.decode(chunk, { stream: true });
      let end = pending.indexOf('\n');
      while (end >= 0) {
        await handle(pending.slice(0, end));
        pending = pending.slice(end + 1);
        end = pending.indexOf('\n');
      }
    }
  } catch {
    process.stderr.write('mcp-wrapper: the control channel failed\n');
    process.exit(1);
  }
  // The daemon closed its end: leave, taking the listener with us.
  process.exit(0);
}
