import { z } from 'zod';
import { MAX_APP_BYTES } from './ids.ts';
import type { ToolHost, ToolSpec } from './tools.ts';
import type { AppCallRequest, AppResult } from './apps.ts';

/**
 * An MCP App a tool result named: the `ui://` resource the agent fetched and stored by its hash. Never the HTML itself (the daemon
 * serves that on request, hash-checked). The ACP runner's contract holds the same shape for its `app` record (a plugin contract may
 * not import another's); a unit test pins the two schemas to the same answers.
 */
export const AppRefSchema = z.strictObject({
  server: z.string().min(1).max(200),
  tool: z.string().min(1).max(200),
  resourceUri: z.string().min(1).max(2000).startsWith('ui://'),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  /** A digest of the MCP server's config (never its secrets): a grant cannot outlive a server whose name was re-pointed. Absent until the agent fills it. */
  serverDigest: z.string().min(8).max(128).optional(),
  bytes: z.number().int().min(0).max(MAX_APP_BYTES),
  csp: z
    .strictObject({
      connectDomains: z.array(z.string().min(1).max(300)).max(64).optional(),
      resourceDomains: z.array(z.string().min(1).max(300)).max(64).optional(),
    })
    .optional(),
  prefersBorder: z.boolean().optional(),
});
export type AppRef = z.infer<typeof AppRefSchema>;

const NameValue = z.strictObject({ name: z.string().min(1).max(500), value: z.string().max(100_000) });

/** One MCP server as ACP's `session/new` and `session/resume` spell it (the runner's `WireMcpServer`): env and headers are `{name, value}` lists. */
export const AcpMcpServerSpecSchema = z.union([
  z.strictObject({
    name: z.string().min(1).max(200),
    command: z.string().min(1),
    args: z.array(z.string()),
    env: z.array(NameValue),
  }),
  z.strictObject({
    type: z.enum(['http', 'sse']),
    name: z.string().min(1).max(200),
    url: z.string().min(1),
    headers: z.array(NameValue),
  }),
]);
export type AcpMcpServerSpec = z.infer<typeof AcpMcpServerSpecSchema>;

/** One tool of one MCP server, as the model and the apps host see it. */
export interface McpToolInfo {
  readonly server: string;
  readonly tool: string;
  /** What the model calls it: `<server>__<tool>`. Absent from the model's list when its visibility lacks `model`. */
  readonly exposedAs: string;
  readonly spec: ToolSpec;
  /** `_meta.ui.visibility`: who may call it. Default `['model', 'app']`. */
  readonly visibility: readonly ('model' | 'app')[];
  /** `_meta.ui.resourceUri` when the tool declares an app. */
  readonly resourceUri?: string;
}

export interface McpContext {
  /** `FY_AGENT_HOME`: apps are stored content-addressed under `apps/` here. */
  readonly home: string;
  readonly signal: AbortSignal;
  /** Records a short note in the session's journal (a server that failed to connect); never a secret. */
  readonly note: (text: string) => void;
  /** Masks a text the way the kernel's redaction does before it leaves the process (the same text the chat shows). */
  readonly mask: (text: string) => string;
  /** The agent's own name and version, sent in the MCP `initialize`. */
  readonly client: { readonly name: string; readonly version: string };
}

export interface McpHost {
  /** The servers that connected, and why any other did not (a sentence each, no credential). */
  readonly servers: readonly { readonly name: string; readonly connected: boolean; readonly problem?: string }[];
  /** Tools for the model: the connected servers' tools whose visibility includes `model`. */
  readonly tools: ToolHost;
  /** Every tool, any visibility. */
  list(): readonly McpToolInfo[];
  /**
   * An app's request, by the hash of the app it came from: the server is the one that app's `AppRef` names (never the caller's),
   * a `tools/call` needs the tool's visibility to include `app`, a `resources/read` must be a `ui://` resource of that server; 30 s, 10 MB.
   * The answer is MASKED.
   */
  callFromApp(input: {
    readonly sha256: string;
    /** The server the app record names (the daemon sends it): it must equal the server that served the app, else the call is refused. */
    readonly server?: string;
    readonly request: AppCallRequest;
    readonly signal: AbortSignal;
  }): Promise<{ readonly ok: true; readonly result: AppResult } | { readonly ok: false; readonly message: string }>;
  close(): Promise<void>;
}
