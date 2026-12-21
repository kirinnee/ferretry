/**
 * The merged catalog of one ferret: its machine servers (global, personal) and the servers every repository of its project
 * declares, merged by `./merge.ts`, with the person's approvals and on/off switches applied (`state/mcp/catalog.json`).
 * One answer for the three readers: the LAUNCH (what to write for the harness), the INVENTORY (the rows a person sees) and
 * the two acts (approve a repository server, switch a row).
 */
import type { McpScreenBinding } from '../../../contract/screens.ts';
import { machineScreenBinding, repoScreenBinding } from '../../features/screens/identity.ts';
import { isRecordedHarnessKey, LaunchPartsRefusal } from '@ferretry/core-ferrets/contract';
import type {
  McpApproval,
  McpApproveTrust,
  McpGrant,
  McpInventoryProblem,
  McpRepoIdentity,
  McpTrustItem,
  McpTrustList,
  McpTrustScope,
  McpItem,
  McpSwitched,
  McpSwitches,
  McpCatalogStateFile,
  McpSignInTarget,
} from '../../../contract/index.ts';
import { isSseAddress, type McpDeclaration } from '../inventory/declarations.ts';
import { type McpInventoryFolder, type McpProjectFolders, mcpFolderSubject } from '../inventory/folders.ts';
import {
  McpInventoryRefusal,
  type McpCatalogRow,
  type McpHarnessDocuments,
  type ResolvedMcpServer,
} from '../inventory/service.ts';
import { type CatalogEntry, mergeCatalog } from './merge.ts';
import { type CatalogProject, catalogRepos, codexChain } from './repos.ts';
import { isPlaceOnly, repoPlaces } from './repo-files.ts';
import { githubOwner, type RepoFacts, repoIdentity } from './repo-identity.ts';
import {
  type Cover,
  approveInto,
  coversOf,
  idOfGrant,
  orgGrantId,
  scopesFor,
  serverCovered,
  TrustRefusal,
} from './trust.ts';
import type { McpTrustOrgs } from './trust-orgs.ts';
import { type CodexDirectory, type CodexName, type RepoServer, readRepoServers } from './repo-servers.ts';

const SSE_LEFT_OUT_REASON = 'left out: this harness cannot renew an /sse sign-in';

/** Where the person's decisions are kept (`state/mcp/catalog.json`). */
export interface McpCatalogStore {
  read(): Promise<McpCatalogStateFile>;
  write(file: McpCatalogStateFile): Promise<void>;
}

/** What of a ferret decides its catalog: where it works, which harness, which runtime it spends. */
export interface McpCatalogSubject {
  readonly id: string;
  readonly harness: string;
  readonly folder: string;
  readonly runtime?: string | undefined;
}

export interface McpCatalogDeps {
  /** Which project a folder is in: the one answer the inventory and the sign-in list read. */
  readonly folders: McpProjectFolders;
  /** The registered project whose folder is `root`, with the repositories it holds, or `undefined`. */
  project(root: string): Promise<CatalogProject | undefined>;
  readonly documents: McpHarnessDocuments;
  /** The document format a harness takes MCP servers in (`HarnessFacts.mcp.format`); `toml` is Codex's. */
  mcpFormat(harness: string): 'json' | 'toml' | undefined;
  readonly store: McpCatalogStore;
  /** Every `config/mcp/<name>.yaml` item. */
  items(): ReadonlyMap<string, McpItem>;
  /** The item names the runtime's profile stack carries. */
  layered(runtime: string | undefined): Promise<ReadonlySet<string>>;
  readonly ferrets: { get(ferretId: string): Promise<McpCatalogSubject | undefined> };
  /**
   * A folder's physical path (links resolved), which is the folder Codex works in and keys its trust by. Optional: without it
   * the folder is taken as it is.
   */
  physical?(folder: string): Promise<string>;
  /** What git says about a repository's top folder (its common directory, origin and branch). */
  facts(root: string): Promise<RepoFacts>;
  /** The organization allowlist (`config/mcp-trust.yaml`). */
  readonly orgs: McpTrustOrgs;
  /** The time, as an ISO instant. */
  now(): string;
}

/** What a person chose at the tap: how wide, and whether servers added later ride. Both left out: the scope that already covers the repository. */
export interface McpTrustChoice {
  readonly scope?: McpTrustScope | undefined;
  readonly rides?: boolean | undefined;
}

/** One repository server a launch writes: under the name the ferret sees, with the sign-in subject it would be filed under. */
interface LiveRepoServer {
  readonly screenIdentity?: McpScreenBinding;
  readonly name: string;
  readonly server: RepoServer;
  /** The sign-in subject of a server reached at an address (`mcpFolderSubject`); `undefined` for a command. */
  readonly subject?: string;
  /** Whether the server rides, so it is started in the neutral folder (never the checkout); a place-only one is started as before. */
  readonly neutral: boolean;
  /** Every folder this repository may be reached at (`repoPlaces`): what the neutral PATH leaves out. */
  readonly places: readonly string[];
}

/** What a launch carries from the catalog. */
export interface LiveCatalog {
  /** The machine items that run, by name. */
  readonly items: ReadonlyMap<string, McpItem>;
  readonly repo: readonly LiveRepoServer[];
  /**
   * Every name a repository's `.codex/config.toml` declares that the catalog does not carry live under that name (not
   * approved, refused, a problem, switched off, hidden, or prefixed): Codex reads that file from the folder it works in and
   * has no switch to stop it, so the launch writes each as a server turned off, at the top layer.
   */
  readonly blocked: readonly CodexName[];
}

interface Resolved {
  readonly entries: readonly CatalogEntry[];
  readonly problems: readonly McpInventoryProblem[];
  readonly folder: McpInventoryFolder;
  readonly codexNames: readonly CodexName[];
  readonly state: McpCatalogStateFile;
  /** Why a Codex launch must not start (see `RepoServersRead.refusals`); empty for every other harness. */
  readonly refusals: readonly string[];
  /** The folders each repository of a declared server may be reached at, by the repository's root. */
  readonly places: ReadonlyMap<string, readonly string[]>;
  readonly identities: ReadonlyMap<string, McpRepoIdentity>;
}

/** The machine items a ferret may be given, by layer: `everywhere` ones are global, the profile's are personal. */
export function machineCandidates(
  items: ReadonlyMap<string, McpItem>,
  layered: ReadonlySet<string>,
  subject: Pick<McpCatalogSubject, 'harness' | 'runtime'>,
): { readonly global: ReadonlyMap<string, McpItem>; readonly personal: ReadonlyMap<string, McpItem> } {
  const global = new Map<string, McpItem>();
  const personal = new Map<string, McpItem>();
  for (const [name, item] of items) {
    if (item.harness !== undefined && item.harness !== subject.harness) continue;
    // A launch with no runtime carries no `everywhere` item (as before).
    if (subject.runtime !== undefined && item.everywhere === true) global.set(name, item);
    else if (layered.has(name)) personal.set(name, item);
  }
  return { global, personal };
}

/**
 * The names Codex loads from a repository file for this ferret, each with the one file that declares it (`null` when several
 * files do: Codex merges them key by key, so no one declaration is what it would start).
 */
function loadedCodexNames(names: readonly CodexName[]): ReadonlyMap<string, string | null> {
  const owners = new Map<string, string | null>();
  for (const declared of names) {
    if (!declared.loaded) continue;
    const owner = owners.get(declared.name);
    owners.set(declared.name, owner === undefined ? declared.file : null);
  }
  return owners;
}

/** An item as a declaration a check can reach (an item that signs in keeps no header: the Vault presents the token). */
export function declarationOf(name: string, item: McpItem): McpDeclaration {
  if (item.url !== undefined)
    return { name, transport: isSseAddress(item.url) ? 'sse' : 'http', url: item.url, headers: {} };
  return { name, transport: 'stdio', command: item.command ?? '', args: item.args ?? [], env: item.env ?? {} };
}

export class McpCatalog {
  /** Writes are one at a time: each reads the document, changes one key and writes it back. */
  #writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: McpCatalogDeps) {}

  async #resolve(subject: McpCatalogSubject): Promise<Resolved> {
    const [folder, layered, state] = await Promise.all([
      this.deps.folders.forCwd(subject.folder),
      this.deps.layered(subject.runtime),
      this.deps.store.read(),
    ]);
    const project = await this.deps.project(folder.project);
    const repos = catalogRepos(folder.root, project);
    // Codex loads `.codex/config.toml` from every directory between a repository's top and the ferret's own folder, so those
    // are read too (an earlier repository claims a directory both reach).
    const claimed = new Set<string>();
    const directories = repos.map((repo): readonly CodexDirectory[] => {
      const chain = codexChain(repo.root, subject.folder);
      const own = [repo.root.replace(/\/+$/u, ''), ...chain];
      const found = [...new Set(own)].filter(dir => !claimed.has(dir));
      for (const dir of found) claimed.add(dir);
      return found.map(dir => ({ dir, loaded: chain.includes(dir) }));
    });
    const refusals: string[] = [];
    if (this.deps.mcpFormat(subject.harness) === 'toml' && this.deps.physical !== undefined) {
      // A folder whose real path cannot be found is never taken as the folder as named: Codex works in the real one.
      const real = await this.deps.physical(subject.folder).catch(() => undefined);
      if (real === undefined)
        refusals.push(
          `Ferretry could not find the real folder of ${subject.folder} (Codex works in the real folder and Ferretry cannot tell which repository files it loads there), so Codex was not started.`,
        );
      else if (real.replace(/\/+$/u, '') !== subject.folder.replace(/\/+$/u, ''))
        refusals.push(
          `The ferret's folder ${subject.folder} is reached through a link (it is ${real}): Codex works in the real folder and Ferretry cannot tell which repository files it loads there, so Codex was not started. Open the ferret in ${real}.`,
        );
    }
    const reads = await Promise.all(
      repos.map((repo, at) => readRepoServers(this.deps.documents, repo, directories[at] ?? [])),
    );
    // What covers each repository that declares a server: its identity (git's common directory, origin, branch) against the
    // approvals and the organization allowlist.
    const serverRoots = [...new Set(reads.flatMap(read => read.servers.map(server => server.repo.root)))];
    const orgs = serverRoots.length === 0 ? [] : this.deps.orgs.effective();
    const covers = new Map<string, readonly Cover[]>();
    const identities = new Map<string, McpRepoIdentity>();
    const places = new Map<string, readonly string[]>();
    for (const root of serverRoots) {
      const identity = await this.#identity(root);
      identities.set(root, identity);
      places.set(
        root,
        repoPlaces(
          repos.map(repo => repo.root),
          identity,
        ),
      );
      covers.set(root, coversOf(state.grants, identity, orgs));
    }
    const candidates = machineCandidates(this.deps.items(), layered, subject);
    const ferretOff = state.ferrets[subject.id] ?? {};
    const projectOff = state.projects[folder.project] ?? {};
    const codexNames = reads.flatMap(read => read.codexNames);
    const entries = mergeCatalog({
      ...candidates,
      ...(this.deps.mcpFormat(subject.harness) === 'toml' ? { codex: loadedCodexNames(codexNames) } : {}),
      repo: reads.flatMap(read => read.servers),
      // A server that runs a file of the repository is held to the place it was approved in (docs/mcp-scopes.md).
      approved: server =>
        serverCovered(
          covers.get(server.repo.root) ?? [],
          server.declaration.name,
          server.digest,
          isPlaceOnly(server.declaration, places.get(server.repo.root) ?? [])
            ? identities.get(server.repo.root)
            : undefined,
        ),
      off: key => (ferretOff[key] ?? projectOff[key]) === false,
    });
    return {
      entries: entries.map(entry => {
        const declaration = entry.repoServer?.declaration;
        const url = entry.item?.url ?? (declaration?.transport === 'stdio' ? undefined : declaration?.url);
        return !(isRecordedHarnessKey(subject.harness) && this.deps.mcpFormat(subject.harness) === 'json') &&
          (declaration?.transport === 'sse' || (url !== undefined && isSseAddress(url)))
          ? { ...entry, state: entry.state === 'live' ? 'hidden' : entry.state, reason: SSE_LEFT_OUT_REASON }
          : entry;
      }),
      problems: reads.flatMap(read => read.problems),
      folder,
      codexNames,
      state,
      places,
      identities,
      refusals: [
        ...refusals,
        ...(this.deps.mcpFormat(subject.harness) === 'toml' ? reads.flatMap(read => read.refusals) : []),
      ],
    };
  }

  /** What a launch carries: the machine items that run and the repository servers that run, each under its final name. */
  async live(subject: McpCatalogSubject): Promise<LiveCatalog> {
    const { entries, codexNames, refusals, places, identities } = await this.#resolve(subject);
    // A refusal the catalog makes is a `LaunchPartsRefusal`: Ferrets refuses the launch with this sentence (the launch source is required).
    if (refusals.length > 0) throw new LaunchPartsRefusal(refusals.join(' '));
    const items = new Map<string, McpItem>();
    const repo: LiveRepoServer[] = [];
    const carried = new Set(entries.filter(entry => entry.state === 'live').map(entry => entry.name));
    const blocked = new Map<string, CodexName>();
    for (const declared of codexNames)
      if (!carried.has(declared.name)) {
        const earlier = blocked.get(declared.name);
        blocked.set(
          declared.name,
          earlier === undefined ? declared : { ...declared, remote: declared.remote || earlier.remote },
        );
      }
    for (const entry of entries) {
      if (entry.state !== 'live') continue;
      if (entry.item !== undefined) items.set(entry.name, entry.item);
      else if (entry.repoServer !== undefined) {
        const server = entry.repoServer;
        const subjectName =
          server.declaration.transport === 'stdio'
            ? undefined
            : mcpFolderSubject(await this.deps.folders.forCwd(server.repo.root), server.declaration.name);
        const own = places.get(server.repo.root) ?? [];
        repo.push({
          name: entry.name,
          screenIdentity: repoScreenBinding(
            (identities.get(server.repo.root) as McpRepoIdentity).key,
            server.declaration.name,
            server.digest,
          ),
          server,
          neutral: server.declaration.transport === 'stdio' && !isPlaceOnly(server.declaration, own),
          places: own,
          ...(subjectName === undefined ? {} : { subject: subjectName }),
        });
      }
    }
    return { items, repo, blocked: [...blocked.values()] };
  }

  /** Every entry as an inventory row, hidden and switched-off ones included (the person sees why they do not run). */
  async servers(
    subject: McpCatalogSubject,
    harness: ResolvedMcpServer['harness'],
  ): Promise<{ readonly servers: readonly ResolvedMcpServer[]; readonly problems: readonly McpInventoryProblem[] }> {
    const { entries, problems: read, refusals, folder, state, places, identities } = await this.#resolve(subject);
    // A refusal a file's own problem already says is said once.
    const said = new Set(read.map(problem => problem.message));
    const problems = [
      ...read,
      ...refusals.filter(message => !said.has(message)).map(message => ({ source: subject.folder, message })),
    ];
    const ferretOff = state.ferrets[subject.id] ?? {};
    const projectOff = state.projects[folder.project] ?? {};
    const rows: ResolvedMcpServer[] = [];
    for (const entry of entries) {
      const switches: McpSwitches = {
        ...(ferretOff[entry.key] === undefined ? {} : { ferret: ferretOff[entry.key] as boolean }),
        ...(projectOff[entry.key] === undefined ? {} : { project: projectOff[entry.key] as boolean }),
      };
      const catalog: McpCatalogRow = {
        name: entry.name,
        key: entry.key,
        enabled: entry.state === 'live',
        switches,
        ...(entry.state === 'hidden' || entry.reason === SSE_LEFT_OUT_REASON ? { hidden: entry.reason ?? '' } : {}),
        ...(entry.repoServer === undefined ? {} : { digest: entry.repoServer.digest }),
      };
      const server = entry.repoServer;
      const approval: McpApproval | undefined =
        server === undefined ? undefined : entry.state === 'pending' ? 'pending' : 'approved';
      const remote = server?.declaration.transport !== undefined && server.declaration.transport !== 'stdio';
      const signIn: McpSignInTarget | undefined =
        server !== undefined && remote
          ? {
              subject: mcpFolderSubject(await this.deps.folders.forCwd(server.repo.root), server.declaration.name),
              required: false,
            }
          : entry.item?.auth === 'oauth'
            ? { subject: entry.declared, required: true }
            : undefined;
      rows.push({
        id: entry.id,
        origin: entry.origin,
        scope: server === undefined ? 'component' : 'project',
        harness,
        declaration: server?.declaration ?? declarationOf(entry.declared, entry.item as McpItem),
        ...(server === undefined
          ? {}
          : {
              source: server.file,
              project: { root: server.repo.root, name: server.repo.name },
              cwd: server.repo.root,
            }),
        runtimes:
          subject.runtime === undefined
            ? []
            : [{ runtime: subject.runtime, ...(approval === undefined ? {} : { approval }) }],
        ...(signIn === undefined ? {} : { signIn }),
        screenIdentity:
          server === undefined
            ? machineScreenBinding(entry.declared, entry.item as McpItem)
            : repoScreenBinding(
                (identities.get(server.repo.root) as McpRepoIdentity).key,
                server.declaration.name,
                server.digest,
              ),
        ...(server === undefined
          ? {}
          : {
              screenRepo: {
                name: entry.name,
                server,
                neutral:
                  server.declaration.transport === 'stdio' &&
                  !isPlaceOnly(server.declaration, places.get(server.repo.root) ?? [server.repo.root]),
                places: places.get(server.repo.root) ?? [server.repo.root],
              },
            }),
        catalog,
      });
    }
    return { servers: rows, problems };
  }

  async repositoryKey(root: string): Promise<string> {
    return (await this.#identity(root)).key;
  }

  /** The same places a launch excludes from its neutral PATH, without reading the definition again. */
  async screenPlaces(root: string): Promise<readonly string[]> {
    const folder = await this.deps.folders.forCwd(root);
    const repos = catalogRepos(folder.root, await this.deps.project(folder.project));
    return repoPlaces(
      repos.map(repo => repo.root),
      await this.#identity(root),
    );
  }

  async #identity(root: string): Promise<McpRepoIdentity> {
    return repoIdentity(await this.deps.facts(root.replace(/\/+$/u, '')));
  }

  /** Whether this server of the repository at `root` is place-only (`isPlaceOnly`, with every folder the repository may be reached at). */
  async placeOnly(root: string, declaration: McpDeclaration): Promise<boolean> {
    const project = await this.deps.folders.forCwd(root);
    const repos = catalogRepos(project.root, await this.deps.project(project.project));
    return isPlaceOnly(
      declaration,
      repoPlaces(
        repos.map(repo => repo.root),
        await this.#identity(root),
      ),
    );
  }

  /** What the tap shows for a repository: which repository it is, what already covers it, and the scopes it may pick. */
  async trustContext(root: string, placeOnly = false, neutral = false): Promise<McpApproveTrust> {
    const identity = await this.#identity(root);
    const state = await this.deps.store.read();
    const covered = coversOf(state.grants, identity, this.deps.orgs.effective())[0];
    const org = githubOwner(identity.origin);
    return {
      ...(identity.origin === undefined ? {} : { origin: identity.origin }),
      ...(identity.branch === undefined ? {} : { branch: identity.branch }),
      ...(org === undefined ? {} : { org }),
      ...(covered === undefined ? {} : { covered: covered.scope }),
      scopes: scopesFor(identity),
      defaultScope: 'repo',
      defaultRides: true,
      ...(placeOnly ? { placeOnly: true as const } : {}),
      ...(neutral ? { neutral: true as const } : {}),
    };
  }

  /**
   * Approves one repository server exactly as it reads now (`digest`) into a scope of trust. A server that was added to the
   * repository or changed since asks the same way: the approval is of one digest. With no scope chosen, it goes into the
   * widest scope that already covers the repository; with none covering, a scope must be chosen.
   */
  async approve(
    root: string,
    name: string,
    digest: string,
    choice: McpTrustChoice = {},
    placeOnly = false,
  ): Promise<{ readonly changed: boolean; readonly scope: McpTrustScope; readonly orgHeld?: boolean }> {
    const identity = await this.#identity(root);
    const orgs = this.deps.orgs.effective();
    const done = await this.#write<{ changed: boolean; scope: McpTrustScope; org?: string; listed: boolean }>(file => {
      const cover = coversOf(file.grants, identity, orgs)[0];
      const scope = choice.scope ?? cover?.scope;
      if (scope === undefined)
        throw new McpInventoryRefusal(409, 'mcp_trust_scope', 'Pick how far to trust this repository, then approve.');
      const org = githubOwner(identity.origin)?.toLowerCase();
      const listed = orgs.some(entry => entry.toLowerCase() === org);
      try {
        const next = approveInto(file.grants, {
          identity,
          scope,
          ...(org === undefined ? {} : { org }),
          rides: choice.rides ?? (cover?.scope === scope ? cover.rides : true),
          name,
          digest,
          placeOnly,
          at: this.deps.now(),
        });
        return {
          ...(next.changed ? { file: { ...file, grants: next.grants } } : {}),
          result: { changed: next.changed, scope, ...(org === undefined ? {} : { org }), listed },
        };
      } catch (error) {
        throw error instanceof TrustRefusal ? new McpInventoryRefusal(409, error.code, error.message) : error;
      }
    });
    // The organization goes into the allowlist after the grant is written: until the owner confirms the addition the grant
    // counts for nothing.
    if (done.scope !== 'org' || done.org === undefined || done.listed)
      return { changed: done.changed, scope: done.scope };
    const added = await this.deps.orgs.add(done.org);
    return { changed: true, scope: done.scope, ...(added === 'held' ? { orgHeld: true } : {}) };
  }

  /** Every approval, as the Settings list shows it. */
  async trust(): Promise<McpTrustList> {
    const state = await this.deps.store.read();
    const orgs = this.deps.orgs.effective();
    const items: McpTrustItem[] = [];
    for (const [id, grant] of Object.entries(state.grants)) {
      const org: McpTrustItem['org'] =
        grant.scope !== 'org'
          ? undefined
          : orgs.some(entry => entry.toLowerCase() === grant.org)
            ? 'active'
            : this.deps.orgs.held(grant.org)
              ? 'waiting'
              : 'absent';
      const rides = grant.scope === 'org' ? true : grant.rides;
      items.push({
        id,
        scope: grant.scope,
        label: grant.scope === 'org' ? grant.org : (grant.via.origin ?? grant.via.common),
        ...(grant.scope === 'branch' ? { branch: grant.branch } : {}),
        ...(rides || grant.via.branch === undefined ? {} : { where: grant.via.branch }),
        servers: [...new Set([...Object.keys(grant.servers), ...placedNames(grant)])].sort(),
        ...(placedNames(grant).length === 0 ? {} : { placeOnly: [...new Set(placedNames(grant))].sort() }),
        rides,
        at: grant.at,
        ...(org === undefined ? {} : { org }),
        narrow: narrowing(grant),
      });
    }
    // An organization somebody listed by hand has no approval of its own yet: the first server approved in it makes one.
    for (const entry of orgs) {
      const id = orgGrantId(entry);
      if (state.grants[id] === undefined)
        items.push({ id, scope: 'org', label: entry, servers: [], rides: true, org: 'active', narrow: [] });
    }
    return { items: items.sort((a, b) => a.label.localeCompare(b.label) || a.scope.localeCompare(b.scope)) };
  }

  /** Takes one approval back: what it covered asks again. */
  async revoke(id: string): Promise<{ readonly changed: boolean }> {
    const state = await this.deps.store.read();
    const grant = state.grants[id];
    const listed = this.deps.orgs.effective().find(entry => orgGrantId(entry) === id);
    if (grant === undefined && listed === undefined)
      throw new McpInventoryRefusal(404, 'mcp_trust_unknown', 'That approval is gone already. Read the list again.');
    if (grant !== undefined)
      await this.#write(file => {
        const { [id]: _gone, ...rest } = file.grants;
        return { file: { ...file, grants: rest }, result: undefined };
      });
    const org = grant?.scope === 'org' ? grant.org : listed;
    if (org !== undefined) await this.deps.orgs.remove(org);
    return { changed: true };
  }

  /**
   * Narrows one approval: an organization to the repository it was made in, either to the branch it was made on, or a
   * repository or branch to "only where I approved it" (the approved digests stop riding to other branches and worktrees).
   * Only ever a tightening, so it applies at once.
   */
  async narrow(id: string, to: 'repo' | 'branch' | 'exact'): Promise<{ readonly changed: boolean }> {
    const grant = (await this.deps.store.read()).grants[id];
    if (grant === undefined)
      throw new McpInventoryRefusal(
        404,
        'mcp_trust_unknown',
        'That approval is gone already, or it has no approved server to narrow. Read the list again.',
      );
    if (!narrowing(grant).includes(to))
      throw new McpInventoryRefusal(409, 'mcp_trust_cannot_narrow', 'That approval cannot be narrowed that way.');
    const via = grant.via;
    const rides = grant.scope === 'org' ? true : grant.rides;
    const body = {
      via,
      servers: grant.servers,
      ...(grant.placed === undefined ? {} : { placed: grant.placed }),
      at: grant.at,
    };
    const narrower: McpGrant =
      to === 'repo'
        ? { scope: 'repo', repo: via.key, rides, ...body }
        : to === 'branch'
          ? { scope: 'branch', repo: via.key, branch: via.branch as string, rides, ...body }
          : ({ ...grant, rides: false } as McpGrant);
    await this.#write(file => {
      const { [id]: _gone, ...rest } = file.grants;
      const into = idOfGrant(narrower);
      return { file: { ...file, grants: { ...rest, [into]: mergeGrants(rest[into], narrower) } }, result: undefined };
    });
    if (grant.scope === 'org') await this.deps.orgs.remove(grant.org);
    return { changed: true };
  }

  /** Sets (`on` true or false) or clears (`null`) one switch of one row. */
  async switch(ferretId: string, id: string, scope: 'ferret' | 'project', on: boolean | null): Promise<McpSwitched> {
    const subject = await this.deps.ferrets.get(ferretId);
    if (subject === undefined) throw new McpInventoryRefusal(404, 'not-found', `no ferret ${ferretId}`);
    const { entries, folder } = await this.#resolve(subject);
    const entry = entries.find(candidate => candidate.id === id);
    if (entry === undefined)
      throw new McpInventoryRefusal(
        404,
        'mcp_server_unknown',
        'That server is no longer declared here. Read the list again.',
      );
    const table = scope === 'ferret' ? 'ferrets' : 'projects';
    const owner = scope === 'ferret' ? ferretId : folder.project;
    await this.#write(current => {
      const own = { ...current[table][owner] };
      if (on === null) delete own[entry.key];
      else own[entry.key] = on;
      const next = { ...current[table] };
      if (Object.keys(own).length === 0) delete next[owner];
      else next[owner] = own;
      return { file: { ...current, [table]: next }, result: undefined };
    });
    const file = await this.deps.store.read();
    const ferretValue = file.ferrets[ferretId]?.[entry.key];
    const projectValue = file.projects[folder.project]?.[entry.key];
    return {
      name: entry.name,
      switches: {
        ...(ferretValue === undefined ? {} : { ferret: ferretValue }),
        ...(projectValue === undefined ? {} : { project: projectValue }),
      },
      enabled: (ferretValue ?? projectValue) !== false,
    };
  }

  /** The catalog's one write queue, for the repository-files approval (`lib/repo-files`), which keeps its own keys in the same document. */
  async update<T>(change: (file: McpCatalogStateFile) => { file?: McpCatalogStateFile; result: T }): Promise<T> {
    return await this.#write(change);
  }

  /** Reads the document, lets `change` answer the new one (none: nothing to write) and writes it. */
  async #write<T>(change: (file: McpCatalogStateFile) => { file?: McpCatalogStateFile; result: T }): Promise<T> {
    const run = async (): Promise<T> => {
      const { file, result } = change(await this.deps.store.read());
      if (file !== undefined) await this.deps.store.write(file);
      return result;
    };
    const next = this.#writes.then(run, run);
    this.#writes = next.catch(() => undefined);
    return await next;
  }
}

/** What an approval can be narrowed to: the repository it was made in (an organization), the branch it was made on, or only where it was approved. */
function narrowing(grant: McpGrant): McpTrustItem['narrow'] {
  return [
    ...(grant.scope === 'org' ? (['repo'] as const) : []),
    ...(grant.scope !== 'branch' && grant.via.branch !== undefined ? (['branch'] as const) : []),
    ...(grant.scope !== 'org' && grant.rides ? (['exact'] as const) : []),
  ];
}

/** The names of the servers a grant holds only for the place each was approved at. */
const placedNames = (grant: McpGrant): readonly string[] =>
  Object.keys(grant.placed ?? {}).map(key => key.slice(key.indexOf(':') + 1));

/** The digests two maps agree on; a name they hold at different digests is left out, so it asks again. */
const agreed = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): Record<string, string> => {
  const merged: Record<string, string> = { ...a };
  for (const [name, digest] of Object.entries(b)) {
    if (merged[name] === undefined) merged[name] = digest;
    else if (merged[name] !== digest) delete merged[name];
  }
  return merged;
};

/**
 * A grant put where another may already be (narrowing lands on the id of an approval that exists): the two are merged, never
 * one overwritten by the other. The earlier grant keeps where and when it was made.
 */
function mergeGrants(existing: McpGrant | undefined, incoming: McpGrant): McpGrant {
  if (existing === undefined) return incoming;
  const placed = agreed(existing.placed ?? {}, incoming.placed ?? {});
  return {
    ...incoming,
    via: existing.via,
    at: existing.at,
    servers: agreed(existing.servers, incoming.servers),
    ...(Object.keys(placed).length === 0 ? {} : { placed }),
  } as McpGrant;
}
