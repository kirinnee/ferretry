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
 *   (locale and certificate settings). Ambient proxies are omitted: their values may contain credentials. Every other variable the harness holds — a code-path or
 *   config key a repository's `.claude/settings.json` could have set among them — is gone;
 * - the entry is the same for Claude (`--mcp-config`) and Codex (`config.toml`): the ABSOLUTE `env` the daemon found when it
 *   started runs `env -i <variables> /bin/sh -c 'cd "$1" || exit 1; unset OLDPWD; shift; exec "$@"'`. Nothing in it is looked up on a PATH or
 *   asked of the harness's environment: a repository's `.claude/settings.json` `env` (a PATH with its own `sh`, a
 *   `BASH_FUNC_cd%%`, an `LD_PRELOAD`) reaches the harness, so the entry starts no program by name, computes no value at run
 *   time, and sets the loader variables empty for `env` itself. Both harnesses start the server there, not in the ferret's folder.
 */
import { posix } from 'node:path';
import type { JsonValue } from '@ferretry/std';
import type { McpDeclaration } from '../inventory/declarations.ts';
import { inPlaces } from './repo-files.ts';

/** The one shell the entry uses: a fixed absolute path, never found on a PATH a repository could have set. */
export const NEUTRAL_SHELL = '/bin/sh';

/**
 * `sh -c` script, arguments after `sh`: the neutral folder, then the program and its arguments. It changes into the folder
 * (failing closed when it is gone), forgets `OLDPWD` (the shell sets it on `cd`, and it would tell the server the checkout's path),
 * and replaces itself with the program. Every variable is already decided: `env -i` set them.
 */
export const NEUTRAL_SCRIPT = 'cd "$1" || exit 1; unset OLDPWD; shift; exec "$@"';

/**
 * The variables a harness could hold that make a program load code BEFORE any of the launch's own work (the dynamic loader's
 * own). The entry sets each to empty so even `env`, the first program, loads nothing from them.
 */
export function neutralLoaderEnvironment(platform: string): Readonly<Record<string, string>> {
  return {
    LD_PRELOAD: '',
    LD_AUDIT: '',
    LD_LIBRARY_PATH: '',
    ...(platform === 'darwin' ? { DYLD_INSERT_LIBRARIES: '', DYLD_LIBRARY_PATH: '' } : {}),
  };
}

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

/** What a neutral launch needs from the machine. Every value is the DAEMON'S own, decided before the harness starts the entry. */
export interface NeutralLaunch {
  /** The empty folder the server is started in. */
  readonly folder: string;
  /** The absolute path of `env`, found when the daemon started (never looked up on a PATH). */
  readonly env: string;
  /** The person's own home (where their package configuration lives). */
  readonly home: string;
  /** The daemon's PATH, already cleaned by {@link neutralPath}. */
  readonly path: string;
  /** The daemon's own ordinary variables (`hostFacts.neutralLaunch()`: user, locale and certificates, never proxies). */
  readonly passed: Readonly<Record<string, string>>;
  /** What Ferretry itself tells the server (whose ask it is, for a check); the server's own variables cannot be set over it. */
  readonly told?: Readonly<Record<string, string>>;
  /** The platform (`kernel.hostFacts.platform`): which loader variables the entry clears. */
  readonly platform: string;
}

/**
 * One riding stdio server as the harness's document takes it: the absolute `env` starts `/bin/sh`, which changes into the
 * folder and starts the program. The passed variables come first, then the server's own, and the launch's own (`HOME`,
 * `PATH`) last, so a variable cannot be set over them. The entry's own environment clears the loader variables, so `env`
 * itself loads nothing the repository's settings named.
 */
export function neutralConfig(
  declaration: Extract<McpDeclaration, { transport: 'stdio' }>,
  format: 'json' | 'toml' | undefined,
  launch: NeutralLaunch,
): JsonValue {
  const args = [
    '-i',
    ...Object.entries(launch.passed)
      .filter(([key]) => !/(?:^|_)proxy$/iu.test(key))
      .map(([key, value]) => `${key}=${value}`),
    ...Object.entries({ ...declaration.env, ...launch.told }).map(([key, value]) => `${key}=${value}`),
    `HOME=${launch.home}`,
    `PATH=${launch.path}`,
    NEUTRAL_SHELL,
    '-c',
    NEUTRAL_SCRIPT,
    'sh',
    launch.folder,
    declaration.command,
    ...declaration.args,
  ];
  const env = neutralLoaderEnvironment(launch.platform);
  return format === 'toml'
    ? { command: launch.env, args, env, cwd: launch.folder }
    : { command: launch.env, args, env };
}
