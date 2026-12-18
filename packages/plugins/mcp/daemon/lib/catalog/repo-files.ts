/**
 * Whether a repository server is PLACE-ONLY (docs/mcp-scopes.md › Trust scopes › What rides). Pure.
 *
 * An approval is of one definition, but a program that starts with the repository as its working folder reads that folder: its
 * files change what it does (`node_modules/.bin`, `.npmrc`, `bunfig.toml`, `uv.toml`, a `-u 1` that names a file, a Codex `cwd`).
 * Measured, no argument or environment rule can prove such a program safe. So the rule does not try: a program that rides is
 * LAUNCHED SOMEWHERE ELSE (`./neutral-launch.ts`: an empty folder Ferretry owns, a clean environment), where no file of the
 * checkout is in reach. What is left to judge is only whether the definition could still reach the checkout by NAME:
 *
 * - an address server (`url`, http or https, no `headersHelper`) rides: it starts nothing;
 * - a stdio server rides when nothing in its command, arguments and environment names a path of the repository — an absolute
 *   path into any of its places, a relative path (it would be looked for in the empty folder, so the server needs the checkout),
 *   a `$` the harness expands from an environment the repository can influence, a `file:` address (however chained, `git+file:`)
 *   into one of its places, any `/proc` path (it is the checkout seen through the process's own root) — and it does not set a
 *   variable the neutral launch owns (`HOME`, `PATH`, `XDG_*`, …);
 * - everything else is place-only: approved for the one place it was approved (this checkout, this branch), started in the
 *   checkout as before, and asking again anywhere else.
 *
 * A word that is not a path (`server`, `run`, `app:main`) rides: in the empty folder it names nothing, so it cannot run a
 * file of the checkout (it may fail, which is the server needing the checkout — said at the approval).
 */
import { posix } from 'node:path';
import type { McpDeclaration } from '../inventory/declarations.ts';

/** The variables the neutral launch sets itself: a definition that sets one asks again where it was approved. */
const LAUNCH_OWNED_ENV = /^(?:HOME|PATH|TMPDIR|USERPROFILE|XDG_[A-Z_]+|PWD|OLDPWD)$/u;

/** A bare name that is a script or a config file of the repository (`server.js`, `app.py`). */
const FILE_LIKE =
  /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:[cm]?[jt]sx?|py|rb|sh|bash|php|pl|lua|json|toml|ya?ml|ini|cfg|jar|tgz|tar|gz|zip)$/u;

/** `@scope/name`, with an optional version: a registry package, not a path. */
const SCOPED_PACKAGE = /^@[A-Za-z0-9][A-Za-z0-9._~-]*\/[A-Za-z0-9][A-Za-z0-9._~-]*(?:@[^/]*)?$/u;

/** Where a URL starts: its scheme. */
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;

/** A `file:` scheme, bare or the last part of a chain (`git+file:`, `pip+file:`): a path on this machine, read as one below. */
const FILE_SCHEME = /^(?:[A-Za-z][A-Za-z0-9.-]*\+)*file:(?:\/\/)?/iu;

/** A path that is never a server's own: `/proc` reaches the checkout through the process's own root and working folder. */
const PROCESS_PATH = /^\/proc(?:\/|$)/u;

/** A variable name `env` reads as an assignment: letters, digits and underscores, not starting with a digit. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** The folders a repository may be reached at: as named and as git proved, every repository of the project, and the main checkout of a worktree. */
export function repoPlaces(
  roots: readonly string[],
  identity: { readonly top?: string | undefined; readonly common?: string | undefined } | undefined,
): readonly string[] {
  const common = identity?.common;
  const mainCheckout = common !== undefined && common.endsWith('/.git') ? [common.slice(0, -5)] : [];
  return [
    ...new Set(
      [...roots, ...(identity?.top === undefined ? [] : [identity.top]), ...mainCheckout]
        .map(place => posix.normalize(place).replace(/(?<=.)\/+$/u, ''))
        .filter(place => place.startsWith('/') && place !== '/'),
    ),
  ];
}

/** Whether an absolute path is in one of the places. `..` and `//` are resolved first. */
export const inPlaces = (path: string, places: readonly string[]): boolean => {
  const target = posix.normalize(path);
  return places.some(place => target === place || target.startsWith(`${place}/`));
};

/** Whether one word names something of the repository: an absolute path into its places, or a relative path. */
function namesRepository(word: string, places: readonly string[]): boolean {
  if (word.includes('$')) return true;
  // A `file:` URL, however it is chained (`git+file:`), is a path; any other URL names a host and no folder.
  const file = FILE_SCHEME.exec(word);
  if (file === null && URL_SCHEME.test(word)) return false;
  let text = file === null ? word : word.slice(file[0].length);
  if (file !== null) {
    // A tool reads the path percent-decoded: `/work/%69nfra` is `/work/infra`. One that cannot be read is not judged.
    try {
      text = decodeURIComponent(text);
    } catch {
      return true;
    }
    if (!text.startsWith('/')) return true;
  }
  return text
    .split(/[=:,;\s'"]/u)
    .filter(piece => piece !== '' && !piece.startsWith('-'))
    .some(piece => {
      if (piece.startsWith('/')) return PROCESS_PATH.test(posix.normalize(piece)) || inPlaces(piece, places);
      if (SCOPED_PACKAGE.test(piece)) return false;
      return piece.startsWith('.') || piece.includes('/') || (piece === text && FILE_LIKE.test(piece));
    });
}

/** Whether a stdio server may be launched neutrally: it names nothing of the repository. */
function ridesNeutral(
  declaration: Extract<McpDeclaration, { transport: 'stdio' }>,
  places: readonly string[],
): boolean {
  if (declaration.command.trim() === '' || declaration.command.startsWith('-')) return false;
  // A command is a bare name (looked up on the host's PATH) or an absolute path outside the repository.
  if (declaration.command.includes('/') && !declaration.command.startsWith('/')) return false;
  if (namesRepository(declaration.command, places)) return false;
  if (declaration.args.some(arg => namesRepository(arg, places))) return false;
  return Object.entries(declaration.env).every(
    ([key, value]) => ENV_NAME.test(key) && !LAUNCH_OWNED_ENV.test(key) && !namesRepository(value, places),
  );
}

/** Whether an address is one a harness reaches over http or https. */
function isWebAddress(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Whether this server is place-only: it needs the checkout, or it is not a plain address or a program that names nothing of it. */
export const isPlaceOnly = (declaration: McpDeclaration, places: readonly string[]): boolean =>
  declaration.transport === 'stdio'
    ? !ridesNeutral(declaration, places)
    : declaration.headersHelper !== undefined || !isWebAddress(declaration.url);
