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
 * - and the folder is not one whose CONTENTS are ignored (`/secret/*`, `/secret/**`, a `*` line, a nested `.gitignore` holding `*`:
 *   how a folder is hidden while Git says the folder itself is not ignored): the same Git question also asks about made-up names
 *   (with and without an extension) in the file's folder and in every folder above it, and if Git ignores one, everything of that
 *   shape there is ignored and the file stays closed (`!keep` lines un-ignore single names and do not reach the made-up ones);
 * - the SESSION folder itself counts as a folder above the file (`.`): a session started inside an ignored folder has no folder
 *   above its files in the file's path, yet every file in it is inside an ignored folder;
 * - every question about a folder or a made-up name is asked as if nothing were tracked (`--no-index`): one tracked file under an
 *   ignored folder (the `.gitkeep` habit) makes plain `check-ignore` answer "not ignored" for the folder, and must not open the rest;
 * - key files stay closed: the name WITHOUT its Markdown ending (`server.key` of `server.key.md`, `id_ed25519` of
 *   `id_ed25519.markdown`) must not be a name the denylist refuses (the denylist's own function, no list here); a name the denylist
 *   leaves alone (`secrets.md`) is shown, masked, as a Markdown file Git does not ignore is, while `credentials.md` stays closed
 *   (`credentials` is a name the denylist refuses);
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

/**
 * The made-up names asked about in each folder, one with no extension and one with a non-Markdown one (so no rule about names with
 * or without a dot ignores both by accident of the shape): Git ignoring either means every name of that shape in the folder is
 * ignored, not just this file's. Neither is a real file's name.
 */
export const IGNORE_PROBE_NAMES: readonly string[] = ['fy-ignore-probe', 'fy-ignore-probe.fyprobe'];

/** The path without its Markdown ending: `a/server.key.md` is `a/server.key`. Only for a name `isMarkdownName` has said yes to. */
export function withoutMarkdownEnding(rel: string): string {
  return rel.slice(0, rel.lastIndexOf('.'));
}

/** Every folder above a root-relative path, nearest the root first: `a/b/c.md` is `a` and `a/b`. */
export function parentPaths(rel: string): readonly string[] {
  const segments = rel.split('/');
  const parents: string[] = [];
  for (let end = 1; end < segments.length; end += 1) parents.push(segments.slice(0, end).join('/'));
  return parents;
}

/**
 * Is this file's OWN name ignored while neither a folder above it (the session folder included) nor everything in one is? ONE Git
 * question about the file, the session folder, every folder above the file, and made-up names in the session folder and in each of
 * those folders; a throw (a timeout, a corrupt index) is an answer too, and it is "no".
 *
 * The file's own name is asked in the same call, without the index: it is only asked about once Git has said it is ignored (a
 * tracked file is not), so the answer is the same with or without.
 *
 * Outside a repository Git ignores nothing, so nothing is "ignored" and the file is an ordinary one (never reaches here).
 */
export async function ownNameIsTheIgnoredOne(git: SessionGit, cwd: GitWorkingDirectory, rel: string): Promise<boolean> {
  try {
    const parents = parentPaths(rel);
    // `.` is the session folder itself.
    const folders = ['.', ...parents];
    const probes = ['', ...parents].flatMap(folder =>
      IGNORE_PROBE_NAMES.map(name => (folder === '' ? name : `${folder}/${name}`)),
    );
    const hits = await git.ignoredPaths(cwd, [rel, ...folders, ...probes], { noIndex: true });
    return hits.has(rel) && !folders.some(folder => hits.has(folder)) && !probes.some(probe => hits.has(probe));
  } catch {
    return false;
  }
}
