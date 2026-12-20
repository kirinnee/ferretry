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
 *   into one of its places, any `/proc` or `/dev` path, any absolute path not in normal form or spelling a place inside it (each is the checkout seen through the process's own root) — and it does not set a
 *   variable the neutral launch owns (`HOME`, `PATH`, `XDG_*`, …);
 * - everything else is place-only: approved for the one place it was approved (this checkout, this branch), started in the
 *   checkout as before, and asking again anywhere else.
 *
 * A word that is not a path (`server`, `run`, `app:main`) rides: in the empty folder it names nothing, so it cannot run a
 * file of the checkout (it may fail, which is the server needing the checkout — said at the approval).
 * An address makes nothing around it safe: each address in a value must be one well-formed remote address (and is then set aside),
 * or the whole value is place-only; `link:`, `portal:`, `workspace:` and `exec:` sources are local like `file:`.
 * Runner option values are extracted whole and percent-decoded first. Any local source argument, even an external file URL
 * or path, is place-only; unknown encodings are refused rather than guessed.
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

/** Every address in a value: a scheme, `://`, and what follows up to a list separator that is not `:` (`:` is a separator in a path list, so it stays in). */
const URL_TOKEN = /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s,;'"]*/gu;

/** The schemes whose address is a host on the network and no folder. Anything else is judged as a path. */
const REMOTE_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'git+https:', 'ssh:', 'git+ssh:']);

/** The host part of a well-formed address: optional user, a host or bracketed IPv6, an optional numeric port — never an empty port. */
const REMOTE_AUTHORITY = /^(?:[^@/\s]*@)?(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])(?::\d+)?$/u;

/** A source that is a place on this machine, however it is chained or spelled: `file:`, and the package managers' `link:`, `portal:`, `workspace:` and `exec:`. */
const LOCAL_SOURCE = /(?<![A-Za-z0-9+.-])(?:[A-Za-z][A-Za-z0-9.-]*\+)*(?:file|link|portal|workspace|exec):/iu;

/** A `file:` scheme, bare or the last part of a chain (`git+file:`, `pip+file:`): a path on this machine, read as one below. */
const FILE_SCHEME = /^(?:[A-Za-z][A-Za-z0-9.-]*\+)*file:(?:\/\/)?/iu;

/** A path that is never a server's own: `/proc` reaches the checkout through the process's own root and working folder. */
const PROCESS_PATH = /^\/proc(?:\/|$)/iu;

/**
 * A path that is another name for the process's own files, whatever follows: `/proc` (its root and working folder) and every
 * name under `/dev` (`/dev/fd` and `/dev/std*` are links into `/proc/self`, so `/dev/fd/../root<checkout>` IS the checkout).
 */
const ALIAS_PATH = /^\/(?:proc|dev)(?:\/|$)/iu;

/** What may follow the host in a remote address: URL characters only. Any other character is a separator some program splits on. */
const ADDRESS_REST = /^[A-Za-z0-9._~!&()*+=@%/?#-]*$/u;

/**
 * The longest command, argument or environment value (in characters) and the most `/` in one that is still read: a longer one is
 * place-only, checked before any scan. Every scan above looks at each `/`-led suffix of a value, so an unbounded value would be
 * quadratic on the daemon's event loop, and a committed `.mcp.json` chooses the value. No real server config comes near either bound.
 */
export const MAX_VALUE_LENGTH = 4096;
export const MAX_VALUE_SLASHES = 256;

/** Whether a value is too long, or holds too many `/`, to be read at all (a place-only value, never a ride). */
const oversize = (value: string): boolean => {
  if (value.length > MAX_VALUE_LENGTH) return true;
  let slashes = 0;
  for (let at = value.indexOf('/'); at >= 0; at = value.indexOf('/', at + 1))
    if (++slashes > MAX_VALUE_SLASHES) return true;
  return false;
};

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

/**
 * Whether an absolute path is in one of the places. `..` and `//` are resolved first, and case is folded on both sides: on a
 * case-insensitive disk (macOS's default) `/WS/Repo` IS `/ws/repo`, and over-approximating is safe (the server is only place-only).
 */
export const inPlaces = (path: string, places: readonly string[]): boolean => {
  const target = posix.normalize(path).toLowerCase();
  return places.some(place => {
    const folded = place.toLowerCase();
    return target === folded || target.startsWith(`${folded}/`);
  });
};

/**
 * Whether one address in a value is a single well-formed remote one that cannot name a folder. It must parse, use an allowed
 * scheme, have a plain host (and a numeric port, never an empty one), hold no `:` after the host (a path list reads `:` as a
 * separator), and no `/`-led suffix of it may be a path of the repository or `/proc` (`https://ws/repo/x` is `//ws/repo/x`).
 * Anything else is judged as not safe: the whole value is place-only.
 */
function isRemoteAddress(address: string, places: readonly string[]): boolean {
  const parts = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)([\s\S]*)$/u.exec(address);
  if (parts === null || !REMOTE_AUTHORITY.test(parts[1] ?? '') || (parts[2] ?? '').includes(':')) return false;
  if (!ADDRESS_REST.test(parts[2] ?? '')) return false;
  try {
    if (!REMOTE_SCHEMES.has(new URL(address).protocol.toLowerCase())) return false;
  } catch {
    return false;
  }
  for (let at = address.indexOf('/'); at >= 0; at = address.indexOf('/', at + 1)) {
    const path = posix.normalize(address.slice(at));
    if (PROCESS_PATH.test(path) || inPlaces(path, places)) return false;
  }
  return true;
}

/**
 * Whether one absolute path in a command or an environment value can be the checkout under another name: it is not in normal
 * form (a `.` or `..` segment, or `//`: the kernel resolves `..` after following a link, so no lexical reading can be trusted),
 * it is under `/proc` or `/dev`, or the checkout's path is spelled anywhere inside it (every `/`-led suffix, as for an address).
 */
function absoluteReachesRepository(path: string, places: readonly string[]): boolean {
  if (posix.normalize(path) !== path || ALIAS_PATH.test(path)) return true;
  for (let at = path.indexOf('/'); at >= 0; at = path.indexOf('/', at + 1))
    if (inPlaces(path.slice(at), places)) return true;
  return false;
}

/** Extract one full option value before decoding: remaining combined short flags are judged with it, never as suffixes. */
function optionValue(word: string): { readonly value: string; readonly attachedShort: boolean } {
  if (!word.startsWith('-')) return { value: word, attachedShort: false };
  const option = /^--?[A-Za-z0-9_-]+[=\s]([\s\S]*)$/u.exec(word);
  if (option !== null) return { value: option[1] ?? '', attachedShort: false };
  return { value: word.slice(2), attachedShort: !word.startsWith('--') };
}

/** Whether one full value names a local source (arguments), or a repository path (command/environment). */
function namesRepository(word: string, places: readonly string[], localSource = false, attachedShort = false): boolean {
  // Decode the whole value, including the scheme and path, before classifying it. Unreadable values fail closed.
  try {
    if (localSource || FILE_SCHEME.test(word)) word = decodeURIComponent(word);
  } catch {
    return true;
  }
  if (word.includes('$')) return true;
  // A `file:` URL, however it is chained (`git+file:`), is a path; any other URL names a host and no folder.
  let text = word.replace(/^[\s'"]+|[\s'"]+$/gu, '');
  if (FILE_SCHEME.test(text) || LOCAL_SOURCE.test(text)) return true;
  // In an attached value the leading letters may be other combined flags (`-ypfile:x`, `-yphttps://…`).
  if (attachedShort && /^[^/:\s]*file:/iu.test(text)) return true;
  if (attachedShort) text = text.replace(/^[A-Za-z]*?(?=(?:git\+)?(?:https?|ssh):\/\/)/u, '');
  // An address makes nothing around it safe: each one in the value must be a single well-formed remote one (and is then set
  // aside); any other address, or one that could hide a path, makes the whole value place-only. What is left is judged piece by piece.
  let unsafe = false;
  text = text.replace(URL_TOKEN, address => {
    if (isRemoteAddress(address, places)) return 'URL';
    unsafe = true;
    return address;
  });
  if (unsafe) return true;
  // npm and Python name their sources after @. Keep remote sources and scoped packages, refuse local sources.
  const named =
    /^(?:[A-Za-z]*@[A-Za-z0-9][A-Za-z0-9._~-]*\/[A-Za-z0-9][A-Za-z0-9._~-]*|[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9_,.-]+\])?)\s*@\s*(.*)$/u.exec(
      text,
    );
  if (named !== null) {
    const source = named[1] ?? '';
    if (FILE_SCHEME.test(source) || FILE_LIKE.test(source)) return true;
  }
  const sourceAt = text.lastIndexOf('@');
  const source = text.slice(sourceAt + 1).trimStart();
  if (sourceAt >= 0 && (FILE_SCHEME.test(source) || FILE_LIKE.test(source))) return true;
  if (SCOPED_PACKAGE.test(text)) return false;
  const at = text.indexOf('@');
  if (attachedShort && at > 0 && /^[A-Za-z]+$/u.test(text.slice(0, at)) && SCOPED_PACKAGE.test(text.slice(at)))
    return false;
  if (attachedShort && /^(?:[^/:\s@]*~|[^/:\s@.]+\.{1,2}$)/u.test(text)) return true;
  // A command or environment value is never an option the way an argument is: `PERL5OPT=-I<checkout>/lib` rides the checkout
  // after an attached flag. So the checkout's path spelled anywhere in the whole value (a place with a space in it too) is place-only
  // before it is split, and every piece is judged from its first `/`, dash-led or not.
  if (!localSource)
    for (let from = text.indexOf('/'); from >= 0; from = text.indexOf('/', from + 1))
      if (inPlaces(text.slice(from), places)) return true;
  return text
    .split(/[=:,;\s'"]/u)
    .filter(piece => piece !== '' && (!localSource || !piece.startsWith('-')))
    .some(piece => {
      // A dash-led piece is a flag with its value attached (`-I/path`, `-r/path`): judge the path from its first `/`.
      if (!localSource && piece.startsWith('-'))
        return piece.includes('/') && absoluteReachesRepository(piece.slice(piece.indexOf('/')), places);
      if (piece.startsWith('/')) return localSource || absoluteReachesRepository(piece, places);
      if (SCOPED_PACKAGE.test(piece)) return false;
      return (
        piece.startsWith('.') ||
        piece.startsWith('~') ||
        piece.includes('/') ||
        (piece === text && FILE_LIKE.test(piece))
      );
    });
}

/** Whether a stdio server may be launched neutrally: it names nothing of the repository. */
function ridesNeutral(
  declaration: Extract<McpDeclaration, { transport: 'stdio' }>,
  places: readonly string[],
): boolean {
  if (oversize(declaration.command) || declaration.args.some(oversize) || Object.values(declaration.env).some(oversize))
    return false;
  if (declaration.command.trim() === '' || declaration.command.startsWith('-')) return false;
  // A command is a bare name (looked up on the host's PATH) or an absolute path outside the repository.
  if (declaration.command.includes('/') && !declaration.command.startsWith('/')) return false;
  if (namesRepository(declaration.command, places)) return false;
  if (
    declaration.args.some(arg => {
      const { value, attachedShort } = optionValue(arg);
      return namesRepository(value, places, true, attachedShort);
    })
  )
    return false;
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
