import type { HarnessKey, LaunchPart } from '@ferretry/core-ferrets/contract';
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import type { JsonValue } from '@ferretry/std';
import { createHash } from 'node:crypto';
import { type McpItem, mcpTokenCommand } from '../../contract/index.ts';
import { isSseAddress } from './inventory/declarations.ts';

type McpDocumentFormat = 'json' | 'toml';
type McpLaunchPart = Extract<LaunchPart, { readonly kind: 'mcp' }>;

/**
 * One item as the harness reads it. A server reached at a `url` is written as the document's own entry: Claude's
 * `{ type, url }` (an entry with no `type` is read as a command to start, and `auth` / `oauth` are keys it does not
 * read), Codex's `{ url }`. A harness with no MCP format on record keeps the item as configured, and a server Ferretry
 * starts is never rewritten.
 */
export function plainConfig(item: McpItem, format: McpDocumentFormat | undefined): JsonValue {
  const { harness: _harness, pinned: _pinned, ...config } = item;
  if (item.url === undefined || format === undefined) return config as JsonValue;
  return addressEntry(item.url, format);
}

/** The harness whose own tool search a server's `alwaysLoad` key bypasses; no other harness reads it. */
const PIN_HARNESS: HarnessKey = 'claude-code';

/**
 * A pinned server as the harness reads it: Claude's `alwaysLoad: true`, whatever shape the entry took (plain, signed in or
 * wrapped). Every other harness is handed the entry unchanged, for none of them has a tool search the key would bypass.
 */
export function pinnedPart(part: McpLaunchPart, harness: HarnessKey): McpLaunchPart {
  const config = part.config;
  if (harness !== PIN_HARNESS || typeof config !== 'object' || config === null || Array.isArray(config)) return part;
  return { ...part, config: { ...config, alwaysLoad: true } };
}

/** A server at an address as the harness's document writes it, with no header, variable or sign-in of any kind. */
export function addressEntry(url: string, format: McpDocumentFormat | undefined): JsonValue {
  return format === 'toml' ? { url } : { type: isSseAddress(url) ? 'sse' : 'http', url };
}

/**
 * A signed-in server as the harness reads it (both harnesses write `part.config` verbatim, so it is made harness-ready
 * here). The token's VARIABLE is named, never its value (the Vault binds it into the child): Claude expands `${VAR}` in
 * a header (the shape `project-sign-in.ts` writes and the inventory recognises, a JSON document), Codex reads
 * `bearer_token_env_var` (a TOML table). The harness says which it takes (`HarnessFacts.mcp.format`). None of `auth`, `oauth` or `bearer` is a key either harness reads.
 */
export function signedInConfig(url: string, variable: string, format: McpDocumentFormat, client: string): JsonValue {
  if (format === 'toml') return { url, bearer_token_env_var: variable };
  return {
    type: isSseAddress(url) ? 'sse' : 'http',
    url,
    headers: { Authorization: `Bearer \${${variable}}` },
    // Claude runs this at connect time and again after a 401, so a ferret that outlives its token sends the renewed one.
    headersHelper: mcpTokenCommand(client, variable),
  };
}

/**
 * A wrapped server as the harness reads it: the entry a plain server gets (so every harness writer reads it as it reads any
 * address), at the wrapper's address, and with no sign-in of any kind.
 */
export function wrappedConfig(config: JsonValue, address: string): JsonValue {
  return typeof config === 'object' && config !== null && !Array.isArray(config) ? { ...config, url: address } : config;
}

/**
 * A server whose `env` names a `${secret:NAME}`, for a harness that reads `${VARIABLE}` there: the file keeps only the
 * variable, and `env` (the launch's `env` part) binds that variable to the original value, which the Vault opens for the
 * child. The variable is named by a hash of the server and the key, so two servers can never share one.
 */
export function withEnvVariables(part: McpLaunchPart, bound: Record<string, string>): McpLaunchPart {
  const config = part.config;
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return part;
  const env = config.env;
  if (typeof env !== 'object' || env === null || Array.isArray(env)) return part;
  const prefix = `FY_MCPENV_${createHash('sha256').update(part.name).digest('hex').slice(0, 8).toUpperCase()}_`;
  const rewritten: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && secretReferencesIn(value).length > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) {
      bound[`${prefix}${key}`] = value;
      rewritten[key] = `\${${prefix}${key}}`;
    } else rewritten[key] = value;
  }
  return { ...part, config: { ...config, env: rewritten } };
}
