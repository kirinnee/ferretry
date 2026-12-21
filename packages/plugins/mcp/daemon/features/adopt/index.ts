/** The adopt feature's composition: where servers are read from, how the item and its secrets are written, its routes. */
import { RECORDED_HARNESS_KEYS } from '@ferretry/core-ferrets/contract';
import { randomBytes } from 'node:crypto';
import type { SecretName, VaultApi } from '@ferretry/core-vault/contract';
import {
  ApiError,
  type ConfigCollectionDef,
  jsonResponse,
  type KernelPorts,
  type PlainApiResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import type { RuntimesApi, RuntimesHostMcpApi } from '@ferretry/plugin-runtimes/contract';
import { milliseconds } from '@ferretry/std';
import {
  MCP_CONFIG,
  McpAdoptedSchema,
  McpAdoptListSchema,
  itemOfCheckId,
  McpAdoptRequestSchema,
  type McpItem,
  McpServerAdded,
} from '../../../contract/index.ts';
import { StateMcpCatalogStore } from '../../adapters/catalog-store.ts';
import { gitRepoFacts } from '../../adapters/git-repo-facts.ts';
import { FetchMcpOAuthHttp } from '../../adapters/oauth-http.ts';
import { ConfigTrustOrgs } from '../../adapters/trust-orgs.ts';
import {
  type AdoptFound,
  type AdoptSecrets,
  declarationOfItem,
  itemDigest,
  McpAdoptService,
} from '../../lib/adopt/service.ts';
import { canonical } from '../../lib/catalog/digest.ts';
import { claudeServers, codexServers } from '../../lib/inventory/declarations.ts';
import { parseBody } from '../../lib/body.ts';
import { repoIdentity } from '../../lib/catalog/repo-identity.ts';
import { readRepoServers } from '../../lib/catalog/repo-servers.ts';
import { repoLabel } from '../../lib/catalog/repos.ts';
import type { McpCatalog } from '../../lib/catalog/service.ts';
import { coversOf, serverCovered } from '../../lib/catalog/trust.ts';
import type { McpProjectFolders } from '../../lib/inventory/folders.ts';
import type { McpHarnessDocuments, ResolvedMcpServer } from '../../lib/inventory/service.ts';
import { maskedText } from '../../masked-text.ts';
import { HttpChallengeProbe } from '../../lib/probe-challenge.ts';
import { addLayer } from '../../lib/session/login-target.ts';
import { SessionMcpRefusal } from '../../lib/session/service.ts';

/** One private key per daemon process; never persisted, logged or included in a response. */
const rowKey = randomBytes(32);
/** The same key for the stored list: one digest means one thing on both. */
export const adoptKey: Uint8Array = rowKey;

export interface AdoptFeatureDeps {
  /** The catalog's own judgement, so a server is trusted here exactly when a launch would trust it. */
  readonly catalog: Pick<McpCatalog, 'placeOnly'>;
  readonly kernel: Pick<
    KernelPorts,
    'config' | 'state' | 'spawn' | 'redaction' | 'clock' | 'fetch' | 'events' | 'paths'
  >;
  readonly vault: Pick<VaultApi, 'putNew' | 'filedSame' | 'takeBackNew'>;
  /** The host's own server tables, read per request. Absent (Runtimes off): none is offered. */
  readonly hostMcp: { current(): RuntimesHostMcpApi | undefined };
  readonly runtimes: { current(): Pick<RuntimesApi, 'profiles' | 'changeProfileLayers'> | undefined };
  readonly reach: { permit(url: string): () => void };
  readonly inventory: { servers(): Promise<readonly ResolvedMcpServer[]> };
  readonly documents: McpHarnessDocuments;
  readonly folders: McpProjectFolders;
  readonly realFolder: (folder: string) => Promise<string>;
}

/** Restates a refusal in the HTTP vocabulary. */
async function reply(work: () => Promise<unknown>): Promise<PlainApiResponse> {
  return jsonResponse(
    await work().catch(error => {
      if (error instanceof SessionMcpRefusal) throw new ApiError(error.status, error.message, error.code);
      throw error;
    }),
  );
}

function secretsOf(vault: AdoptFeatureDeps['vault']): AdoptSecrets {
  return {
    create: async (name, value) => {
      if (vault.putNew === undefined)
        throw new SessionMcpRefusal(409, 'mcp_adopt_secrets', 'This machine cannot file secrets for a server.');
      return await vault.putNew(name as SecretName, value);
    },
    filedSame: async (name, value) => (await vault.filedSame?.(name as SecretName, value)) === true,
    remove: async name => {
      await vault.takeBackNew?.(name as SecretName);
    },
  };
}

/** How each file format's server table is read: the same parsers the inventory and repository files go through. */
const READ_TABLE = {
  json: (servers: unknown) => claudeServers({ mcpServers: servers }),
  toml: (servers: unknown) => codexServers({ mcp_servers: servers }),
} as const;

/** The servers of the host's own files, read now. A switched-off entry is not offered. */
async function hostServers(
  api: RuntimesHostMcpApi | undefined,
): Promise<{ servers: AdoptFound[]; problems: string[] }> {
  const servers: AdoptFound[] = [];
  const problems: string[] = [];
  for (const table of (await api?.read()) ?? []) {
    if (table.problem !== undefined) problems.push(table.problem);
    if (table.servers === undefined) continue;
    const read = READ_TABLE[table.format](table.servers);
    problems.push(...read.problems.map(problem => `${table.file}: ${problem}`));
    for (const declaration of read.servers)
      if (declaration.disabled !== true)
        servers.push({ from: 'host', name: declaration.name, file: table.file, declaration });
  }
  return { servers, problems };
}

/** One definition, however many places write it. */
const written = (declaration: AdoptFound['declaration']): string => canonical(declaration);

/**
 * The inventory a check reads, plus every ADDED server by the digest it was shown under (`checkIdOfItem`): a server on
 * for every ferret is written into no runtime until a launch, so the machine's inventory does not list it. A server
 * changed since it was shown matches no digest and is not started.
 */
export function withAddedServers(
  inventory: { resolve(id: string, ferretId?: string): Promise<ResolvedMcpServer> },
  items: () => ReadonlyMap<string, McpItem>,
  key: Uint8Array = rowKey,
): { resolve(id: string, ferretId?: string): Promise<ResolvedMcpServer> } {
  return {
    resolve: async (id, ferretId) => {
      const digest = itemOfCheckId(id);
      if (digest === undefined) return await inventory.resolve(id, ferretId);
      const [name, item] = [...items()].find(([name, item]) => itemDigest(key, name, item) === digest) ?? [];
      if (name === undefined || item === undefined)
        throw new ApiError(409, 'This changed since you looked. Read the list again.', 'mcp_adopt_changed');
      return {
        id,
        scope: 'component',
        harness: item.harness ?? RECORDED_HARNESS_KEYS[0],
        declaration: declarationOfItem(name, item),
        runtimes: [],
        ...(item.auth === 'oauth' ? { signIn: { subject: name, required: true } } : {}),
      };
    },
  };
}

/** `GET`/`POST /v1/mcp/servers/adopt` (see `lib/adopt/service.ts`). */
export function adoptRoutes(deps: AdoptFeatureDeps): {
  readonly 'GET /v1/mcp/servers/adopt': RouteHandler;
  readonly 'POST /v1/mcp/servers/adopt': RouteHandler;
} {
  const { kernel, folders, documents } = deps;
  const definition = MCP_CONFIG as ConfigCollectionDef<McpItem>;
  const items = (): ReadonlyMap<string, McpItem> => kernel.config.collection(definition);
  const waiting = (name: string): readonly string[] | undefined => {
    const status = kernel.config.fileState(MCP_CONFIG, name);
    return status.state === 'held' ? status.sentences : undefined;
  };
  const approvals = new StateMcpCatalogStore(kernel.state);
  const orgs = new ConfigTrustOrgs(kernel.config);
  const facts = gitRepoFacts(kernel.spawn, deps.realFolder);
  /** Every repository file's servers, each marked unless it was approved as it reads now; then the runtimes' own. */
  const found = async (): Promise<{ servers: AdoptFound[]; problems: string[] }> => {
    const servers: AdoptFound[] = [];
    const problems: string[] = [];
    const state = await approvals.read();
    const roots = [...new Set((await folders.list()).map(folder => folder.root))];
    for (const root of roots) {
      const read = await readRepoServers(documents, { root, name: repoLabel(root) });
      problems.push(...read.problems.map(problem => `${problem.source}: ${problem.message}`));
      if (read.servers.length === 0) continue;
      const identity = repoIdentity(await facts(root.replace(/\/+$/u, '')));
      const covers = coversOf(state.grants, identity, orgs.effective());
      for (const server of read.servers) {
        const trusted = serverCovered(
          covers,
          server.declaration.name,
          server.digest,
          (await deps.catalog.placeOnly(root, server.declaration)) ? identity : undefined,
        );
        servers.push({
          from: 'repo',
          name: server.declaration.name,
          file: server.file,
          repo: server.repo.name,
          declaration: server.declaration,
          ...(trusted ? {} : { untrusted: true as const }),
        });
      }
    }
    const host = await hostServers(deps.hostMcp.current());
    servers.push(...host.servers);
    problems.push(...host.problems);
    // A runtime that carries the host's own entry is the same row, not a second one.
    const held = new Set(host.servers.map(server => written(server.declaration)));
    for (const server of await deps.inventory.servers()) {
      if ((server.scope !== 'user' && server.scope !== 'local') || server.declaration === null) continue;
      if (held.has(written(server.declaration))) continue;
      servers.push({
        from: 'ferret',
        name: server.declaration.name,
        file: server.source ?? server.harness,
        declaration: server.declaration,
      });
    }
    return { servers, problems };
  };

  const service = new McpAdoptService({
    key: rowKey,
    found,
    items,
    redact: maskedText(kernel.redaction),
    profiles: async () =>
      ((await deps.runtimes.current()?.profiles()) ?? []).map(profile => ({
        name: profile.name,
        layers: profile.layers,
        etag: profile.etag,
      })),
    layer: async (profile, layer, governance) => {
      // A profile was listed, so Runtimes answered a moment ago.
      const runtimes = deps.runtimes.current() as Pick<RuntimesApi, 'changeProfileLayers'>;
      await addLayer(runtimes, profile, layer, governance);
    },
    write: async (name, patch, create) =>
      await kernel.config.writeAsCaller(MCP_CONFIG, name, { patch }, create ? { ifMatch: 'absent' } : undefined),
    waiting,
    remove: async (name, etag) => (await kernel.config.remove(MCP_CONFIG, name, { ifMatch: etag })).kind === 'written',
    secrets: secretsOf(deps.vault),
    exists: async path => {
      const at = await kernel.paths.checkDirectory(path);
      return at.ok || at.error.present === true;
    },
    probe: new HttpChallengeProbe({
      http: new FetchMcpOAuthHttp(kernel.fetch),
      permit: url => deps.reach.permit(url),
      after: (delayMs, fn) => kernel.clock.after(milliseconds(delayMs), fn),
    }),
  });

  return {
    'GET /v1/mcp/servers/adopt': async () => await reply(async () => McpAdoptListSchema.parse(await service.list())),
    'POST /v1/mcp/servers/adopt': async call => {
      const request = await parseBody(call.request, McpAdoptRequestSchema);
      return await reply(async () => {
        const adopted = McpAdoptedSchema.parse(await service.adopt(request, call.governance));
        if (!adopted.unchanged && adopted.held.length === 0)
          kernel.events.publish(McpServerAdded, {
            name: adopted.name,
            scope: adopted.layer === 'global' ? 'machine' : 'login',
          });
        return adopted;
      });
    },
  };
}
