/**
 * The merged catalog of one ferret: its machine servers (global, personal) and the servers every repository of its project
 * declares, merged by `./merge.ts`, with the person's approvals and on/off switches applied (`state/mcp/catalog.json`).
 * One answer for the three readers: the LAUNCH (what to write for the harness), the INVENTORY (the rows a person sees) and
 * the two acts (approve a repository server, switch a row).
 */
import { LaunchPartsRefusal } from '@ferretry/core-ferrets/contract';
import {
  type McpApproval,
  type McpInventoryProblem,
  type McpItem,
  type McpSwitched,
  type McpSwitches,
  type McpCatalogStateFile,
  type McpSignInTarget,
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
import { type CodexDirectory, type CodexName, type RepoServer, readRepoServers } from './repo-servers.ts';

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
}

/** One repository server a launch writes: under the name the ferret sees, with the sign-in subject it would be filed under. */
interface LiveRepoServer {
  readonly name: string;
  readonly server: RepoServer;
  /** The sign-in subject of a server reached at an address (`mcpFolderSubject`); `undefined` for a command. */
  readonly subject?: string;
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

const trustKey = (root: string, name: string): string => `${root.replace(/\/+$/u, '')}\n${name}`;

/** An item as a declaration a check can reach (an item that signs in keeps no header: the Vault presents the token). */
function declarationOf(name: string, item: McpItem): McpDeclaration {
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
    const candidates = machineCandidates(this.deps.items(), layered, subject);
    const ferretOff = state.ferrets[subject.id] ?? {};
    const projectOff = state.projects[folder.project] ?? {};
    const codexNames = reads.flatMap(read => read.codexNames);
    const entries = mergeCatalog({
      ...candidates,
      ...(this.deps.mcpFormat(subject.harness) === 'toml' ? { codex: loadedCodexNames(codexNames) } : {}),
      repo: reads.flatMap(read => read.servers),
      approved: server => state.trust[trustKey(server.repo.root, server.declaration.name)] === server.digest,
      off: key => (ferretOff[key] ?? projectOff[key]) === false,
    });
    return {
      entries,
      problems: reads.flatMap(read => read.problems),
      folder,
      codexNames,
      state,
      refusals: [
        ...refusals,
        ...(this.deps.mcpFormat(subject.harness) === 'toml' ? reads.flatMap(read => read.refusals) : []),
      ],
    };
  }

  /** What a launch carries: the machine items that run and the repository servers that run, each under its final name. */
  async live(subject: McpCatalogSubject): Promise<LiveCatalog> {
    const { entries, codexNames, refusals } = await this.#resolve(subject);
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
        repo.push({ name: entry.name, server, ...(subjectName === undefined ? {} : { subject: subjectName }) });
      }
    }
    return { items, repo, blocked: [...blocked.values()] };
  }

  /** Every entry as an inventory row, hidden and switched-off ones included (the person sees why they do not run). */
  async servers(
    subject: McpCatalogSubject,
    harness: ResolvedMcpServer['harness'],
  ): Promise<{ readonly servers: readonly ResolvedMcpServer[]; readonly problems: readonly McpInventoryProblem[] }> {
    const { entries, problems: read, refusals, folder, state } = await this.#resolve(subject);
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
        ...(entry.state === 'hidden' ? { hidden: entry.reason ?? '' } : {}),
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
        catalog,
      });
    }
    return { servers: rows, problems };
  }

  /** Approves one repository server exactly as it reads now (`digest`): a definition that differs asks again. */
  async approve(root: string, name: string, digest: string): Promise<{ readonly changed: boolean }> {
    return await this.#write<{ readonly changed: boolean }>(file => {
      const key = trustKey(root, name);
      if (file.trust[key] === digest) return { result: { changed: false } };
      return { file: { ...file, trust: { ...file.trust, [key]: digest } }, result: { changed: true } };
    });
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
