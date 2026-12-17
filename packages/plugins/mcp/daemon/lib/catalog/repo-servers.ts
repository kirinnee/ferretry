/**
 * The MCP servers a repository declares itself — Claude's `.mcp.json` and Codex's `.codex/config.toml` `[mcp_servers]` —
 * read, never edited (docs/mcp-scopes.md › The merged catalog).
 *
 * A repository file is somebody else's text, so two things are refused here and said in words: an entry whose value names
 * a `${secret:NAME}` (a repository may not reach into this machine's Vault; the approved command would get the value),
 * and an entry Codex marks `enabled = false` (it asked not to run).
 */
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import type { McpInventoryProblem } from '../../../contract/index.ts';
import { claudeServers, codexServers, type McpDeclaration } from '../inventory/declarations.ts';
import { McpDocumentUnreadable, type McpHarnessDocuments } from '../inventory/service.ts';
import { definitionDigest } from './digest.ts';
import type { CatalogRepo } from './repos.ts';

/** One server a repository declares. */
export interface RepoServer {
  readonly repo: CatalogRepo;
  /** The file it was read from, as an absolute path. */
  readonly file: string;
  /** Whose format that file is. */
  readonly format: 'json' | 'toml';
  readonly declaration: McpDeclaration;
  /** SHA-256 of the whole definition: what an approval is keyed to. */
  readonly digest: string;
}

export interface RepoServersRead {
  readonly servers: readonly RepoServer[];
  readonly problems: readonly McpInventoryProblem[];
}

/** Every string a definition holds, wherever it sits. */
const texts = (value: unknown): readonly string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(texts)
      : typeof value === 'object' && value !== null
        ? Object.values(value).flatMap(texts)
        : [];

export async function readRepoServers(documents: McpHarnessDocuments, repo: CatalogRepo): Promise<RepoServersRead> {
  const servers: RepoServer[] = [];
  const problems: McpInventoryProblem[] = [];
  const base = repo.root.replace(/\/+$/u, '');
  for (const [name, format, read] of [
    ['.mcp.json', 'json', (document: unknown) => claudeServers(document)],
    ['.codex/config.toml', 'toml', (document: unknown) => codexServers(document)],
  ] as const) {
    const file = `${base}/${name}`;
    let document: unknown;
    try {
      document = await documents.read(file, format);
    } catch (error) {
      if (!(error instanceof McpDocumentUnreadable)) throw error;
      problems.push({ source: file, message: error.message });
      continue;
    }
    const found = read(document);
    for (const message of found.problems) problems.push({ source: file, message });
    for (const declaration of found.servers) {
      if (declaration.disabled === true) continue;
      if (texts(declaration).some(text => secretReferencesIn(text).length > 0)) {
        problems.push({
          source: file,
          message: `“${declaration.name}” names a stored secret, which a repository file may not do, so it is not offered.`,
        });
        continue;
      }
      servers.push({ repo, file, format, declaration, digest: definitionDigest(declaration) });
    }
  }
  return { servers, problems };
}
