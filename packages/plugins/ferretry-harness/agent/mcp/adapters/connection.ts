import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type { AcpMcpServerSpec } from '../../../contract/index.ts';
import { APP_MIME, UI_EXTENSION } from '../lib/ui-meta.ts';

/** One tool as a server lists it. `_meta` is third-party data, parsed by `lib/ui-meta.ts` before anything trusts it. */
export interface RawTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** What the server says of the tool (`readOnlyHint`). */
  readonly annotations?: unknown;
  readonly _meta?: unknown;
}

export interface CallOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

/** The port the host talks through, so it is testable without a process or a socket. */
export interface ServerConnection {
  listTools(options: CallOptions): Promise<readonly RawTool[]>;
  callTool(tool: string, args: Readonly<Record<string, unknown>>, options: CallOptions): Promise<unknown>;
  readResource(uri: string, options: CallOptions): Promise<unknown>;
  onToolsChanged(listener: () => void): void;
  onClose(listener: () => void): void;
  close(): Promise<void>;
}

export interface ConnectEnvironment {
  readonly client: { readonly name: string; readonly version: string };
  readonly mask: (text: string) => string;
  readonly signal: AbortSignal;
}

/** Declares the MCP Apps UI extension (spec 2026-01-26 §Client capabilities): this client renders `text/html;profile=mcp-app`. */
const CAPABILITIES = { extensions: { [UI_EXTENSION]: { mimeTypes: [APP_MIME] } } } as const;

/** The last bytes a server wrote to stderr, kept only to explain a failed start. Never forwarded as it arrives. */
const STDERR_KEPT = 1_024;

/** ACP spells env and headers as `{name, value}` lists. */
const named = (pairs: readonly { readonly name: string; readonly value: string }[]): Record<string, string> =>
  Object.fromEntries(pairs.map(pair => [pair.name, pair.value]));

function transportFor(spec: AcpMcpServerSpec): { transport: Transport; stderrTail: () => string } {
  if ('command' in spec) {
    const transport = new StdioClientTransport({
      command: spec.command,
      args: [...spec.args],
      env: named(spec.env),
      stderr: 'pipe',
    });
    let tail = '';
    transport.stderr?.on('data', (chunk: Buffer) => {
      tail = `${tail}${chunk.toString('utf8')}`.slice(-STDERR_KEPT);
    });
    return { transport, stderrTail: () => tail };
  }
  if (spec.type === 'sse') throw new Error('SSE servers are not supported; the server must offer streamable HTTP');
  const url = new URL(spec.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('an MCP server address must be http or https');
  return {
    transport: new StreamableHTTPClientTransport(url, { requestInit: { headers: named(spec.headers) } }),
    stderrTail: () => '',
  };
}

/** Connects one server (stdio or streamable HTTP) with the MCP Apps capability declared. Throws a masked one-sentence Error. */
export async function connectServer(spec: AcpMcpServerSpec, env: ConnectEnvironment): Promise<ServerConnection> {
  const client = new Client(env.client, { capabilities: CAPABILITIES });
  let stderrTail = (): string => '';
  try {
    const built = transportFor(spec);
    stderrTail = built.stderrTail;
    await client.connect(built.transport, { signal: env.signal });
  } catch (failure) {
    await client.close().catch(() => undefined);
    const detail = failure instanceof Error ? failure.message : String(failure);
    const tail = stderrTail().trim();
    throw new Error(
      env.mask(tail === '' ? detail : `${detail} (${tail.split('\n').slice(-2).join(' ')})`).slice(0, 500),
    );
  }

  const closeListeners: (() => void)[] = [];
  client.onclose = () => {
    for (const listener of closeListeners) listener();
  };
  return {
    async listTools(options) {
      const tools: RawTool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor === undefined ? {} : { cursor }, {
          signal: options.signal,
          timeout: options.timeoutMs,
        });
        tools.push(...(page.tools as RawTool[]));
        cursor = page.nextCursor;
      } while (cursor !== undefined && tools.length < 10_000);
      return tools;
    },
    callTool: (tool, args, options) =>
      client.callTool({ name: tool, arguments: { ...args } }, undefined, {
        signal: options.signal,
        timeout: options.timeoutMs,
      }),
    readResource: (uri, options) =>
      client.readResource({ uri }, { signal: options.signal, timeout: options.timeoutMs }),
    onToolsChanged(listener) {
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        listener();
      });
    },
    onClose(listener) {
      closeListeners.push(listener);
    },
    close: () => client.close(),
  };
}
