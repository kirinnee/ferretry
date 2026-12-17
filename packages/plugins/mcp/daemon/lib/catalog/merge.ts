/**
 * The merged catalog: one list of MCP servers a ferret gets, whichever harness it runs (docs/mcp-scopes.md › The merged
 * catalog; design: ferretry-registry.pages.dev/mcp and /use). Pure.
 *
 * THREE LAYERS, narrowest first: `repo` (committed in a repository of the ferret's project), `personal` (this machine, a
 * runtime's profile carries it) and `global` (this machine, every ferret).
 *
 * SAME NAME: repo > personal > global. RECOMMENDED PICK (the Registry lead's proposal, not yet ruled by the owner; built on
 * because it is the narrowest layer, the one the repository's authors tested). The loser stays listed as hidden, with the
 * reason ("hidden by repo: infra"). Two repositories of one project that name a DIFFERENT server the same keep both, each
 * prefixed by its repository (`infra-grafana`, `app-grafana`).
 *
 * SAME SERVER: one that starts the same command with the same arguments, or reaches the same address, is one entry
 * whatever it is called; the first (narrowest layer) is kept and the rest are listed as hidden ("same server as …").
 *
 * An entry that is switched off, or a repository server nobody approved yet, runs nothing and so hides nothing.
 */
import { sha256Hex, type McpItem, type McpOrigin } from '../../../contract/index.ts';
import type { McpDeclaration } from '../inventory/declarations.ts';
import type { RepoServer } from './repo-servers.ts';

export type CatalogLayer = McpOrigin['layer'];

/** Why a row does not run: switched off, waiting for approval, or hidden by another entry. */
type CatalogState = 'live' | 'off' | 'pending' | 'hidden';

export interface CatalogEntry {
  /** What the on/off switches are filed under: `global/<name>`, `personal/<name>` or `repo/<repository>/<name>`. */
  readonly key: string;
  /** The row's id (stable for one place and name). */
  readonly id: string;
  readonly layer: CatalogLayer;
  /** The name the ferret sees: the declared one, or `<repository>-<declared>` when two repositories name the same. */
  readonly name: string;
  readonly declared: string;
  readonly origin: McpOrigin;
  /** A machine entry: the item as configured. */
  readonly item?: McpItem;
  /** A repository entry: the server as its file declares it. */
  readonly repoServer?: RepoServer;
  readonly state: CatalogState;
  /** Said when the entry is off, waiting or hidden. */
  readonly reason?: string;
}

export interface CatalogInput {
  readonly global: ReadonlyMap<string, McpItem>;
  readonly personal: ReadonlyMap<string, McpItem>;
  readonly repo: readonly RepoServer[];
  /** Whether a repository server's definition, as it reads now, is approved. */
  approved(server: RepoServer): boolean;
  /** Whether the row with this switch key is switched off for this ferret (its own switch, else its project's). */
  off(key: string): boolean;
}

export const switchKey = (layer: CatalogLayer, repo: string | undefined, name: string): string =>
  layer === 'repo' ? `repo/${repo ?? ''}/${name}` : `${layer}/${name}`;

/** The address with no fragment and no trailing slash: two spellings of one address are one. */
function addressOf(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href.replace(/\/+$/u, '');
  } catch {
    return url;
  }
}

/** What makes two servers the same server: the address, or the command with its arguments. */
export const sameServerKey = (server: {
  readonly url?: string | undefined;
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
}): string =>
  server.url !== undefined
    ? `url:${addressOf(server.url)}`
    : `cmd:${[server.command ?? '', ...(server.args ?? [])].join('\u0000')}`;

const declarationKey = (declaration: McpDeclaration): string =>
  declaration.transport === 'stdio'
    ? sameServerKey({ command: declaration.command, args: declaration.args })
    : sameServerKey({ url: declaration.url });

/** How a row's origin reads next to a reason: `global`, `personal` or `repo: <name>`. */
export const originLabel = (origin: McpOrigin): string =>
  origin.layer === 'repo' ? `repo: ${origin.repo ?? ''}` : origin.layer;

interface Working {
  readonly key: string;
  readonly id: string;
  readonly layer: CatalogLayer;
  name: string;
  readonly declared: string;
  readonly origin: McpOrigin;
  readonly same: string;
  readonly item?: McpItem;
  readonly repoServer?: RepoServer;
  state: CatalogState;
  reason?: string;
}

const idOf = (key: string, root: string): string => sha256Hex(`catalog\n${key}\n${root}`).slice(0, 24);

export function mergeCatalog(input: CatalogInput): readonly CatalogEntry[] {
  const working: Working[] = [];
  // The repositories come in the project's own order (then each file's), and that order breaks a tie between them.
  for (const server of input.repo) {
    const declared = server.declaration.name;
    const key = switchKey('repo', server.repo.name, declared);
    working.push({
      key,
      id: idOf(key, server.repo.root),
      layer: 'repo',
      name: declared,
      declared,
      origin: { layer: 'repo', repo: server.repo.name },
      same: declarationKey(server.declaration),
      repoServer: server,
      state: 'live',
    });
  }
  for (const [layer, items] of [
    ['personal', input.personal],
    ['global', input.global],
  ] as const)
    for (const [name, item] of [...items].sort(([left], [right]) => left.localeCompare(right))) {
      const key = switchKey(layer, undefined, name);
      working.push({
        key,
        id: idOf(key, ''),
        layer,
        name,
        declared: name,
        origin: { layer },
        same: sameServerKey(item),
        item,
        state: 'live',
      });
    }

  const liveByName = new Map<string, Working>();
  const liveBySame = new Map<string, Working>();
  const hide = (entry: Working, reason: string): void => {
    entry.state = 'hidden';
    entry.reason = reason;
  };
  for (const entry of working) {
    if (input.off(entry.key)) {
      entry.state = 'off';
      entry.reason = 'switched off';
      continue;
    }
    if (entry.repoServer !== undefined && !input.approved(entry.repoServer)) {
      entry.state = 'pending';
      entry.reason = 'waiting for your approval';
      continue;
    }
    const twin = liveBySame.get(entry.same);
    if (twin !== undefined) {
      hide(entry, `same server as ${originLabel(twin.origin)}${twin.name === entry.name ? '' : ` (${twin.name})`}`);
      continue;
    }
    const holder = liveByName.get(entry.name);
    if (holder === undefined) {
      liveByName.set(entry.name, entry);
      liveBySame.set(entry.same, entry);
      continue;
    }
    if (holder.layer !== 'repo' || entry.layer !== 'repo') {
      hide(entry, `hidden by ${originLabel(holder.origin)}`);
      continue;
    }
    // Two repositories of the project name different servers the same: both stay, each prefixed by its repository.
    liveByName.delete(holder.name);
    holder.name = `${holder.origin.repo}-${holder.declared}`;
    liveByName.set(holder.name, holder);
    entry.name = `${entry.origin.repo}-${entry.declared}`;
    const taken = liveByName.get(entry.name);
    if (taken !== undefined) {
      hide(entry, `hidden by ${originLabel(taken.origin)}`);
      continue;
    }
    liveByName.set(entry.name, entry);
    liveBySame.set(entry.same, entry);
  }
  return working;
}
