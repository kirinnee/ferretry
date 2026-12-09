/**
 * The wire of an MCP App in the chat: what may cross between the shell frame, the parent and the daemon, and every
 * bound on it. Pure — no DOM, no daemon — so the bridge and the frame share one reading of each message.
 *
 * TWO CHANNELS, ONE RULE EACH.
 *  - Frame → parent travels a `MessagePort` the parent opened after proving the frame by `event.source`. The shell
 *    is a dumb relay (`packages/app/scripts/mcp-app-shell/bootstrap.ts`), and the APP shares its realm, so every
 *    word of it is believed only as far as this file parses it.
 *  - The JSON-RPC inside `rpc` is the app's own speech to its "host". The parent answers a short, closed list of
 *    methods (`mcp-app-bridge.ts`); everything else is `-32601`.
 *
 * `AppRef` is the shared reference an agent's tool result carries (`@ferretry/plugin-acp/contract`), never a local copy.
 */
import { type AppRef, AppRefSchema } from '@ferretry/plugin-acp/contract';
import { z } from 'zod';
import { isMarkerCallId } from '../../contract/wire-app-marker.ts';

export type { AppRef };

/** The shared `AppRef` an agent recorded, or nothing: the one parser every reader of a marker hands in. */
const parseAppRef = (value: unknown): AppRef | undefined => {
  const parsed = AppRefSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** What an app marker names: the ACP call the app belongs to, and the app. */
export interface AppMarker {
  readonly call: string;
  readonly app: AppRef;
}

/** The `{call, app}` an app marker holds, or nothing: the one parser the browser hands `splitAppMarker`. */
export const parseAppMarker = (value: unknown): AppMarker | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { call, app, ...rest } = value as Record<string, unknown>;
  const ref = parseAppRef(app);
  return Object.keys(rest).length === 0 && isMarkerCallId(call) && ref !== undefined ? { app: ref, call } : undefined;
};

/** Static shell, served by the app's own origin. Not exported from the package: only this half mounts it. */
export const MCP_APP_SHELL_URL = '/mcp-app.html';

/** MCP Apps stable spec the host speaks (`modelcontextprotocol/ext-apps` `specification/2026-01-26`). */
export const MCP_APP_PROTOCOL_VERSION = '2026-01-26';

export const MCP_APP_LIMITS = {
  /** The most a daemon may hand the parent as an app's HTML (PLAN §1.7: ≤ 2 MiB). */
  htmlBytes: 2 * 1024 * 1024,
  /** Inline height bounds; the app asks, the parent clamps. */
  minHeightPx: 40,
  maxHeightPx: 1_200,
  defaultHeightPx: 320,
  /** The spec's per-call cap and timeout (PLAN §1.7 5b). */
  callTimeoutMs: 30_000,
  resultBytes: 10 * 1024 * 1024,
  /** What an app may put in a request the person is asked to approve or that lands in a draft. */
  argumentsBytes: 256 * 1024,
  /** The most argument text a sheet shows; a larger call is denied unseen, never asked (a cut-off argument is unconsented). */
  argumentsReviewBytes: 32 * 1024,
  messageCharacters: 8_000,
  urlCharacters: 2_048,
  uriCharacters: 2_048,
  toolNameCharacters: 200,
  draftsPerApp: 10,
  /** `ui/resource-teardown` waits this long for the app's answer before the frame goes anyway. */
  teardownMs: 500,
  /** After `rendered`, the app must have sent `ui/notifications/initialized` by then. */
  initializeMs: 10_000,
} as const;

/** The JSON-RPC error codes the bridge uses. */
export const RPC = {
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  /** MCP Apps: "Link opening denied by user", and the same for a refused call. */
  denied: -32000,
  notInitialized: -32002,
} as const;

export const clampHeight = (value: number): number =>
  Math.min(MCP_APP_LIMITS.maxHeightPx, Math.max(MCP_APP_LIMITS.minHeightPx, Math.round(value)));

const byteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

/** JSON length of a value in bytes, or `null` when it cannot be serialised (a cycle, a BigInt). */
export const jsonBytes = (value: unknown): number | null => {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? 0 : byteLength(text);
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Shell → parent, over the capability port
// ---------------------------------------------------------------------------------------------------------------

export type McpAppShellMessage =
  | { readonly kind: 'shell-ready' }
  | { readonly kind: 'rendered' }
  | { readonly kind: 'beat' }
  | { readonly kind: 'rpc'; readonly message: unknown }
  | { readonly kind: 'error'; readonly message: string };

const keys = (value: Record<string, unknown>, allowed: readonly string[]): boolean => {
  const present = Object.keys(value);
  return present.length === allowed.length && allowed.every(key => present.includes(key));
};

/** Exact keys, exact kinds, a bounded error sentence — or `null`, which the parent ignores. */
export function parseMcpAppShellMessage(value: unknown): McpAppShellMessage | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const message = value as Record<string, unknown>;
  switch (message.kind) {
    case 'shell-ready':
    case 'rendered':
    case 'beat':
      return keys(message, ['kind']) ? ({ kind: message.kind } as McpAppShellMessage) : null;
    case 'rpc':
      return keys(message, ['kind', 'message']) ? { kind: 'rpc', message: message.message } : null;
    case 'error':
      if (!keys(message, ['kind', 'message']) || typeof message.message !== 'string') return null;
      return { kind: 'error', message: [...message.message].slice(0, 240).join('') };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// App → host JSON-RPC
// ---------------------------------------------------------------------------------------------------------------

const RpcId = z.union([z.string().max(128), z.number().finite()]);

/** A request (`id` and `method`), a notification (`method`), or a response (`id` and `result` / `error`). */
export type McpAppRpc =
  | { readonly type: 'request'; readonly id: string | number; readonly method: string; readonly params: unknown }
  | { readonly type: 'notification'; readonly method: string; readonly params: unknown }
  | { readonly type: 'response'; readonly id: string | number };

export function parseMcpAppRpc(value: unknown): McpAppRpc | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const message = value as Record<string, unknown>;
  if (message.jsonrpc !== '2.0') return null;
  const id = RpcId.safeParse(message.id);
  if (typeof message.method === 'string' && message.method.length <= 128) {
    if (message.id === undefined) return { method: message.method, params: message.params, type: 'notification' };
    return id.success ? { id: id.data, method: message.method, params: message.params, type: 'request' } : null;
  }
  if (id.success && ('result' in message || 'error' in message)) return { id: id.data, type: 'response' };
  return null;
}

const Role = z.literal('user');

export const InitializeParams = z.object({ protocolVersion: z.string().max(64).optional() }).passthrough();

export const ToolCallParams = z.object({
  arguments: z.record(z.string(), z.unknown()).optional(),
  name: z.string().min(1).max(MCP_APP_LIMITS.toolNameCharacters),
});

export const ResourceReadParams = z.object({ uri: z.string().min(1).max(MCP_APP_LIMITS.uriCharacters) });

const TextBlock = z
  .object({ text: z.string().max(MCP_APP_LIMITS.messageCharacters), type: z.literal('text') })
  .passthrough();

/**
 * `ui/message`: one text block (the spec's text) or an array of them (what `@modelcontextprotocol/ext-apps` 2.0.4's
 * `sendMessage` sends — measured). Anything but text is refused; the blocks are joined into ONE draft.
 */
export const MessageParams = z.object({
  content: z.union([TextBlock, z.array(TextBlock).min(1).max(16)]),
  role: Role,
});

/** The text a `ui/message` carries, joined, or `null` when it is longer than a draft may be. */
export function messageText(content: z.infer<typeof MessageParams>['content']): string | null {
  const text = (Array.isArray(content) ? content : [content]).map(block => block.text).join('\n');
  return [...text].length <= MCP_APP_LIMITS.messageCharacters ? text : null;
}

export const OpenLinkParams = z.object({ url: z.string().min(1).max(MCP_APP_LIMITS.urlCharacters) });

export const SizeParams = z.object({
  height: z.number().finite().optional(),
  width: z.number().finite().optional(),
});

/**
 * A link the person may be asked to open: `https:` only, a real host, no embedded credentials, and nothing a
 * confirmation sheet could not show in full. Returns the parsed URL or a one-sentence reason.
 */
export function admitLink(
  raw: string,
): { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'The link is not a web address.' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'Only https links open from an app.' };
  if (url.username !== '' || url.password !== '')
    return { ok: false, reason: 'A link with a sign-in inside it is refused.' };
  if (url.hostname === '') return { ok: false, reason: 'The link has no host.' };
  return { ok: true, url };
}

// ---------------------------------------------------------------------------------------------------------------
// What the daemon returns (G's routes)
// ---------------------------------------------------------------------------------------------------------------

/** `GET /v1/ferrets/:ferretId/apps/:sha256`. */
export const AppHtmlResponse = z.object({ html: z.string() });

/** `POST /v1/ferrets/:ferretId/apps/:sha256/call` — the result is already masked by the daemon. */
export const AppCallResponse = z.object({ result: z.unknown() });

export type McpAppCallRequest =
  | {
      readonly method: 'tools/call';
      readonly params: { readonly name: string; readonly arguments?: Record<string, unknown> };
    }
  | { readonly method: 'resources/read'; readonly params: { readonly uri: string } };

// ---------------------------------------------------------------------------------------------------------------
// The network gate
// ---------------------------------------------------------------------------------------------------------------

/**
 * v1 honours only the default policy (`default-src 'none'`, `connect-src 'none'`): a static signed PWA cannot mint a
 * per-app shell policy. An app that DECLARES domains is therefore not run — running it would silently break it, and
 * letting it through would loosen a policy nobody can loosen. Returns the declared domains, or `[]` to render.
 */
export function networkDomainsWanted(app: AppRef): readonly string[] {
  const domains = [...(app.csp?.connectDomains ?? []), ...(app.csp?.resourceDomains ?? [])];
  return [...new Set(domains)];
}

// ---------------------------------------------------------------------------------------------------------------
// What a sheet shows
// ---------------------------------------------------------------------------------------------------------------

/**
 * Code points that can reorder or hide text on a sheet, by Unicode class instead of a hand list: the default-ignorable
 * code points (soft hyphen, combining grapheme joiner, Hangul fillers, Mongolian vowel separator, variation selectors,
 * the tag characters and the unassigned slots reserved among them), every control (C0, DEL, C1) and every format
 * character (zero-width and LRM/RLM marks, bidi embeddings, overrides and isolates, word joiner, the byte-order mark,
 * the interlinear annotation marks) — plus the line and paragraph separators, which are neither but break a line.
 */
const UNSAFE = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Writes those characters out as `\uXXXX` (`\u{XXXXX}` beyond the BMP), so the person sees that they are there. */
export const escapeUnsafe = (text: string): string => {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += UNSAFE.test(char)
      ? code > 0xffff
        ? `\\u{${code.toString(16)}}`
        : `\\u${code.toString(16).padStart(4, '0')}`
      : char;
  }
  return out;
};

/** The arguments exactly as a sheet shows them (the JSON that would be sent, unsafe characters escaped) and their size. */
export function argumentsForReview(args: Readonly<Record<string, unknown>>): {
  readonly text: string;
  readonly bytes: number;
} {
  // The pretty-printer's own line breaks stay; inside a string value JSON has already written them as \n.
  const text = (JSON.stringify(args, null, 2) ?? '{}').split('\n').map(escapeUnsafe).join('\n');
  return { bytes: byteLength(text), text };
}
