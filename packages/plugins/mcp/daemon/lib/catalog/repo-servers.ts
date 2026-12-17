/**
 * The MCP servers a repository declares itself — Claude's `.mcp.json` and Codex's `.codex/config.toml` `[mcp_servers]` —
 * read, never edited (docs/mcp-scopes.md › The merged catalog).
 *
 * A repository file is somebody else's text, so two things are refused here and said in words: an entry whose value names
 * a `${secret:NAME}` (a repository may not reach into this machine's Vault; the approved command would get the value),
 * and an entry Codex marks `enabled = false` (it asked not to run), and one that reads a variable Ferretry opened for another
 * server's sign-in (`FY_MCP_*_TOKEN`, `FY_MCPENV_*`): approving it would hand it that server's token.
 *
 * Every name a repository's `.codex/config.toml` declares is also reported (`codexNames`), refused or not, because Codex
 * starts such a server by itself and the launch must turn off each one the catalog does not carry. Codex loads that file from
 * EVERY directory between the repository's top and the folder it works in, so the caller names which directories to read
 * (`codexDirectories`) and which of them Codex loads for this ferret (`loaded`).
 */
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import type { McpInventoryProblem } from '../../../contract/index.ts';
import { claudeServers, codexIsAddressTable, codexServers, type McpDeclaration } from '../inventory/declarations.ts';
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

/** One server of a repository's `.codex/config.toml`, whatever the catalog made of it. */
export interface CodexName {
  readonly name: string;
  /**
   * Whether its table reads as an address (any key only an address server takes; otherwise it is written as a command, which
   * is also what an unreadable table gets). The placeholder written over it must be of the same kind, or Codex refuses the
   * merged table.
   */
  readonly remote: boolean;
  /** The `.codex/config.toml` that declares it. */
  readonly file: string;
  /** Whether Codex loads that file for this ferret (its directory is between the repository's top and the ferret's folder). */
  readonly loaded: boolean;
}

/** One directory whose `.codex/config.toml` is read, and whether Codex loads it for the ferret. */
export interface CodexDirectory {
  readonly dir: string;
  readonly loaded: boolean;
}

export interface RepoServersRead {
  readonly servers: readonly RepoServer[];
  readonly problems: readonly McpInventoryProblem[];
  readonly codexNames: readonly CodexName[];
}

/** A variable Ferretry opened for a server's sign-in: another server's token. */
const FERRETRY_VARIABLE = /FY_MCP(?:ENV)?_[A-Z0-9_]+/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every string a definition holds, wherever it sits. */
const texts = (value: unknown): readonly string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(texts)
      : typeof value === 'object' && value !== null
        ? Object.values(value).flatMap(texts)
        : [];

export async function readRepoServers(
  documents: McpHarnessDocuments,
  repo: CatalogRepo,
  codexDirectories: readonly CodexDirectory[] = [{ dir: repo.root, loaded: true }],
): Promise<RepoServersRead> {
  const servers: RepoServer[] = [];
  const problems: McpInventoryProblem[] = [];
  const codexNames: CodexName[] = [];
  const base = repo.root.replace(/\/+$/u, '');
  const sources = [
    { file: `${base}/.mcp.json`, format: 'json' as const, loaded: false },
    ...codexDirectories.map(({ dir, loaded }) => ({
      file: `${dir.replace(/\/+$/u, '')}/.codex/config.toml`,
      format: 'toml' as const,
      loaded,
    })),
  ];
  for (const { file, format, loaded } of sources) {
    const read = format === 'json' ? claudeServers : codexServers;
    let document: unknown;
    try {
      document = await documents.read(file, format);
    } catch (error) {
      if (!(error instanceof McpDocumentUnreadable)) throw error;
      problems.push({ source: file, message: error.message });
      continue;
    }
    const found = read(document);
    const table = isRecord(document) ? document.mcp_servers : undefined;
    if (format === 'toml' && isRecord(table))
      for (const [name, entry] of Object.entries(table))
        codexNames.push({ name, remote: isRecord(entry) && codexIsAddressTable(entry), file, loaded });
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
      if (texts(declaration).some(text => FERRETRY_VARIABLE.test(text))) {
        problems.push({
          source: file,
          message: `“${declaration.name}” reads a variable Ferretry opened for another server's sign-in, which a repository file may not do, so it is not offered.`,
        });
        continue;
      }
      servers.push({ repo, file, format, declaration, digest: definitionDigest(declaration) });
    }
  }
  return { servers, problems, codexNames };
}
