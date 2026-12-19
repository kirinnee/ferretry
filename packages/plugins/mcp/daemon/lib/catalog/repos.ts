/**
 * The repositories of a ferret's project, whose own MCP files form the catalog's repo layer (docs/mcp-scopes.md › The
 * merged catalog). Pure: the project record and the ferret's folder in, the repositories out.
 *
 * A project folder may hold several repositories (`repos`, relative to it; `.` is the folder itself) and name others from
 * elsewhere (`extraRepos`, absolute). A ferret in a folder no project covers is a project of its own: its folder is the one
 * repository. The ferret's own folder (a worktree, say) is always one of them, so what the ferret stands in is read too.
 */
import { posix } from 'node:path';

/** One repository: the name a row shows after `repo: `, and its top folder. */
export interface CatalogRepo {
  readonly name: string;
  readonly root: string;
}

/** What of a registered project is read (the fields of Projects' `ProjectInfo`). */
export interface CatalogProject {
  readonly name: string;
  readonly path: string;
  readonly repos?: readonly { readonly path: string }[];
  readonly extraRepos?: readonly { readonly path: string }[];
}

const trimmed = (path: string): string => posix.normalize(path).replace(/(?<=.)\/+$/u, '');

/** A repository's name as a server name may carry it (`<repo>-<server>`): letters, digits, `-` and `_`. */
export const repoLabel = (root: string): string => {
  const base = posix
    .basename(trimmed(root))
    .replace(/[^A-Za-z0-9_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return base === '' ? 'repo' : base;
};

/**
 * The repositories in the order they are read: the project's own, its repositories from elsewhere, then the ferret's
 * folder when it is none of them. Two with the same top folder are one.
 */
export function catalogRepos(folder: string, project: CatalogProject | undefined): readonly CatalogRepo[] {
  const roots: string[] = [];
  if (project !== undefined) {
    const base = trimmed(project.path);
    for (const repo of project.repos ?? []) roots.push(repo.path === '.' ? base : posix.join(base, repo.path));
    for (const repo of project.extraRepos ?? []) roots.push(trimmed(repo.path));
    // A project that lists no repository is read at its own folder: that is where its `.mcp.json` sits.
    if (roots.length === 0) roots.push(base);
  }
  roots.push(trimmed(folder));
  const seen = new Set<string>();
  return roots.flatMap(root => {
    if (seen.has(root)) return [];
    seen.add(root);
    return [{ name: repoLabel(root), root }];
  });
}

/**
 * The directory whose `.codex/config.toml` Codex loads for a ferret working in `folder`: the folder itself, and only when it is
 * inside the repository. A launch marks every folder ABOVE the ferret's own untrusted, so Codex reads no project file from
 * the repository's top or any directory between (measured with codex-cli 0.170.0, a host config trusting the top: only
 * `<folder>/.codex/config.toml` is listed); docs/mcp-scopes.md › What Codex loads from a repository. Empty when the folder is
 * not inside the repository, which Codex then never reads for this ferret.
 */
export function codexChain(root: string, folder: string): readonly string[] {
  const top = trimmed(root);
  const bottom = trimmed(folder);
  return bottom === top || bottom.startsWith(`${top}/`) ? [bottom] : [];
}
