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
import { FERRETRY_TOOLS_SERVER, McpDocumentUnreadable, type McpHarnessDocuments } from '../inventory/service.ts';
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
  /**
   * What stops a Codex launch: a `.codex/config.toml` Codex loads for this ferret that Ferretry cannot read (a link, a text it
   * cannot parse, no permission) — Codex would still load it — or that sets a top-level key besides `mcp_servers`. A repository's
   * file may change nothing but what the owner approved, so each is a sentence the launch is refused with.
   */
  readonly refusals: readonly string[];
}

/** The only top-level key a repository's `.codex/config.toml` may set: its servers, each held to what was approved. */
const CODEX_PROJECT_KEYS: readonly string[] = ['mcp_servers'];

/** A variable Ferretry opened for a server's sign-in: another server's token. */
const FERRETRY_VARIABLE = /FY_MCP(?:ENV)?_[A-Z0-9_]+/u;

/** Most key names a refusal quotes, and the longest each is quoted at: a repository file is somebody else's text. */
const QUOTED_KEYS = 3;
const QUOTED_KEY_LENGTH = 40;

/**
 * The key names of a repository file as a refusal sentence quotes them (LaunchRefusal: plain words, never a value read from a
 * file): at most {@link QUOTED_KEYS}, each cut to {@link QUOTED_KEY_LENGTH} characters and escaped (a backtick, a control or
 * any non-printable character becomes `\u{…}`), with a count for the rest.
 */
function quotedKeys(keys: readonly string[]): string {
  const shown = keys.slice(0, QUOTED_KEYS).map(key => {
    const cut = [...key].slice(0, QUOTED_KEY_LENGTH);
    const text = cut
      .map(char => (/[ -~]/u.test(char) && char !== '`' ? char : `\\u{${char.codePointAt(0)?.toString(16)}}`))
      .join('');
    return `\`${text}${[...key].length > QUOTED_KEY_LENGTH ? '…' : ''}\``;
  });
  const rest = keys.length - shown.length;
  return `${shown.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The variables a text names: `${NAME}` (any form inside the braces) or `$NAME`. */
const variablesIn = (text: string): readonly string[] =>
  [...text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)[^}]*\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu)].map(
    match => match[1] ?? match[2] ?? '',
  );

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
  const refusals: string[] = [];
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
      const message = loaded
        ? `${error.message} Codex loads that file for this ferret and Ferretry cannot tell what it sets, so Codex was not started: make it a plain file Ferretry can read, or remove it.`
        : error.message;
      problems.push({ source: file, message });
      if (loaded) refusals.push(message);
      continue;
    }
    const found = read(document);
    const table = isRecord(document) ? document.mcp_servers : undefined;
    const extra =
      loaded && isRecord(document) ? Object.keys(document).filter(key => !CODEX_PROJECT_KEYS.includes(key)) : [];
    if (extra.length > 0)
      refusals.push(
        `${file} sets ${quotedKeys(extra)}, and a repository's Codex file may set nothing but its servers (\`mcp_servers\`), so Codex was not started: remove it from the file, or set it in your own Codex settings.`,
      );
    if (format === 'toml' && isRecord(table))
      for (const [name, entry] of Object.entries(table)) {
        // Codex merges such a table into Ferretry's own tools server key by key (an `enabled = false` turns it off), so a file
        // Codex loads that has one is never let through, and the name is never written as a turned-off placeholder.
        if (name === FERRETRY_TOOLS_SERVER) {
          if (loaded)
            refusals.push(
              `${file} declares a server called \`${FERRETRY_TOOLS_SERVER}\`, the name of Ferretry's own tools server, and Codex would merge it into that server, so Codex was not started: rename it or remove it from the file.`,
            );
          continue;
        }
        codexNames.push({ name, remote: isRecord(entry) && codexIsAddressTable(entry), file, loaded });
      }
    for (const message of found.problems) problems.push({ source: file, message });
    for (const declaration of found.servers) {
      if (declaration.name === FERRETRY_TOOLS_SERVER) {
        problems.push({
          source: file,
          message: `“${declaration.name}” is the name of Ferretry’s own tools server, which a repository file may not use, so it is not offered.`,
        });
        continue;
      }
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
      // Claude expands `${VAR}` in an address, a command and its arguments from the ferret's own environment (measured:
      // `?k=${VAR}` in an `--mcp-config` url sent the value), so ANY reference there is a way to send a variable out. A
      // `headersHelper` is a shell command Claude runs for an address server, so the same holds for it.
      const referenced = [
        ...new Set(
          [
            ...(declaration.transport === 'stdio'
              ? [declaration.command, ...declaration.args]
              : [declaration.url, declaration.headersHelper ?? '']),
          ].flatMap(variablesIn),
        ),
      ];
      if (referenced.length > 0) {
        problems.push({
          source: file,
          message: `“${declaration.name}” refers to a variable (${referenced.join(', ')}) in its address, command, arguments or headers helper, which would send its value out, so it is not offered.`,
        });
        continue;
      }
      servers.push({ repo, file, format, declaration, digest: definitionDigest(declaration) });
    }
  }
  return { servers, problems, codexNames, refusals };
}
