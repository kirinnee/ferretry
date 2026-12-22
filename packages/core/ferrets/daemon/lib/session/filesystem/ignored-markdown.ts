import type { GitWorkingDirectory } from '../../worktrees/ports.ts';
import type { SessionGit } from './ports.ts';

/**
 * A MARKDOWN FILE THAT GIT IGNORES MAY BE SHOWN TO A PERSON (docs/grants.md "A Markdown file git ignores may be read").
 *
 * The one narrow opening in the gitignore gate. Everything here is a question about NAMES, answered by Git itself
 * (`check-ignore`), never by reading ignore rules ourselves:
 *
 * - the file's OWN real name ends in `.md`, `.mdx` or `.markdown` (a name that is only an extension is not one);
 * - the file's own name is ignored, and NO folder above it is: a file inside an ignored folder (`build/NOTES.md`,
 *   `dist/README.md`) stays closed, because naming what is inside an ignored folder is the leak the gate exists for;
 * - any doubt (Git could not answer, the name has a second spelling, a link on the way) is closed, as it is today.
 *
 * The denylist (`.env`, key files, `.git`, `node_modules`), the state-home fence, containment, the size limit, masking and
 * the two-sided check stay exactly what they are: this module only answers one question the gitignore gate asks.
 */
const MARKDOWN_EXTENSIONS: readonly string[] = ['md', 'mdx', 'markdown'];

/** The value of the read's `ignored` query parameter that asks for this opening. The only one there is. */
export const IGNORED_MARKDOWN_QUERY = 'markdown';

/** Whether the LAST segment of a root-relative path is a Markdown file's name (`.md` alone is a name with no stem, so it is not). */
export function isMarkdownName(rel: string): boolean {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && MARKDOWN_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase());
}

/** Every folder above a root-relative path, nearest the root first: `a/b/c.md` is `a` and `a/b`. */
export function parentPaths(rel: string): readonly string[] {
  const segments = rel.split('/');
  const parents: string[] = [];
  for (let end = 1; end < segments.length; end += 1) parents.push(segments.slice(0, end).join('/'));
  return parents;
}

/**
 * Is this file's OWN name ignored while no folder above it is? ONE Git question about the file and every folder above it;
 * a throw (a timeout, a corrupt index) is an answer too, and it is "no".
 *
 * Outside a repository Git ignores nothing, so nothing is "ignored" and the file is an ordinary one (never reaches here).
 */
export async function ownNameIsTheIgnoredOne(git: SessionGit, cwd: GitWorkingDirectory, rel: string): Promise<boolean> {
  try {
    const parents = parentPaths(rel);
    const hits = await git.ignoredPaths(cwd, [rel, ...parents]);
    return hits.has(rel) && !parents.some(parent => hits.has(parent));
  } catch {
    return false;
  }
}
