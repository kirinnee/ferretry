/**
 * The files MCP may read in a repository: at its top, Claude's `.mcp.json` and Codex's `.codex/config.toml`; and Codex's
 * `.codex/config.toml` of every directory below the top (Codex loads one from each directory between a repository's top and
 * the folder it works in, so a directory above a ferret's own folder is read too; nothing else is, in any directory).
 *
 * THE TWO files MCP may read at the top of a repository (a registered project, a repository of one, or a live managed
 * worktree) that no ferret works in: Claude's `.mcp.json` and Codex's `.codex/config.toml` (lead ruling (B), widened by
 * REG-W1 for the merged catalog's repo layer). Read-only, those two names only, no listing, through the kernel's `imports`
 * root scoped to that folder — never the file system directly.
 *
 * What the kernel's scoped root refuses, every call: `..`, a path that resolves out of the project root
 * (`link_escape`), anything inside the fence (the live home, every `-before-` folder), a device or other special file,
 * and a file with a second hard link. `imports` is read-only, so a write could not land even if this let one through.
 *
 * What this adds, before every stat and read:
 * - every name but those (`.mcp.json` and `.codex/config.toml` at the root, a directory's `.codex/config.toml` below it, never with `..`) is refused before the kernel is asked, and so is every list, write,
 *   copy, folder-make, pin and remove;
 * - a `.mcp.json` that is a LINK (wherever it points, inside the root included) is refused: the kernel's `lstat` names
 *   the leaf itself. THE WINDOW (named, not closed): that look and the kernel's read are two steps, so a `.mcp.json`
 *   swapped for a link to ANOTHER FILE INSIDE the project after the look and before the kernel first resolves the name
 *   in the read is followed, and that project file is what is read (v4 followed every leaf link; the kernel keeps the
 *   read inside the project's real folder). Swapped after that first resolution it is refused (`changed`), and a link
 *   OUT of the project is refused in every case (`link_escape`): so a file outside the project is never read;
 * - the kernel is asked for the root with the project folder as both the scoped folder and its `within` anchor: the
 *   anchor itself may be a link, so a project registered through a link (the folder or any parent) reads its
 *   `.mcp.json` as v4 did. A link the kernel refuses (`link_escape`: the `.mcp.json` leaf pointing out of the project)
 *   is shown as an unreadable document, naming the file and never what it points at. The project folder is opened
 *   once by its descriptor and the `.mcp.json` is opened from it (never by a path a link could redirect), so a swap
 *   landing inside one call reads nothing outside the project; a host that reaches no open folder by descriptor keeps
 *   the by-path read, and the daemon's doctor says so once at boot.
 *
 * GAP (declared): every narrowing above is THIS adapter's. The kernel's `imports` root takes any absolute folder
 * outside the fence, so a slip here could read any file there (a harness home's `.claude.json` beside a project
 * included). Closing it needs a kernel root scoped to one file (a contract change of the kernel's `RootsPort`).
 */
import type { FencedPath, FolderRefusal, RootHandle } from '@ferretry/kernel/contract';
import { err, type Result } from '@ferretry/std';
import { McpDocumentUnreadable } from '../lib/inventory/service.ts';
import type { FerretRoot } from './project-files.ts';

/** The only names read at a repository's top. */
const REPO_MCP_FILE_NAMES = ['.mcp.json', '.codex/config.toml'] as const;
const FILES_SAID = REPO_MCP_FILE_NAMES.join(' and ');

/** A name MCP reads inside a repository: one of the two at the top, or a directory's `.codex/config.toml` below it. */
const NESTED_CODEX_FILE = /^(?:[^/]+\/)+\.codex\/config\.toml$/u;
const isRepoMcpFile = (relative: string): boolean =>
  (REPO_MCP_FILE_NAMES as readonly string[]).includes(relative) ||
  (NESTED_CODEX_FILE.test(relative) && !relative.split('/').some(part => part === '.' || part === '..'));

/** What a path to one of them ends with. */
export const REPO_MCP_FILE_SUFFIXES: readonly string[] = REPO_MCP_FILE_NAMES.map(name => `/${name}`);

const withoutTrailingSlash = (path: string): string => path.replace(/(?<=.)\/+$/u, '');

/** The paths of a folder's two MCP files, as MCP names them everywhere (`<root>/.mcp.json`). */
const repoMcpFilePaths = (root: string): readonly string[] =>
  REPO_MCP_FILE_NAMES.map(name => `${root.replace(/\/+$/u, '')}/${name}`);

class McpFileOnlyRefusal extends Error {
  constructor(what: string) {
    super(`MCP reads only ${FILES_SAID} at a repository's top; it does not ${what}.`);
    this.name = 'McpFileOnlyRefusal';
  }
}

const refuse = (what: string) => async (): Promise<never> => {
  throw new McpFileOnlyRefusal(what);
};

/** A kernel refusal for a link (`RootError` with `refusal: 'link_escape'`), as the host's contract spells it. */
const isLinkRefusal = (error: unknown): boolean =>
  (error as { refusal?: string } | undefined)?.refusal === 'link_escape';

/** Runs a kernel call; a link the kernel refuses becomes an unreadable document that names the file only. */
const throughLinkRule = async <T>(path: FencedPath, call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch (error) {
    if (!isLinkRefusal(error)) throw error;
    throw new McpDocumentUnreadable(
      `${path} is a link, or sits under one, that leaves the project; Ferretry reads a project's ${FILES_SAID} only as a file inside it.`,
    );
  }
};

/**
 * A kernel root handle narrowed to the one `.mcp.json` at its base: `resolve` answers only that name, the reads take
 * only the path it answered and only while that path is a regular file (not a link), and everything else refuses. The
 * kernel's own link rule runs inside every call it is asked (the root is anchored at the project folder), so there is
 * no earlier check here for a folder swap to slip past.
 */
export function mcpFileOnly(handle: RootHandle): RootHandle {
  const allowed = new Set<FencedPath>();
  /** The leaf as it is (`undefined` when there is none), once the path and the leaf have both checked. */
  const checked = async (path: FencedPath) => {
    if (!allowed.has(path)) throw new McpFileOnlyRefusal('read any other file');
    const leaf = await throughLinkRule(path, () => handle.lstat(path));
    if (leaf === undefined) return undefined;
    if (leaf.kind === 'symlink')
      throw new McpDocumentUnreadable(`${path} is a link; Ferretry reads a project's ${FILES_SAID} only as a file.`);
    if (leaf.kind !== 'file') throw new McpDocumentUnreadable(`${path} is not a regular file.`);
    return leaf;
  };
  const file = async (path: FencedPath): Promise<FencedPath> => {
    if ((await checked(path)) === undefined) throw new McpDocumentUnreadable(`${path} is not there.`);
    return path;
  };
  return {
    name: handle.name,
    internal: handle.internal,
    resolve: (relative: string): Result<FencedPath, FolderRefusal> => {
      if (!isRepoMcpFile(relative)) return err('outside');
      const resolved = handle.resolve(relative);
      if (resolved.ok) allowed.add(resolved.value);
      return resolved;
    },
    stat: async path =>
      (await checked(path)) === undefined ? undefined : await throughLinkRule(path, () => handle.stat(path)),
    lstat: async path => await checked(path),
    readText: async (path, limitBytes) => {
      const named = await file(path);
      return await throughLinkRule(named, () => handle.readText(named, limitBytes));
    },
    readBytes: async (path, limitOrWindow) => {
      const named = await file(path);
      return await throughLinkRule(named, () => handle.readBytes(named, limitOrWindow));
    },
    readTail: async (path, maxBytes) => {
      const named = await file(path);
      return await throughLinkRule(named, () => handle.readTail(named, maxBytes));
    },
    realPath: refuse('resolve a path'),
    list: refuse('list a folder'),
    entries: refuse('list a folder'),
    writeText: refuse('write'),
    writeBytes: refuse('write'),
    copyTree: refuse('copy'),
    copyShared: refuse('copy'),
    linkCredential: refuse('link a credential'),
    linkHistory: refuse('link a history entry'),
    moveToHistoryPool: refuse('link a history entry'),
    ensurePrivateDirectory: refuse('make a folder'),
    makeDirectory: refuse('make a folder'),
    pin: refuse('hold a folder open'),
    publish: refuse('publish'),
    readDurable: refuse('readDurable'),
    syncDirectory: refuse('syncDirectory'),
    fileIdentity: refuse('fileIdentity'),
    remove: refuse('remove'),
    linkTo: refuse('link'),
    setMode: refuse('change a mode'),
    rename: refuse('move an entry'),
    unlink: refuse('remove a link'),
    checkPrivateChain: refuse('check a folder chain'),
  };
}

/**
 * Which root holds `path`, when it is the `.mcp.json` of a known root (a registered project or a live managed
 * worktree): the kernel's `imports` root scoped to that folder, narrowed to that file. `undefined` for any other path,
 * which the caller reads (or refuses) as before.
 */
export const projectRootMcpFile =
  (open: (folder: string, within: string) => RootHandle) =>
  (path: string, knownRoots: readonly string[]): FerretRoot | undefined => {
    for (const known of knownRoots) {
      const root = withoutTrailingSlash(known);
      if (!root.startsWith('/') || root === '/') continue;
      if (
        !repoMcpFilePaths(root).includes(path) &&
        !(path.startsWith(`${root}/`) && isRepoMcpFile(path.slice(root.length + 1)))
      )
        continue;
      return { root: mcpFileOnly(open(root, root)), base: root };
    }
    return undefined;
  };
