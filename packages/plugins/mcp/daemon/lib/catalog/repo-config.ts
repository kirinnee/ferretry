/**
 * A repository server in the harness's own format: a Claude `.mcp.json` entry reaches a Codex ferret as `[mcp_servers.*]`,
 * and a Codex `.codex/config.toml` entry reaches a Claude ferret as a `.mcp.json` one (docs/mcp-scopes.md › The merged
 * catalog). Pure: the declaration as its file read it, in; the entry the harness's document takes, out.
 *
 * What a format cannot carry is left off, and the approval preview (which shows the original) is where a person sees it:
 * Codex has no `headersHelper` and no hand-registered `oauth` client, Claude has no `bearer_token_env_var`.
 */
import type { JsonValue } from '@ferretry/std';
import { isSseAddress, type McpDeclaration } from '../inventory/declarations.ts';

/** The document a harness takes its MCP servers in (`HarnessFacts.mcp.format`). */
export type RepoDocumentFormat = 'json' | 'toml';

const BEARER = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/u;

const nonEmpty = (record: Readonly<Record<string, string>>): boolean => Object.keys(record).length > 0;

export function repoConfig(declaration: McpDeclaration, format: RepoDocumentFormat | undefined): JsonValue {
  if (declaration.transport === 'stdio')
    return {
      command: declaration.command,
      args: [...declaration.args],
      ...(nonEmpty(declaration.env) ? { env: { ...declaration.env } } : {}),
    };
  if (format === 'toml') {
    const { Authorization: authorization, ...others } = declaration.headers;
    const variable =
      declaration.bearerVariable ?? (authorization === undefined ? undefined : BEARER.exec(authorization)?.[1]);
    // An `Authorization` that is not a plain bearer variable stays a header.
    const headers =
      authorization !== undefined && BEARER.exec(authorization) === null
        ? { ...others, Authorization: authorization }
        : others;
    return {
      url: declaration.url,
      ...(nonEmpty(headers) ? { http_headers: headers } : {}),
      ...(variable === undefined ? {} : { bearer_token_env_var: variable }),
    };
  }
  const headers =
    declaration.bearerVariable === undefined
      ? declaration.headers
      : { ...declaration.headers, Authorization: `Bearer \${${declaration.bearerVariable}}` };
  return {
    type: declaration.transport === 'sse' || isSseAddress(declaration.url) ? 'sse' : 'http',
    url: declaration.url,
    ...(nonEmpty(headers) ? { headers: { ...headers } } : {}),
    ...(declaration.headersHelper === undefined ? {} : { headersHelper: declaration.headersHelper }),
  };
}

/** A signed-in entry (`signedInConfig`) keeps the headers the repository's own entry declared besides `Authorization`. */
export function withDeclaredHeaders(
  signed: JsonValue,
  declaration: McpDeclaration,
  format: RepoDocumentFormat,
): JsonValue {
  if (declaration.transport === 'stdio' || typeof signed !== 'object' || signed === null || Array.isArray(signed))
    return signed;
  const { Authorization: _dropped, ...others } = declaration.headers;
  if (!nonEmpty(others)) return signed;
  if (format === 'toml') return { ...signed, http_headers: others };
  const own = signed.headers;
  return {
    ...signed,
    headers: { ...others, ...(typeof own === 'object' && own !== null && !Array.isArray(own) ? own : {}) },
  };
}
