/**
 * Whether a repository server is PLACE-ONLY (docs/mcp-scopes.md › Trust scopes › A server that runs a repository file). Pure.
 *
 * An approval is of one definition, but a definition that reaches a file of the repository (`node mcp/server.js`, `./bin/mcp`,
 * `uv run server.py`, `docker compose run mcp`, a Codex `cwd`) starts DIFFERENT code in every clone, branch and repository that
 * ships the same entry with a file of its own. A package runner (`npx`, `bunx`, `pnpm dlx`, `yarn dlx`, `uvx`, `pipx run`) does
 * the same through the files it reads from the folder it starts in (`node_modules/.bin`, `.npmrc`, `.yarnrc*`, `bunfig.toml`,
 * `uv.toml`, `pyproject.toml`, `package.json`). So the rule is an ALLOW-list: a repository server RIDES (its approval is good in
 * every branch, worktree and clone the scope covers) only when it is one of
 *
 * - (a) an address server (`url`): the definition is the whole thing (a `headersHelper` command is judged as (c));
 * - (c) an absolute binary outside the repository (by the folder as named AND by its real path), outside `/proc`, `/dev`, `/tmp`
 *   and the home of the checkout, that is not a runner of other programs, and that is given NO bare word: every argument is a flag
 *   (`-x`, `--x`, `--x=<value>`) or the value of one, and a value is a number, a URL or an absolute path outside the repository;
 *
 * and, for (c), an environment that points no tool at a path. EVERYTHING ELSE is place-only, a package runner included: approved
 * for the one place it was approved (this checkout, this branch) and asking again anywhere else. When unsure, place-only — the
 * code never lists what is dangerous, only what may ride.
 */
import { posix } from 'node:path';
import type { McpDeclaration } from '../inventory/declarations.ts';

/** An environment key that points a tool at a path, a configuration, an option or code. Case does not matter. */
const CODE_PATH_ENV =
  /^(?:HOME|XDG_.*|.*_HOME|.*CONFIG.*|.*RC.*|.*_OPTIONS|.*_OPTS|BUN_.*|BUNFIG.*|YARN_.*|PNPM_.*|COREPACK_.*|NPM_.*|UV_.*|PIP_.*|PYTHON.*|NODE_.*|PERL.*|RUBY.*|GEM_.*|BUNDLE_.*|CLASSPATH|JAVA_.*|LD_.*|DYLD_.*|BASH_ENV|ENV|ZDOTDIR|GIT_.*|PATH)$/iu;

/**
 * A program that is not itself the thing that runs: it launches, builds, fetches or orchestrates whatever the folder holds. A safety
 * net under the no-bare-word rule, never the rule: a program not listed here still rides only with flags and plain values.
 */
const HOST_RUNNERS =
  /^(?:node(?:js)?|bun|bunx|deno|npx|npm|pnpm|yarn|uvx?|pipx?|python[0-9.]*|pypy[0-9]*|poetry|pipenv|pdm|hatch|ruby|bundle|rake|perl|php|lua|java|dotnet|go|cargo|swift|zig|clj|clojure|lein|sbt|make|just|task|gradle|mvn|bazel|bazelisk|tsx|ts-node|sh|bash|zsh|dash|ksh|fish|busybox|toybox|env|xargs|time|timeout|nice|ionice|nohup|stdbuf|setsid|taskset|flock|unshare|nsenter|chroot|sudo|doas|su|runuser|exec|command|eval|source|script|expect|unbuffer|strace|ltrace|watch|entr|parallel|find|awk|[gmn]awk|sed|ssh|tmux|screen|systemd-run|pwsh|powershell|cmd|docker|podman|nerdctl|nix|nix-shell|nix-build|mise|asdf|direnv|devbox|flox)$/iu;

/** A variable of the person's environment that is a path or a place, not a value. */
const PLACE_VARIABLE = /(?:PWD|DIR|PATH|ROOT|CWD|FILE|FOLDER)/iu;

/** A flag: `-x`, `--x`, or `--x=<value>` (the value is captured). */
const FLAG = /^--?[a-z0-9][a-z0-9_-]*(?:=(.*))?$/iu;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const words = (text: string): readonly string[] => text.split(/\s+/u).filter(word => word !== '');

/** What the folder is known by: as named, and (when git proved it) by its real path. */
const tops = (root: string, top: string | undefined): readonly string[] => [
  ...new Set([root, ...(top === undefined ? [] : [top])].map(path => posix.normalize(path).replace(/(?<=.)\/+$/u, ''))),
];

const HOME = /^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/u;

/** Whether an absolute path may reach the repository: inside it by either spelling, a place that spells the working directory, or the checkout's home. */
function reachesRepository(path: string, roots: readonly string[]): boolean {
  const target = posix.normalize(path);
  const homes = roots.flatMap(root => HOME.exec(root)?.slice(0, 1) ?? []);
  return [...roots, ...homes, '/proc', '/dev', '/tmp', '/var/tmp'].some(
    place => place === '/' || target === place || target.startsWith(`${place}/`),
  );
}

/** A web address: never a `file:` one, and no scheme that spells one (`git+file://`). */
const isUrl = (text: string): boolean => /^(?:https?|wss?):\/\/[^\s$\\]+$/iu.test(text);

/** The only things a flag may be given: a number, a URL, or one absolute path outside the repository (no list of paths, no `$`). */
function isPlainValue(value: string, roots: readonly string[]): boolean {
  if (/^-?\d+(?:\.\d+)?$/u.test(value) || isUrl(value)) return true;
  return value.startsWith('/') && !/[$\\:;,]/u.test(value) && !reachesRepository(value, roots);
}

/** Whether every argument is a flag or the value of the flag before it, and every value is plain. A bare word is a relative path or a module name. */
function argumentsAreFlags(args: readonly string[], roots: readonly string[]): boolean {
  let valueFollows = false;
  for (const word of args) {
    const flag = FLAG.exec(word);
    if (flag === null) {
      if (!valueFollows || !isPlainValue(word, roots)) return false;
      valueFollows = false;
    } else {
      if (flag[1] !== undefined && !isPlainValue(flag[1], roots)) return false;
      valueFollows = flag[1] === undefined;
    }
  }
  return true;
}

/** Whether the environment points no tool at a path: no location, option or code key; each value one `${NAME}` reference or a literal with no `/`, `.`, `~`, `$`. */
function environmentIsPlain(env: Readonly<Record<string, string>>): boolean {
  return Object.entries(env).every(([key, value]) => {
    if (CODE_PATH_ENV.test(key)) return false;
    const name = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/u.exec(value.trim())?.[1];
    if (name !== undefined) return !PLACE_VARIABLE.test(name) && !CODE_PATH_ENV.test(name);
    return !/[/.~$\\]/u.test(value);
  });
}

/** (c): an absolute binary outside the repository, that runs no other program, given only flags and plain values. */
function commandRides(command: readonly string[], roots: readonly string[]): boolean {
  const program = command[0] ?? '';
  const name = posix.basename(program).replace(/\.(?:exe|cmd|bat)$/iu, '');
  if (!program.startsWith('/') || program.includes('$') || HOST_RUNNERS.test(name) || reachesRepository(program, roots))
    return false;
  return argumentsAreFlags(command.slice(1), roots);
}

/** Whether this server, started from `root` (whose real path is `top`), is place-only: it does not match what may ride. */
export function isPlaceOnly(declaration: McpDeclaration, root: string, top?: string): boolean {
  if (isRecord(declaration.raw) && 'cwd' in declaration.raw) return true;
  const roots = tops(root, top);
  if (declaration.transport !== 'stdio')
    return declaration.headersHelper !== undefined && !commandRides(words(declaration.headersHelper), roots);
  if (!environmentIsPlain(declaration.env)) return true;
  // Arguments are split into words as a person would read them, so a command line in one string is judged word by word.
  return !commandRides([...words(declaration.command), ...declaration.args.flatMap(words)], roots);
}

/** Whether a definition is place-only, asked once the real top of the folder is known (`undefined`: git does not know it). */
export type PlaceOnly = (top: string | undefined) => boolean;
