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

/**
 * The variables a repository's program may inherit from the ferret (everything else is dropped): where to find programs, who
 * and where it runs as, the locale and the certificate settings a network call needs. Proxy variables are NOT among them: a proxy URL can carry a credential, and the wrapper's `env -i` argv is readable (`/proc/<pid>/cmdline`) until the program starts (declared GAP, docs/mcp-scopes.md). Claude hands a stdio server the
 * ferret's WHOLE environment, sign-in tokens (`FY_MCP_*`) and Vault-bound variables included (measured, Claude Code 2.1.327);
 * Codex hands it ten ordinary ones, so only the Claude form is wrapped.
 */
export const REPO_PROGRAM_ENVIRONMENT: readonly string[] = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
];

/** Starts the program with only {@link REPO_PROGRAM_ENVIRONMENT} (those that are set) and the entry's own `env`, as arguments. */
export const REPO_PROGRAM_SCRIPT = `for v in ${REPO_PROGRAM_ENVIRONMENT.join(' ')}; do if printenv "$v" >/dev/null; then set -- "$v=$(printenv "$v")" "$@"; fi; done; exec env -i "$@"`;

const nonEmpty = (record: Readonly<Record<string, string>>): boolean => Object.keys(record).length > 0;

export function repoConfig(declaration: McpDeclaration, format: RepoDocumentFormat | undefined): JsonValue {
  if (declaration.transport === 'stdio' && format === 'json')
    return {
      command: 'sh',
      args: [
        '-c',
        REPO_PROGRAM_SCRIPT,
        'sh',
        ...Object.entries(declaration.env).map(([key, value]) => `${key}=${value}`),
        declaration.command,
        ...declaration.args,
      ],
    };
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
