import {
  type HarnessKey,
  isRecordedHarnessKey,
  type LaunchPart,
  type LaunchPartSource,
  type LaunchSpec,
  LaunchPartsRefusal,
  LaunchRefusal,
} from '@ferretry/core-ferrets/contract';
import { optionalSecretReference, type SecretName, secretReferencesIn } from '@ferretry/core-vault/contract';
import type { Log } from '@ferretry/kernel/contract';
import { McpEnvSchema, type McpItem, type McpOAuthSecretNames, mcpOAuthSecretNames } from '../../contract/index.ts';
import { isSseAddress } from './inventory/declarations.ts';
import { FERRETRY_TOOLS_SERVER } from './inventory/service.ts';
import type { LiveCatalog, McpCatalogSubject } from './catalog/service.ts';
import { withDeclaredHeaders } from './catalog/repo-config.ts';
import { type NeutralMachine, repoEntry } from './catalog/neutral-entry.ts';
import type { McpScreenBinding } from '../../contract/screens.ts';
import { screenBindingsOf } from '../features/screens/launch.ts';
import { tokenBindingsOf } from './token-bindings.ts';
import {
  addressEntry,
  pinnedPart,
  plainConfig,
  signedInConfig,
  withEnvVariables,
  wrappedConfig,
} from './launch-config.ts';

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
 * The per-server wrapper (docs/mcp-oauth.md › One wrapper per server): the launch asks it for the address ONE ferret
 * reaches a signed-in server at. The address carries a credential that is the ferret's own for that server and is not the
 * server's token, which the wrapper holds and adds to each call.
 */
export interface McpLaunchWrappers {
  preparing?(subject: McpLaunchSubject): Promise<string>;
  /** `undefined` when the wrapper is parked or cannot start: the server is then left out, never written with a token. */
  endpoint(request: {
    readonly server: string;
    readonly url: string;
    readonly access: SecretName;
    readonly ferret: string;
    readonly attempt?: string;
  }): Promise<string | undefined>;
  /** Preparation finished; these grants remain pending until Ferrets confirms the replacement launch's durable commit. */
  launched?(ferret: string, servers: ReadonlySet<string>, attempt?: string): void;
}

/** The launch's share of the sign-in service: make due tokens current. Never throws (`McpOAuthService.refreshForLaunch`). */
interface McpLaunchRenewal {
  refreshForLaunch(names: readonly SecretName[]): Promise<ReadonlySet<SecretName> | void>;
}

export interface McpLaunchPartsDeps {
  readonly tokenBindings?: {
    preparing(
      subject: McpLaunchSubject,
    ): Promise<(bindings: ReadonlyMap<string, SecretName>, attempt?: string) => Promise<void>>;
    committed(subject: McpLaunchSubject): Promise<ReadonlyMap<string, SecretName>>;
  };
  /** Original identities for the servers actually handed to this launch, before their transport rewrite is forgotten. */
  bindScreens?(ferret: string, bindings: Readonly<Record<string, McpScreenBinding>>): Promise<void>;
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
  /** Names the harness's other launch writers own (effective runtime settings included), never available to an alias. */
  reservedNames?(harness: HarnessKey, runtime: string | undefined): Promise<ReadonlySet<string>>;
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
  /** Whether the gateway is on (`enabled` in `config/mcp-wrappers.yaml`, default on). Off: a launch carries a sign-in the old way, and a harness that cannot read it gets the server left out. */
  readonly wrappersEnabled?: () => boolean;
  /** Told, from a real launch only, that a server was LEFT OUT because no token is held: the "Sign in again" request. Never awaited. */
  readonly signIn?: { leftOut(server: string): void };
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
 * MCP's launch source renews named sign-ins and renders the catalog's approved servers for this harness.
 * Streamable HTTP uses wrapper addresses while the gateway is on. Direct-token paths emit optional secret
 * references, opened by Vault only when the child starts; a racing sign-out leaves the variable unset.
 * Missing access tokens omit the signed-in server, and retryable recovery never becomes a sign-in request.
 * Preparation records the exact direct bindings and wrapper servers; neither replaces the running launch
 * until Ferrets confirms its durable commit. The helper derives its evidence row and intersects current scope.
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
      const saveBindings = await this.deps.tokenBindings?.preparing(spec);
      const attempt = await this.deps.wrappers?.preparing?.(spec);
      return await this.compose(spec, true, undefined, attempt, false, this.gatewayOff(), saveBindings);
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

  /** Committed direct-token bindings, intersected with current scope and sign-out. A live switch cannot grant new access. */
  async bindings(subject: McpLaunchSubject): Promise<ReadonlyMap<string, SecretName>> {
    const received = await this.deps.tokenBindings?.committed(subject);
    if (received === undefined) return new Map();
    const eligible = tokenBindingsOf(await this.compose(subject, false, undefined, undefined, true));
    return new Map([...received].filter(([variable, name]) => eligible.get(variable) === name));
  }

  /**
   * The wrapper servers (by wrapper name) a launch for this ferret would be given an address for NOW, as the launch would choose
   * them and WITHOUT starting or renewing anything. What the sweep asks to see whether a grant still belongs to its launch.
   */
  async wrappedServers(subject: McpLaunchSubject): Promise<ReadonlySet<string> | undefined> {
    // Gateway off: nothing says which grants still belong to a launch (the ones already handed out run until their ferrets end).
    const gatewayOff = this.gatewayOff();
    if (gatewayOff) return undefined;
    const wrapped = new Set<string>();
    await this.compose(subject, false, wrapped, undefined, false, gatewayOff);
    return wrapped;
  }

  /** Whether the owner switched the gateway off (`enabled: false`). */
  private gatewayOff(): boolean {
    return this.deps.wrappersEnabled?.() === false;
  }

  private async compose(
    spec: McpLaunchSubject,
    renew: boolean,
    wrapped?: Set<string>,
    attempt?: string,
    direct = false,
    gatewayOff = this.gatewayOff(),
    saveBindings?: (bindings: ReadonlyMap<string, SecretName>, attempt?: string) => Promise<void>,
  ): Promise<readonly LaunchPart[]> {
    const throughWrapper = (url: string): boolean =>
      !direct && !gatewayOff && this.deps.wrappers !== undefined && !isSseAddress(url);
    // A preparation cannot replace the running launch's grants or direct-token bindings until it commits.
    const given = renew ? new Set<string>() : wrapped;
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
    // A legacy `/sse` address has no wrapper, and only Claude's `headersHelper` renews a token past its lifetime (Codex speaks no SSE
    // and its `bearer_token_env_var` is read once): every other harness is never given one, with a token variable or without.
    const sseLeftOut = (url: string, transport?: string): boolean =>
      (isSseAddress(url) || transport === 'sse') && !(isRecordedHarnessKey(spec.harness) && format === 'json');
    const servers = (served ? mcpParts(items, spec.harness, format) : []).filter(part => {
      const item = items.get(part.name);
      if (item?.url !== undefined && sseLeftOut(item.url)) return false;
      if (item?.auth !== 'oauth' || item.url === undefined) return true;
      // An ACP harness is handed the plain server only while the gateway is on (a sign-in it cannot read is never written).
      return bindsSignIn || (acp && !gatewayOff) || throughWrapper(item.url);
    });
    const signedIn = new Map<string, { readonly names: McpOAuthSecretNames; readonly url: string }>();
    const named = new Set<SecretName>();
    for (const part of servers) {
      const item = items.get(part.name);
      if (item === undefined) continue;
      if (item.auth === 'oauth' && item.url !== undefined && (bindsSignIn || throughWrapper(item.url))) {
        const names = mcpOAuthSecretNames(part.name, item.url);
        signedIn.set(part.name, { names, url: item.url });
        named.add(names.access);
      }
      for (const value of Object.values(item.env ?? {})) for (const name of secretReferencesIn(value)) named.add(name);
    }
    // A repository server reached at an address signs in under the subject its folder files it under (a token the person
    // signed in with, if any): renewed with the rest, bound only when the Vault holds it.
    const repoServers = served ? (live?.repo ?? []) : [];
    const screenRepo = [...repoServers];
    const reserved = new Set([
      ...(format === 'toml' ? ((await this.deps.reservedNames?.(spec.harness, spec.runtime)) ?? []) : []),
      ...items.keys(),
      ...repoServers.map(entry => entry.name),
      ...(live?.blocked.map(entry => entry.name) ?? []),
    ]);
    const aliases = new Map<string, string>();
    for (const entry of [...repoServers].sort((left, right) => left.name.localeCompare(right.name))) {
      let name = entry.name;
      do {
        name += '-wrapped';
      } while (reserved.has(name));
      reserved.add(name);
      aliases.set(entry.name, name);
    }
    const repoSignedIn = new Map<string, { readonly names: McpOAuthSecretNames; readonly url: string }>();
    for (const entry of repoServers) {
      const declaration = entry.server.declaration;
      if (entry.subject === undefined || declaration.transport === 'stdio') continue;
      const names = mcpOAuthSecretNames(entry.subject, declaration.url);
      repoSignedIn.set(entry.name, { names, url: declaration.url });
      named.add(names.access);
    }
    const retryable = renew && named.size > 0 ? await this.deps.renewal.refreshForLaunch([...named]) : undefined;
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
      if (!held.has(server.names.access)) {
        if (renew && !retryable?.has(server.names.access)) this.deps.signIn?.leftOut(part.name);
        continue;
      }
      if (throughWrapper(server.url)) {
        // Through its wrapper: the entry is the plain address of the wrapper, whatever the harness reads, with no token,
        // header, helper or variable. The token-route read (`renew: false`) binds no variable for it, so it starts nothing.
        const address = renew
          ? await this.deps.wrappers?.endpoint({
              server: part.name,
              url: server.url,
              access: server.names.access,
              ferret: spec.ferret,
              ...(attempt === undefined ? {} : { attempt }),
            })
          : undefined;
        if (address !== undefined || !renew) given?.add(part.name);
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
    // A pinned machine server is always loaded by a harness that has a setting for it.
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
      if (declaration.transport !== 'stdio' && sseLeftOut(declaration.url, declaration.transport)) continue;
      if (gatewayOff && !bindsSignIn && server !== undefined && held.has(server.names.access)) continue;
      if (server !== undefined && held.has(server.names.access) && throughWrapper(server.url)) {
        // Through its wrapper, as a machine server is: the repository's own headers and bearer variable are not written,
        // for the wrapper adds the token and nothing the repository declared crosses to the server.
        const address = renew
          ? await this.deps.wrappers?.endpoint({
              // Its lane is filed under the sign-in component (the subject), as every refresh and sign-in change names it.
              server: entry.subject ?? entry.name,
              url: server.url,
              access: server.names.access,
              ferret: spec.ferret,
              ...(attempt === undefined ? {} : { attempt }),
            })
          : undefined;
        // The grant names the sign-in subject, never the name Codex shows it under.
        if (address !== undefined || !renew) given?.add(entry.subject ?? entry.name);
        if (address !== undefined) {
          // Codex recursively merges tables, including EMPTY header tables. Isolate the wrapper under a name no
          // repository file declares, and pin the original table disabled below: no auth key can merge into it.
          const name = format === 'toml' ? (aliases.get(entry.name) as string) : entry.name;
          if (format === 'toml') screenRepo.push({ ...entry, name });
          parts.push({
            kind: 'mcp',
            name,
            config: wrappedConfig(addressEntry(server.url, format), address),
            ...(format === 'toml' ? { yieldsTo: 'settings' as const } : {}),
            ...pinned,
          });
        }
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
      for (const declaration of [
        ...(live?.blocked ?? []),
        ...repoServers
          .filter(entry => !parts.some(part => part.kind === 'mcp' && part.name === entry.name))
          .map(entry => ({ name: entry.name, remote: entry.server.declaration.transport !== 'stdio' })),
      ])
        parts.push({
          kind: 'mcp',
          name: declaration.name,
          config: declaration.remote
            ? { url: BLOCKED_ADDRESS, enabled: false }
            : { command: BLOCKED_COMMAND, enabled: false },
          pin: true,
        });
    if (Object.keys(env).length > 0) parts.push({ kind: 'env', env });
    if (renew) await this.deps.bindScreens?.(spec.ferret, screenBindingsOf(parts, items, screenRepo));
    if (renew) await saveBindings?.(tokenBindingsOf(parts), attempt);
    if (renew) this.deps.wrappers?.launched?.(spec.ferret, given ?? new Set(), attempt);
    return parts;
  }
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
