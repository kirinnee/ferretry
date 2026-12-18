/**
 * The NEUTRAL LAUNCH (docs/mcp-scopes.md › Trust scopes › The neutral launch): how a repository server that rides is started.
 * Pure: what the launch knows in, the entry a harness's document takes out.
 *
 * A program started with the checkout as its working folder reads that folder, so a server that rides is never started there.
 * It is started in an EMPTY folder Ferretry owns, with an environment built from an allow-list, so no file of the checkout can
 * change what runs:
 *
 * - the working folder is the neutral folder (`cd` first, and Codex's own `cwd`), never the ferret's folder;
 * - the environment is `env -i` plus ONLY: the server's own approved variables, the person's real `HOME` (their `~/.npmrc`,
 *   `~/.config/uv` and the like are theirs and are read from there, never from the checkout), a `PATH` made from the
 *   daemon's own without an entry that is relative or inside the repository, and a short list of ordinary variables
 *   (locale, proxy and certificate settings) the harness passes on. Every other variable the harness holds — a code-path or
 *   config key a repository's `.claude/settings.json` could have set among them — is gone;
 * - the entry is the same for Claude (`--mcp-config`) and Codex (`config.toml`): `sh -c` runs the folder change and `env -i`.
 *   Both harnesses start the server there, not in the ferret's folder.
 */
import { posix } from 'node:path';
import type { JsonValue } from '@ferretry/std';
import type { McpDeclaration } from '../inventory/declarations.ts';
import { inPlaces } from './repo-files.ts';

/** The ordinary variables a riding server inherits from the harness (when set): who runs it, the locale, the network settings. */
export const NEUTRAL_PASSED: readonly string[] = [
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
];

/**
 * `sh -c` script, arguments after `sh`: the neutral folder, then `NAME=value` pairs, then the program and its arguments. It
 * changes into the folder (failing closed when it is gone) and starts the program with only those variables and the passed ones.
 */
export const NEUTRAL_SCRIPT = `cd "$1" || exit 1; shift; for v in ${NEUTRAL_PASSED.join(' ')}; do if printenv "$v" >/dev/null; then set -- "$v=$(printenv "$v")" "$@"; fi; done; exec env -i "$@"`;

/** Used when the daemon's own PATH leaves nothing after the entries that may not be on it are taken out. */
const FALLBACK_PATH = '/usr/local/bin:/usr/bin:/bin';

/** The host's PATH without an entry that is empty, relative, not in plain form, or inside the repository (any of its places). */
export function neutralPath(path: string | undefined, places: readonly string[]): string {
  const kept = (path ?? '')
    .split(':')
    .map(entry => entry.replace(/(?<=.)\/+$/u, ''))
    .filter(entry => entry.startsWith('/') && posix.normalize(entry) === entry && !inPlaces(entry, places));
  return kept.length === 0 ? FALLBACK_PATH : kept.join(':');
}

/** What a neutral launch needs from the machine. */
export interface NeutralLaunch {
  /** The empty folder the server is started in. */
  readonly folder: string;
  /** The person's own home (where their package configuration lives). */
  readonly home: string;
  /** The daemon's PATH, already cleaned by {@link neutralPath}. */
  readonly path: string;
}

/**
 * One riding stdio server as the harness's document takes it. The server's own variables come first and the launch's own
 * (`HOME`, `PATH`) last, so a variable cannot be set over them.
 */
export function neutralConfig(
  declaration: Extract<McpDeclaration, { transport: 'stdio' }>,
  format: 'json' | 'toml' | undefined,
  launch: NeutralLaunch,
): JsonValue {
  const args = [
    '-c',
    NEUTRAL_SCRIPT,
    'sh',
    launch.folder,
    ...Object.entries(declaration.env).map(([key, value]) => `${key}=${value}`),
    `HOME=${launch.home}`,
    `PATH=${launch.path}`,
    declaration.command,
    ...declaration.args,
  ];
  return format === 'toml' ? { command: 'sh', args, cwd: launch.folder } : { command: 'sh', args };
}
