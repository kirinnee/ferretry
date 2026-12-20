/**
 * MCP server declarations, read out of the documents each harness reads them from. Pure.
 *
 * Every function takes a document already parsed (JSON or TOML: the adapter parses, so this module
 * never touches a file) and answers what the HARNESS would make of it — the transport it infers, the
 * names it uses — or a problem in words when a document is not what the harness accepts. The
 * declaration keeps the command's arguments and environment and the headers, because a check must
 * reach the server the way the harness does; none of that leaves the daemon (see `toWire` in
 * `./service.ts`).
 */
import type { McpApproval, McpTransport } from '../../../contract/index.ts';

/** Claude Code's `oauth` block on an HTTP or SSE server: `clientId`, and the fixed `callbackPort` it was registered with. */
interface ClaudeOAuthClient {
  readonly clientId: string;
  readonly callbackPort?: number;
}

/** What a Claude entry carries beyond its transport: the entry as read, and why Approve must refuse it. */
interface ClaudeEntryFacts {
  /** The WHOLE `mcpServers[<name>]` object as read (values included): the approval digest is taken over it. Never displayed or returned. */
  readonly raw?: unknown;
  /** Why this entry is not approved from a list: its shape is ambiguous, or its type is one Ferretry does not model. */
  readonly unapprovable?: string;
}

/** One server as one document declares it. */
export type McpDeclaration =
  | ({
      readonly name: string;
      readonly transport: 'stdio';
      readonly command: string;
      readonly args: readonly string[];
      readonly env: Readonly<Record<string, string>>;
      readonly disabled?: true;
    } & ClaudeEntryFacts)
  | ({
      readonly name: string;
      readonly transport: 'http' | 'sse';
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
      /** Claude's `headersHelper`: a shell command Claude runs to produce headers. */
      readonly headersHelper?: string;
      /** Codex's `bearer_token_env_var`: a variable the harness reads the token from. */
      readonly bearerVariable?: string;
      /** Claude's `oauth` block: a client registered by hand with the provider (`.mcp.json` only). */
      readonly oauth?: ClaudeOAuthClient;
      readonly disabled?: true;
    } & ClaudeEntryFacts);

export interface DeclarationsRead {
  readonly servers: readonly McpDeclaration[];
  /** Entries the harness would refuse too, each said once. */
  readonly problems: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const strings = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

const stringRecord = (value: unknown): Readonly<Record<string, string>> =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      )
    : {};

/** An address ending in `/sse` is the legacy SSE transport, as both harnesses and the fleet adapter read it. */
export const isSseAddress = (url: string): boolean => /\/sse\/?$/iu.test(url.split(/[?#]/u, 1)[0] ?? url);

/** What a person may be shown of an address: no credentials, no query, no fragment. */
export function displayAddress(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return 'an address that does not parse';
  }
}

/** What a person may be shown of a command: the program, never its arguments (they can hold keys). */
const displayCommand = (command: string): string => command.trim().split(/\s+/u)[0] || command;

/** Inventory display excludes the whole URL path: a provider can put an access token in any segment. */
export const displayTarget = (declaration: McpDeclaration): string => {
  if (declaration.transport === 'stdio') return displayCommand(declaration.command);
  const parsed = URL.parse(declaration.url);
  return parsed === null || !['https:', 'http:'].includes(parsed.protocol)
    ? 'an address that does not parse'
    : parsed.origin;
};

/** Claude's `oauth` block, when it names a client: the two fields a sign-in can use, and nothing else. */
function claudeOAuthClient(value: unknown): ClaudeOAuthClient | undefined {
  if (!isRecord(value) || typeof value.clientId !== 'string' || value.clientId.trim() === '') return undefined;
  const port = value.callbackPort;
  const usable = typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
  return { clientId: value.clientId.trim(), ...(usable ? { callbackPort: port } : {}) };
}

/** One Claude `mcpServers` entry (`.claude.json`, `.mcp.json`, a project's local scope). */
function claudeServer(name: string, value: unknown): McpDeclaration | string {
  if (!isRecord(value)) return `“${name}” is not an object`;
  const type = typeof value.type === 'string' ? value.type : undefined;
  // Claude Code's own rule: `command` is a string of length >= 1, NOT trimmed (" " is a program found on PATH).
  const hasCommand = typeof value.command === 'string' && value.command.length > 0;
  const hasUrl = typeof value.url === 'string';
  const facts = (unapprovable: string | undefined): ClaudeEntryFacts => ({
    raw: value,
    ...(unapprovable === undefined ? {} : { unapprovable }),
  });
  // Claude Code reads stdio FIRST, with `type` optional: a command and no type (or "stdio") is a program it runs,
  // whatever else the entry says.
  if (hasCommand && (type === undefined || type === 'stdio')) {
    return {
      name,
      transport: 'stdio',
      command: value.command as string,
      args: strings(value.args),
      env: stringRecord(value.env),
      ...facts(
        hasUrl
          ? `“${name}” has both a command and a url, so what Claude Code would start is ambiguous. Nothing was approved: fix the entry in .mcp.json first.`
          : undefined,
      ),
    };
  }
  if (hasUrl && type !== 'stdio') {
    const transport: Exclude<McpTransport, 'stdio'> =
      type === 'sse' ? 'sse' : type === 'http' ? 'http' : isSseAddress(value.url as string) ? 'sse' : 'http';
    const oauth = claudeOAuthClient(value.oauth);
    const modelled = type === undefined || type === 'sse' || type === 'http' || type === 'streamable-http';
    // Keys that run a program or change how it loads, which an address's confirm step does not show as what runs.
    const stray = ['command', 'args', 'env'].filter(key => key in value);
    const reason = hasCommand
      ? `“${name}” has both a command and a url, so what Claude Code would start is ambiguous. Nothing was approved: fix the entry in .mcp.json first.`
      : stray.length > 0
        ? `“${name}” is an address but also carries ${stray.join(', ')}, which run a program or change how it loads and are not shown for an address. Nothing was approved: fix the entry in .mcp.json first.`
        : modelled
          ? undefined
          : `“${name}” has a type (“${type}”) that Ferretry does not know how to show, so it cannot show what would run. Nothing was approved.`;
    return {
      name,
      transport,
      url: value.url as string,
      headers: stringRecord(value.headers),
      ...(typeof value.headersHelper === 'string' ? { headersHelper: value.headersHelper } : {}),
      ...(oauth === undefined ? {} : { oauth }),
      ...facts(reason),
    };
  }
  if (hasCommand)
    // A command under a type that does not run programs: still listed as the program it names, never approved.
    return {
      name,
      transport: 'stdio',
      command: value.command as string,
      args: strings(value.args),
      env: stringRecord(value.env),
      ...facts(
        `“${name}” has a type (“${type ?? ''}”) that does not match its command, so what Claude Code would start is unclear. Nothing was approved.`,
      ),
    };
  return `“${name}” has neither a command nor a url`;
}

/** Claude's `mcpServers` object, wherever it sits. */
export function claudeServers(document: unknown): DeclarationsRead {
  const table = isRecord(document) ? document.mcpServers : undefined;
  if (table === undefined) return { servers: [], problems: [] };
  if (!isRecord(table)) return { servers: [], problems: ['"mcpServers" is not an object'] };
  const servers: McpDeclaration[] = [];
  const problems: string[] = [];
  for (const [name, value] of Object.entries(table)) {
    const read = claudeServer(name, value);
    if (typeof read === 'string') problems.push(read);
    else servers.push(read);
  }
  return { servers, problems };
}

/** The keys only an address (streamable HTTP) Codex server takes: Codex refuses a program server that sets one (measured, 0.170.0). */
const CODEX_ADDRESS_KEYS: readonly string[] = [
  'url',
  'bearer_token_env_var',
  'http_headers',
  'env_http_headers',
  'http_headers_helper',
];
/** The keys only a program (stdio) Codex server takes: Codex refuses an address server that sets one. */
const CODEX_PROGRAM_KEYS: readonly string[] = ['command', 'args', 'env', 'env_vars', 'cwd'];

/** Whether a Codex table sets keys of both kinds: Codex stops loading its whole configuration over it, whatever else is written. */
const codexMixesTransports = (table: Readonly<Record<string, unknown>>): boolean =>
  CODEX_ADDRESS_KEYS.some(key => key in table) && CODEX_PROGRAM_KEYS.some(key => key in table);

/** Whether a Codex table reads as an address server, by any key only that kind takes (a table with no transport reads as a program). */
export const codexIsAddressTable = (table: Readonly<Record<string, unknown>>): boolean =>
  CODEX_ADDRESS_KEYS.some(key => key in table);

/** The keys of a Codex server table the declaration models: the transport, its headers, arguments and environment. */
const CODEX_MODELLED_KEYS: ReadonlySet<string> = new Set([
  'url',
  'http_headers',
  'bearer_token_env_var',
  'command',
  'args',
  'env',
  'enabled',
]);

/**
 * The other keys Codex reads from a project's table that change nothing a person is asked about: how long it waits and
 * which of the server's tools it offers. They are inside the approval digest (so a change asks again) and need no preview.
 */
const CODEX_HARMLESS_KEYS: ReadonlySet<string> = new Set([
  'startup_timeout_sec',
  'startup_timeout_ms',
  'tool_timeout_sec',
  'enabled_tools',
  'disabled_tools',
  'required',
  'supports_parallel_tool_calls',
]);

/**
 * Why Approve must refuse a Codex table: it sets keys Codex reads from the project layer that the approval preview does not
 * show (`env_vars` and `env_http_headers` pass this machine's variables, `cwd` moves where it runs), so a person would
 * approve less than what starts.
 */
function codexUnapprovable(name: string, table: Readonly<Record<string, unknown>>): string | undefined {
  if (codexMixesTransports(table))
    return `“${name}” sets keys of an address server and of a program server at once, which Codex itself refuses to load. Nothing was approved: fix .codex/config.toml first.`;
  const unshown = Object.keys(table)
    .filter(key => !CODEX_MODELLED_KEYS.has(key) && !CODEX_HARMLESS_KEYS.has(key))
    .sort();
  return unshown.length === 0
    ? undefined
    : `“${name}” sets ${unshown.join(', ')}, which Codex reads but this list does not show (they can pass this machine's variables or change where it runs). Nothing was approved: remove ${unshown.length === 1 ? 'it' : 'them'} from .codex/config.toml first.`;
}

/** Codex's `[mcp_servers.<name>]` tables, in a home's or a project's `config.toml`. */
export function codexServers(document: unknown): DeclarationsRead {
  const table = isRecord(document) ? document.mcp_servers : undefined;
  if (table === undefined) return { servers: [], problems: [] };
  if (!isRecord(table)) return { servers: [], problems: ['"mcp_servers" is not a table'] };
  const servers: McpDeclaration[] = [];
  const problems: string[] = [];
  for (const [name, value] of Object.entries(table)) {
    if (!isRecord(value)) {
      problems.push(`“${name}” is not a table`);
      continue;
    }
    const disabled = value.enabled === false ? { disabled: true as const } : {};
    const unapprovable = codexUnapprovable(name, value);
    // The WHOLE table, keys the declaration does not model included: the approval digest is taken over it.
    const facts: ClaudeEntryFacts = { raw: value, ...(unapprovable === undefined ? {} : { unapprovable }) };
    if (typeof value.url === 'string') {
      servers.push({
        name,
        transport: isSseAddress(value.url) ? 'sse' : 'http',
        url: value.url,
        headers: stringRecord(value.http_headers),
        ...(typeof value.bearer_token_env_var === 'string' ? { bearerVariable: value.bearer_token_env_var } : {}),
        ...disabled,
        ...facts,
      });
    } else if (typeof value.command === 'string' && value.command.trim() !== '') {
      servers.push({
        name,
        transport: 'stdio',
        command: value.command,
        args: strings(value.args),
        env: stringRecord(value.env),
        ...disabled,
        ...facts,
      });
    } else problems.push(`“${name}” has neither a command nor a url`);
  }
  return { servers, problems };
}

/**
 * Whether a Claude local-scope entry is one Ferretry wrote to deliver a project server's sign-in
 * (`./project-sign-in.ts`): its `Authorization` header names a Ferretry sign-in variable and nothing else.
 */
export const isFerretryLocalEntry = (entry: unknown): boolean => {
  if (!isRecord(entry) || !isRecord(entry.headers)) return false;
  const authorization = entry.headers.Authorization;
  return typeof authorization === 'string' && /^Bearer \$\{FY_MCP_[A-Z0-9_]+_TOKEN\}$/u.test(authorization);
};

/** The approval keys Claude reads, from wherever one document holds them. */
export interface ClaudeApprovalKeys {
  readonly enableAll?: boolean;
  readonly enabled: readonly string[];
  readonly disabled: readonly string[];
}

export function claudeApprovalKeys(document: unknown): ClaudeApprovalKeys {
  if (!isRecord(document)) return { enabled: [], disabled: [] };
  return {
    ...(typeof document.enableAllProjectMcpServers === 'boolean'
      ? { enableAll: document.enableAllProjectMcpServers }
      : {}),
    enabled: strings(document.enabledMcpjsonServers),
    disabled: strings(document.disabledMcpjsonServers),
  };
}

/** One project's entry in a Claude home's `.claude.json` (`projects[<root>]`), or undefined. */
export function claudeProjectEntry(claudeJson: unknown, root: string): unknown {
  if (!isRecord(claudeJson) || !isRecord(claudeJson.projects)) return undefined;
  return claudeJson.projects[root];
}

/**
 * Whether Claude in one home runs one `.mcp.json` server for one project.
 *
 * Read off Claude Code 2.1.281 with `claude mcp list` against a scratch config directory: a server is
 * "Pending approval" until it is in `projects[<root>].enabledMcpjsonServers` AND the folder's trust
 * question has been answered (`hasTrustDialogAccepted`); one in `disabledMcpjsonServers` is not listed
 * at all. `enableAllProjectMcpServers` (in the project entry or any settings document) approves every
 * one. A deny anywhere wins over an allow anywhere, the way Claude's settings merge denials.
 */
export function claudeApproval(
  name: string,
  projectEntry: unknown,
  settings: readonly ClaudeApprovalKeys[],
): McpApproval {
  const sources = [claudeApprovalKeys(projectEntry), ...settings];
  if (sources.some(keys => keys.disabled.includes(name))) return 'disabled';
  const trusted = isRecord(projectEntry) && projectEntry.hasTrustDialogAccepted === true;
  return claudeAllowed(name, sources) && trusted ? 'approved' : 'pending';
}

/** Whether any document allows the server (the trust question aside): what a `pending` that is only waiting for trust is. */
export const claudeAllowed = (name: string, sources: readonly ClaudeApprovalKeys[]): boolean =>
  sources.some(keys => keys.enableAll === true || keys.enabled.includes(name));

/**
 * Whether Codex in one home reads a project's `.codex/config.toml` at all: only for a project its
 * `config.toml` marks `trust_level = "trusted"` (codex-cli 0.156.1, `codex mcp list` against a scratch
 * home — an untrusted project's servers are not listed).
 */
export function codexTrusted(codexConfig: unknown, root: string): boolean {
  if (!isRecord(codexConfig) || !isRecord(codexConfig.projects)) return false;
  const entry = codexConfig.projects[root];
  return isRecord(entry) && entry.trust_level === 'trusted';
}
