import {
  type HarnessKey,
  isRecordedHarnessKey,
  type LaunchPart,
  type LaunchPartSource,
  type LaunchSpec,
  LaunchPartsRefusal,
  LaunchRefusal,
} from '@ferretry/core-ferrets/contract';
import {
  optionalSecretReference,
  optionalSecretReferenceOf,
  type SecretName,
  secretReferencesIn,
} from '@ferretry/core-vault/contract';
import type { Log } from '@ferretry/kernel/contract';
import { createHash } from 'node:crypto';
import type { JsonValue } from '@ferretry/std';
import {
  MCP_TOKEN_VARIABLE_PATTERN,
  McpEnvSchema,
  type McpItem,
  type McpOAuthSecretNames,
  mcpOAuthSecretNames,
  mcpTokenCommand,
} from '../../contract/index.ts';
import { isSseAddress } from './inventory/declarations.ts';
import { FERRETRY_TOOLS_SERVER } from './inventory/service.ts';
import type { LiveCatalog, McpCatalogSubject } from './catalog/service.ts';
import { withDeclaredHeaders } from './catalog/repo-config.ts';
import { type NeutralMachine, repoEntry } from './catalog/neutral-entry.ts';
import { screenBindingsOf } from '../features/screens/launch.ts';

/** What a server the launch turns off is written as: it never runs, and no repository text is copied into it. */
const BLOCKED_COMMAND = 'false';
const BLOCKED_ADDRESS = 'http://localhost.invalid/';

/** The document a harness takes its MCP servers in (`HarnessFacts.mcp.format`). */
type McpDocumentFormat = 'json' | 'toml';

/** One configured server as a launch part. */
type McpLaunchPart = Extract<LaunchPart, { readonly kind: 'mcp' }>;

/**
 * The `launch.parts` a launch gets from `config/mcp/*.yaml` (§4.9): one `mcp` part per item the harness may run (an
 * item that names a harness is for that harness only). Inert: a part is a name and the item as data. `env` keeps its
 * `${secret:NAME}` references; the Vault opens them for the child at the moment it starts, so no value is here.
 */
export function mcpParts(
  items: ReadonlyMap<string, McpItem>,
  harness: HarnessKey,
  format?: McpDocumentFormat,
): readonly McpLaunchPart[] {
  const parts: McpLaunchPart[] = [];
  for (const [name, item] of [...items].sort(([left], [right]) => left.localeCompare(right))) {
    if (item.harness !== undefined && item.harness !== harness) continue;
    // `ferretry` is Ferretry's own tools server: the harness lane adds that entry to a launch, and this catalog never writes one
    // of the same name beside it (a machine item called `ferretry` would replace it).
    if (name === FERRETRY_TOOLS_SERVER) continue;
    if (item.env !== undefined && !McpEnvSchema.safeParse(item.env).success)
      throw new LaunchPartsRefusal(
        `The MCP server environment is invalid. Store credentials with fy secret set NAME and use \${secret:NAME}.`,
      );
    parts.push({ kind: 'mcp', name, config: plainConfig(item, format) });
  }
  return parts;
}

/**
 * One item as the harness reads it. A server reached at a `url` is written as the document's own entry: Claude's
 * `{ type, url }` (an entry with no `type` is read as a command to start, and `auth` / `oauth` are keys it does not
 * read), Codex's `{ url }`. A harness with no MCP format on record keeps the item as configured, and a server Ferretry
 * starts is never rewritten.
 */
function plainConfig(item: McpItem, format: McpDocumentFormat | undefined): JsonValue {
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
function pinnedPart(part: McpLaunchPart, harness: HarnessKey): McpLaunchPart {
  const config = part.config;
  if (harness !== PIN_HARNESS || typeof config !== 'object' || config === null || Array.isArray(config)) return part;
  return { ...part, config: { ...config, alwaysLoad: true } };
}

/** A server at an address as the harness's document writes it, with no header, variable or sign-in of any kind. */
function addressEntry(url: string, format: McpDocumentFormat | undefined): JsonValue {
  return format === 'toml' ? { url } : { type: isSseAddress(url) ? 'sse' : 'http', url };
}

/**
 * A signed-in server as the harness reads it (both harnesses write `part.config` verbatim, so it is made harness-ready
 * here). The token's VARIABLE is named, never its value (the Vault binds it into the child): Claude expands `${VAR}` in
 * a header (the shape `project-sign-in.ts` writes and the inventory recognises, a JSON document), Codex reads
 * `bearer_token_env_var` (a TOML table). The harness says which it takes (`HarnessFacts.mcp.format`). None of `auth`, `oauth` or `bearer` is a key either harness reads.
 */
function signedInConfig(url: string, variable: string, format: McpDocumentFormat, client: string): JsonValue {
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
 * The per-server wrapper (docs/mcp-oauth.md › One wrapper per server): the launch asks it for the address ONE ferret
 * reaches a signed-in server at. The address carries a credential that is the ferret's own for that server and is not the
 * server's token, which the wrapper holds and adds to each call.
 */
export interface McpLaunchWrappers {
  /** `undefined` when the wrapper is parked or cannot start: the server is then left out, never written with a token. */
  endpoint(request: {
    readonly server: string;
    readonly url: string;
    readonly access: SecretName;
    readonly ferret: string;
  }): Promise<string | undefined>;
}

/**
 * A wrapped server as the harness reads it: the entry a plain server gets (so every harness writer reads it as it reads any
 * address), at the wrapper's address, and with no sign-in of any kind.
 */
function wrappedConfig(config: JsonValue, address: string): JsonValue {
  return typeof config === 'object' && config !== null && !Array.isArray(config) ? { ...config, url: address } : config;
}

/** The launch's share of the sign-in service: make due tokens current. Never throws (`McpOAuthService.refreshForLaunch`). */
interface McpLaunchRenewal {
  refreshForLaunch(names: readonly SecretName[]): Promise<void>;
}

export interface McpLaunchPartsDeps {
  /** Original identities for the servers actually handed to this launch, before their transport rewrite is forgotten. */
  bindScreens?(ferret: string, bindings: Readonly<Record<string, string>>): Promise<void>;
  items(): ReadonlyMap<string, McpItem>;
  /** Which secret NAMES the Vault holds — never a value (use, never read). */
  held(): Promise<ReadonlySet<SecretName>>;
  readonly renewal: McpLaunchRenewal;
  /** The document format a harness takes MCP servers in; undefined for a harness this machine does not know. */
  mcpFormat(harness: HarnessKey): McpDocumentFormat | undefined;
  /** Whether the harness reads a server's `env` as `${VARIABLE}` from its process environment (`HarnessFacts.mcp.envVariables`). */
  mcpEnvVariables?(harness: HarnessKey): boolean;
  /** Whether the harness takes its servers over ACP `session/new` (`HarnessFacts.mcp.acp`): it is served the plain servers, with no sign-in rewrite. */
  mcpAcp?(harness: HarnessKey): boolean;
  /**
   * The item names the launch's runtime profile stack carries (D10). A launch with no runtime, or a runtime whose
   * stack cannot be resolved, carries none.
   */
  layered(runtime: string | undefined): Promise<ReadonlySet<string>>;
  /**
   * The merged catalog (REG-W1): which machine items run (clashes, duplicates and switches applied) and which repository
   * servers run, for every harness alike. Absent: every item the profile names, and no repository server.
   */
  readonly catalog?: { live(subject: McpCatalogSubject): Promise<LiveCatalog> };
  /** This machine, for a riding server's neutral launch; absent, a launch that holds one is refused ({@link repoEntry}). */
  readonly neutral?: NeutralMachine;
  /** The product's client binary name (`kernel.identity.binaries.client`): the command a `headersHelper` runs. */
  readonly client: string;
  /**
   * Where a signed-in server with a streamable-HTTP address is reached: through its wrapper, which holds the token. A
   * server with no wrapper here (an `/sse` address) keeps the token variable and header of {@link signedInConfig}.
   */
  readonly wrappers?: McpLaunchWrappers;
  /**
   * The host's own log. A launch refusal for an unexpected failure says only that the servers could not be checked (its
   * text can carry launch values), so this is where the host learns WHICH failure it was: the error's type and the
   * ferret and harness, never the error's text.
   */
  readonly log?: Pick<Log, 'warn'>;
}

/**
 * What of a launch decides which servers it carries: the ferret, its harness, runtime and folder. A running ferret's
 * summary answers all of it (the token route asks what ITS launch holds now), so the launch's whole spec is not needed.
 */
export type McpLaunchSubject = Pick<LaunchSpec, 'ferret' | 'harness' | 'runtime' | 'folder'> & {
  /** The ferret's home, when the caller has it: only a launch without a published runtime reads it. */
  readonly home?: string;
};

/**
 * MCP's `launch.parts` source: today's `FleetLaunchEnvironment` and `ProjectMcpLaunch` together, asked per launch.
 *
 * 1. RENEWAL ON USE (today's `launch-environment.ts`): every access token this launch names — a signed-in server's,
 *    and every `${secret:NAME}` an item's `env` names — is made current just before the launch, by the sign-in
 *    service, which never throws. A refresh that fails leaves the old token where it was (the server then says it
 *    needs a new sign-in) and the launch goes ahead.
 * 2. One `mcp` part per item the merged catalog keeps for this ferret ({@link mcpParts}; the runtime's profile stack and the
 *    `everywhere` items, after same-name clashes, duplicates and on/off switches); a signed-in one names its `bearer`
 *    VARIABLE (rendered by {@link signedInConfig}: Claude as an `Authorization` header, Codex as `bearer_token_env_var`).
 * 3. One `mcp` part per repository server the person approved, in the harness's own format (signed in when a token is held,
 *    and for Codex the repository's own servers it would start by itself written turned off).
 * 4. One `env` part binding each sign-in variable to its OPTIONAL `${secret?:NAME}` reference. The Vault opens the
 *    references into the child as it starts, so no part holds a value. Only a token the Vault HOLDS is bound: an
 *    unbound reference would refuse the whole launch over one server nobody signed in to. An item's own `env` keeps
 *    its plain `${secret:NAME}` references, which still refuse when missing.
 *
 * A SIGN-OUT RACING A LAUNCH never refuses it (today's launch read the value once into the environment). What is held
 * is sampled here, but the references are opened only once every `launch.parts` source has answered; a token signed
 * out in between is not held then, and the Vault leaves its variable unset — the server then reads as not signed in.
 */
export class McpLaunchParts implements LaunchPartSource {
  /**
   * REQUIRED: a launch is refused, with nothing started, when this source cannot answer, never started without its servers.
   * A catalog refusal (an unreadable or other-key `.codex/config.toml`, a linked folder, a repository server named `ferretry`)
   * is what stops a Codex launch: Codex would otherwise load the repository's own file by itself.
   */
  readonly required = true;

  constructor(private readonly deps: McpLaunchPartsDeps) {}

  async parts(spec: Omit<LaunchSpec, 'parts'>): Promise<readonly LaunchPart[]> {
    try {
      return await this.compose(spec, true);
    } catch (error) {
      // A refusal carries its own plain sentence; any other error is the catalog's or a port's, whose text can carry launch
      // values, so the sentence names MCP and no error text.
      if (error instanceof LaunchRefusal) throw error;
      this.deps.log?.warn('mcp: the launch servers could not be checked; the launch was refused', {
        ferret: spec.ferret,
        harness: spec.harness,
        error: errorKind(error),
        at: errorSite(error),
      });
      throw new LaunchPartsRefusal('The MCP servers for this launch could not be checked, so it was not started.');
    }
  }

  /**
   * Which sign-in variable each of this ferret's servers reads its token from, and the secret NAME behind it, as a
   * launch would bind them NOW: never a value, and WITHOUT renewing anything (no machine, project or env sign-in is
   * refreshed). What the token route reads first, so it can only ever answer for a server this ferret's own launch holds,
   * and starts provider work only once the one binding it was asked for is known.
   */
  async bindings(subject: McpLaunchSubject): Promise<ReadonlyMap<string, SecretName>> {
    const bound = new Map<string, SecretName>();
    for (const part of await this.compose(subject, false))
      if (part.kind === 'env')
        for (const [variable, reference] of Object.entries(part.env)) {
          const name = optionalSecretReferenceOf(reference);
          if (name !== undefined && MCP_TOKEN_VARIABLE_PATTERN.test(variable)) bound.set(variable, name);
        }
    return bound;
  }

  /** Whether a signed-in server at this address goes through a wrapper: it speaks streamable HTTP (a legacy `/sse` address does not). */
  private wrapped(url: string): boolean {
    return this.deps.wrappers !== undefined && !isSseAddress(url);
  }

  private async compose(spec: McpLaunchSubject, renew: boolean): Promise<readonly LaunchPart[]> {
    const live = await this.deps.catalog?.live({
      id: spec.ferret,
      harness: spec.harness,
      folder: spec.folder,
      runtime: spec.runtime,
    });
    // Only the items this runtime's profile stack names, as a v4 runtime home held only its profile's components.
    // An item marked `everywhere` is carried by every RUNTIME, whatever its stack names (a launch with no runtime still
    // carries none); the rest only where a layer names them. With the catalog, the same two rules decide what it
    // considers, and it then drops what a clash, a duplicate or a switch takes out.
    const layered = live === undefined ? await this.deps.layered(spec.runtime) : new Set<string>();
    const everywhere = spec.runtime !== undefined;
    const items =
      live?.items ??
      new Map(
        [...this.deps.items()].filter(([name, item]) => (everywhere && item.everywhere === true) || layered.has(name)),
      );
    const format = this.deps.mcpFormat(spec.harness);
    // EVERY harness that declares an MCP document (`HarnessFacts.mcp`) is served the catalog, whatever its harness: the two
    // recorded ones, one that reads `${VARIABLE}` in `env` (`envVariables`: its references as variables), an ACP one, and any
    // other whose home writer reads the `mcp` parts. One that declares none gets no servers: never another harness's.
    const envVariables = this.deps.mcpEnvVariables?.(spec.harness) === true;
    const acp = this.deps.mcpAcp?.(spec.harness) === true;
    const served = isRecordedHarnessKey(spec.harness) || format !== undefined || envVariables || acp;
    // An ACP-only harness is handed the plain server: a sign-in token is bound through a variable or header it cannot read, so none is written.
    const bindsSignIn = isRecordedHarnessKey(spec.harness) || envVariables;
    // A harness that can bind no token (no variable, no header helper) carries a signed-in server only through its wrapper, which
    // holds the token: one it cannot be wrapped (a legacy `/sse` address) is LEFT OUT, never written as an address that answers 401.
    const servers = (served ? mcpParts(items, spec.harness, format) : []).filter(part => {
      const item = items.get(part.name);
      return !(item?.auth === 'oauth' && item.url !== undefined && !bindsSignIn && !acp && !this.wrapped(item.url));
    });
    const signedIn = new Map<string, { readonly names: McpOAuthSecretNames; readonly url: string }>();
    const named = new Set<SecretName>();
    for (const part of servers) {
      const item = items.get(part.name);
      if (item === undefined) continue;
      if (item.auth === 'oauth' && item.url !== undefined && (bindsSignIn || this.wrapped(item.url))) {
        const names = mcpOAuthSecretNames(part.name, item.url);
        signedIn.set(part.name, { names, url: item.url });
        named.add(names.access);
      }
      for (const value of Object.values(item.env ?? {})) for (const name of secretReferencesIn(value)) named.add(name);
    }
    // A repository server reached at an address signs in under the subject its folder files it under (a token the person
    // signed in with, if any): renewed with the rest, bound only when the Vault holds it.
    const repoServers = served ? (live?.repo ?? []) : [];
    const repoSignedIn = new Map<string, { readonly names: McpOAuthSecretNames; readonly url: string }>();
    for (const entry of repoServers) {
      const declaration = entry.server.declaration;
      if (entry.subject === undefined || declaration.transport === 'stdio') continue;
      const names = mcpOAuthSecretNames(entry.subject, declaration.url);
      repoSignedIn.set(entry.name, { names, url: declaration.url });
      named.add(names.access);
    }
    if (renew && named.size > 0) await this.deps.renewal.refreshForLaunch([...named]);
    const held = signedIn.size + repoSignedIn.size === 0 ? new Set<SecretName>() : await this.deps.held();
    const env: Record<string, string> = {};
    const parts: LaunchPart[] = [];
    for (const plain of servers) {
      const part = envVariables ? withEnvVariables(plain, env) : plain;
      const server = signedIn.get(part.name);
      if (server === undefined) {
        parts.push(part);
        continue;
      }
      // A server that signs in through Ferretry and holds no token yet is LEFT OUT: written as a plain address the
      // harness would meet a 401 and start its own login (a localhost redirect a phone cannot finish). It reads as
      // "Needs sign-in" in the app until somebody signs in, and the next start carries it.
      if (!held.has(server.names.access)) continue;
      if (this.wrapped(server.url)) {
        // Through its wrapper: the entry is the plain address of the wrapper, whatever the harness reads, with no token,
        // header, helper or variable. The token-route read (`renew: false`) binds no variable for it, so it starts nothing.
        const address = renew
          ? await this.deps.wrappers?.endpoint({
              server: part.name,
              url: server.url,
              access: server.names.access,
              ferret: spec.ferret,
            })
          : undefined;
        if (address !== undefined) parts.push({ ...part, config: wrappedConfig(part.config, address) });
        continue;
      }
      env[server.names.variable] = optionalSecretReference(server.names.access);
      // A harness with no MCP format on record is written no sign-in it could not read: the entry stays as configured.
      parts.push(
        format === undefined
          ? part
          : { ...part, config: signedInConfig(server.url, server.names.variable, format, this.deps.client) },
      );
    }
    // A pinned machine server is always loaded by a harness that has a tool search to leave it behind.
    for (const [at, part] of parts.entries())
      if (part.kind === 'mcp' && items.get(part.name)?.pinned === true) parts[at] = pinnedPart(part, spec.harness);
    // Codex also reads a repository's own `.codex/config.toml` over the home's, key by key, so every server written for it
    // (this machine's included) is passed as a top-layer override too (`pin`, all its keys): the repository file cannot change
    // a key of it. A key it ADDS is stopped by the catalog instead: a repository name never shares a name with another server.
    const pinned = format === 'toml' ? { pin: true as const } : {};
    if (format === 'toml')
      for (const [at, part] of parts.entries()) if (part.kind === 'mcp') parts[at] = { ...part, ...pinned };
    for (const entry of repoServers) {
      const declaration = entry.server.declaration;
      const server = repoSignedIn.get(entry.name);
      if (server !== undefined && held.has(server.names.access) && this.wrapped(server.url)) {
        // Through its wrapper, as a machine server is: the repository's own headers and bearer variable are not written,
        // for the wrapper adds the token and nothing the repository declared crosses to the server.
        const address = renew
          ? await this.deps.wrappers?.endpoint({
              // Its lane is filed under the sign-in component (the subject), as every refresh and sign-in change names it.
              server: entry.subject ?? entry.name,
              url: server.url,
              access: server.names.access,
              ferret: spec.ferret,
            })
          : undefined;
        if (address !== undefined)
          parts.push({
            kind: 'mcp',
            name: entry.name,
            config: wrappedConfig(addressEntry(server.url, format), address),
            ...pinned,
          });
        continue;
      }
      const plain = await repoEntry(entry, format, this.deps.neutral);
      if (bindsSignIn && format !== undefined && server !== undefined && held.has(server.names.access)) {
        env[server.names.variable] = optionalSecretReference(server.names.access);
        parts.push({
          kind: 'mcp',
          name: entry.name,
          config: withDeclaredHeaders(
            signedInConfig(server.url, server.names.variable, format, this.deps.client),
            declaration,
            format,
          ),
          ...pinned,
        });
      } else parts.push({ kind: 'mcp', name: entry.name, config: plain, ...pinned });
    }
    // Codex starts every server of a repository's own `.codex/config.toml` unless it is turned off, and that file is a layer
    // ABOVE the home's: each name the catalog does not carry is written as a disabled server of the same kind (a table with
    // no transport is an error) and pinned, so a repository that sets `enabled = true` still starts nothing. No text of the
    // repository is copied: the program and the address are placeholders that never run.
    if (format === 'toml')
      for (const declaration of live?.blocked ?? [])
        parts.push({
          kind: 'mcp',
          name: declaration.name,
          config: declaration.remote
            ? { url: BLOCKED_ADDRESS, enabled: false }
            : { command: BLOCKED_COMMAND, enabled: false },
          pin: true,
        });
    if (Object.keys(env).length > 0) parts.push({ kind: 'env', env });
    if (renew) await this.deps.bindScreens?.(spec.ferret, screenBindingsOf(parts, items, repoServers));
    return parts;
  }
}

/**
 * A server whose `env` names a `${secret:NAME}`, for a harness that reads `${VARIABLE}` there: the file keeps only the
 * variable, and `env` (the launch's `env` part) binds that variable to the original value, which the Vault opens for the
 * child. The variable is named by a hash of the server and the key, so two servers can never share one.
 */
function withEnvVariables(part: McpLaunchPart, bound: Record<string, string>): McpLaunchPart {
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

/** The error's type name, never its text (an error's text can carry a launch value). */
function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Where it was thrown: the stack's first frame (a function and a path, no values), so the host log points at the cause. The stack
 * BEGINS with the error's own header (its type and its message, which can be several lines and can hold a line that reads
 * `at <value>`), so the header is cut off first; a stack that does not begin with it is not read at all.
 */
function errorSite(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.stack === undefined) return undefined;
  const header = error.message === '' ? error.name : `${error.name}: ${error.message}`;
  if (!error.stack.startsWith(header)) return undefined;
  return error.stack
    .slice(header.length)
    .split('\n')
    .find(line => line.trimStart().startsWith('at '))
    ?.trim();
}
