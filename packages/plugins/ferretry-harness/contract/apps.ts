import { z } from 'zod';
import { MAX_APP_BYTES } from './ids.ts';

/**
 * The two daemon routes that serve an MCP App (PLAN §1.7). Both are `fleet.use` and, from a governed device, need the passkey
 * unlock. The page that draws the frame fetches the HTML here (the frame holds no credential) and relays every app-initiated
 * request here after the person's consent sheet; the daemon routes it runner → agent `_ferretry/app_call` → MCP server.
 */
export const APP_GET_ROUTE = 'GET /v1/ferrets/:ferretId/apps/:sha256';
export const APP_CALL_ROUTE = 'POST /v1/ferrets/:ferretId/apps/:sha256/call';

export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);

/** `GET …/apps/:sha256` → the stored HTML, its hash re-checked on read. */
export const AppResourceSchema = z.strictObject({ html: z.string().max(MAX_APP_BYTES) });
export type AppResource = z.infer<typeof AppResourceSchema>;

// ─── what an app may ask of its own MCP server (the only two methods the host relays) ────────────────────────────────

/** An app's `tools/call`: the tool must be the app's own server's and its visibility must include `app` (checked by the agent AND the daemon). */
export const ToolsCallRequestSchema = z.strictObject({
  method: z.literal('tools/call'),
  params: z.strictObject({
    name: z.string().min(1).max(200),
    arguments: z.record(z.string(), z.unknown()).optional(),
  }),
});
/** An app's `resources/read`: a `ui://` resource of its own server only. */
export const ResourcesReadRequestSchema = z.strictObject({
  method: z.literal('resources/read'),
  params: z.strictObject({ uri: z.string().min(1).max(2000).startsWith('ui://') }),
});

/** `POST …/apps/:sha256/call` body. The server is never named by the caller: it is the one the app's recorded `AppRef` names. */
export const AppCallRequestSchema = z.discriminatedUnion('method', [
  ToolsCallRequestSchema,
  ResourcesReadRequestSchema,
]);
export type AppCallRequest = z.infer<typeof AppCallRequestSchema>;

/** MCP's `CallToolResult`, MASKED by the kernel's redaction before it leaves the agent. Loose: a server may add fields. */
export const CallToolResultSchema = z.looseObject({
  content: z.array(z.looseObject({ type: z.string() })),
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
});
/** MCP's `ReadResourceResult`, masked. */
export const ReadResourceResultSchema = z.looseObject({
  contents: z.array(
    z.looseObject({
      uri: z.string(),
      mimeType: z.string().optional(),
      text: z.string().optional(),
      blob: z.string().optional(),
    }),
  ),
});
export const AppResultSchema = z.union([CallToolResultSchema, ReadResourceResultSchema]);
export type AppResult = z.infer<typeof AppResultSchema>;

/** The MCP server an app's record names; the daemon sends it in `_ferretry/app_call` and the agent checks it (optional on the wire: an older sender omits it and the agent refuses). */
export const AppServerSchema = z.string().min(1).max(200).optional();

/**
 * `POST …/apps/:sha256/call` answer. `tool` is the NAME of the tool a `tools/call` ran (a name the MCP server accepted), echoed so
 * the audit row can name it without ever reading the request body; never the arguments, and absent for a `resources/read`.
 */
export const AppCallResponseSchema = z.strictObject({
  result: AppResultSchema,
  tool: z.string().min(1).max(200).optional(),
});
export type AppCallResponse = z.infer<typeof AppCallResponseSchema>;
