/**
 * Whether a repository server is PLACE-ONLY (docs/mcp-scopes.md › Trust scopes › A server that runs a repository file). Pure.
 *
 * An approval is of one definition, but a definition that reaches a file of the repository (`node mcp/server.js`, `./bin/mcp`,
 * `uv run server.py`, `docker compose run mcp`, a Codex `cwd`) starts DIFFERENT code in every clone, branch and repository that
 * ships the same entry with a file of its own. So the rule is an ALLOW-list: a repository server RIDES (its approval is good in
 * every branch, worktree and clone the scope covers) only when it is one of
 *
 * - (a) an address server (`url`): the definition is the whole thing (a `headersHelper` command is judged as (b) or (c));
 * - (b) a package fetched from a registry by a plain or pinned name — `npx`/`bunx`/`pnpm dlx`/`yarn dlx`/`uvx`/`pipx run`
 *   `<pkg>` — given no path, no `$`, no flag that loads local code;
 * - (c) an absolute binary outside the repository (by the folder as named AND by its real path), outside `/proc`, `/dev`,
 *   `/tmp` and the home of the checkout, given no path into the repository, no `$`, no relative path;
 *
 * and, for (b) and (c), no environment key that points code at a path. EVERYTHING ELSE is place-only: approved for the one place
 * it was approved (this checkout, this branch) and asking again anywhere else. When unsure, place-only — the code never lists
 * what is dangerous, only what may ride.
 */
import { posix } from 'node:path';
import type { McpDeclaration } from '../inventory/declarations.ts';

/** An environment key that points a program at code by a path or an option (any value). */
const CODE_PATH_ENV =
  /^(?:PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|NODE_PATH|NODE_OPTIONS|PERL5LIB|PERL5OPT|RUBYLIB|RUBYOPT|CLASSPATH|JAVA_TOOL_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_.*|BASH_ENV|ENV|ZDOTDIR|GIT_.*|NPM_CONFIG_.*|UV_.*|PIP_.*)$/iu;

/** A program that is not itself a package runner: it still builds, runs or orchestrates whatever the repository holds. */
const HOST_RUNNERS =
  /^(?:node(?:js)?|bun|deno|python[0-9.]*|pypy[0-9]*|uv|poetry|pipenv|pdm|hatch|ruby|bundle|rake|perl|php|lua|java|dotnet|go|cargo|swift|zig|clj|clojure|lein|sbt|make|just|task|gradle|mvn|bazel|bazelisk|npm|pnpm|yarn|tsx|ts-node|sh|bash|zsh|dash|ksh|fish|env|xargs|time|nice|nohup|sudo|doas|exec|pwsh|powershell|cmd|docker|podman|nerdctl|nix|nix-shell|nix-build|mise|asdf|direnv|devbox|flox)$/iu;

/** What a package runner is given before the package: the words that fetch and nothing else. */
const RUNNERS: Readonly<Record<string, { readonly verb?: string; readonly flags: ReadonlySet<string> }>> = {
  npx: { flags: new Set(['-y', '--yes', '-q', '--quiet', '--silent']) },
  bunx: { flags: new Set(['-y', '--yes', '--silent']) },
  pnpm: { verb: 'dlx', flags: new Set(['--silent']) },
  yarn: { verb: 'dlx', flags: new Set(['-q', '--quiet']) },
  uvx: { flags: new Set(['-q', '--quiet', '--isolated', '--no-progress']) },
  pipx: { verb: 'run', flags: new Set(['-q', '--quiet', '--no-cache']) },
};

/** A flag that loads local code, wherever it stands in a package runner's line. */
const LOADS_CODE =
  /^(?:-r|-p|-e|--require|--import|--loader|--experimental-loader|--prefix|--package|--from|--with-editable|--editable|--cwd|--directory|--project)(?:=|$)/iu;

/** `name`, `@scope/name`, each with an optional version (`@1.2.3`, `==1.2.3`): nothing that is a path, a URL or a local source. */
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?([a-z0-9][a-z0-9._~-]*)(?:(?:@|[=<>~!]=?)[a-z0-9._^~<>=*+|!,-]+)?$/iu;

/** A bare name that looks like a file (`server.py`). */
const FILE_LIKE = /\.[a-z][a-z0-9]{0,7}$/iu;

/** A variable of the person's environment that is a path or a place, not a value. */
const PLACE_VARIABLE = /(?:PWD|DIR|PATH|ROOT|CWD|FILE|FOLDER)/iu;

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

const isUrl = (text: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//iu.test(text) && !/^file:/iu.test(text);

/** Whether one word (a flag, `--flag=value`, `KEY=value`, `a:b`) names nothing of the repository: no `$`, no relative path, no file-looking name. */
function wordIsPlain(word: string, roots: readonly string[], absolute: boolean): boolean {
  if (word.includes('$') || word.includes('\\')) return false;
  if (isUrl(word)) return true;
  return word.split(/[=:,;]/u).every(piece => {
    if (piece === '' || piece.startsWith('-')) return true;
    if (isUrl(piece)) return true;
    if (piece.startsWith('/')) return absolute && !reachesRepository(piece, roots);
    return !(
      piece === '.' ||
      piece === '..' ||
      piece.startsWith('~') ||
      piece.startsWith('.') ||
      piece.includes('/') ||
      FILE_LIKE.test(piece)
    );
  });
}

/** Whether the environment holds nothing that points code at a path: no code-path key, no `$` but one bare reference, no path. */
function environmentIsPlain(env: Readonly<Record<string, string>>, roots: readonly string[]): boolean {
  return Object.entries(env).every(([key, value]) => {
    if (CODE_PATH_ENV.test(key)) return false;
    const reference = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/u.exec(value.trim());
    if (reference !== null) return !PLACE_VARIABLE.test(reference[1] ?? '');
    return words(value).every(word => wordIsPlain(word, roots, true));
  });
}

/** (b): a package runner, a plain or pinned package, and arguments that name nothing local. */
function ridesAsPackage(rest: readonly string[], runner: (typeof RUNNERS)[string], roots: readonly string[]): boolean {
  let at = 0;
  if (runner.verb !== undefined) {
    if (rest[0] !== runner.verb) return false;
    at = 1;
  }
  while (rest[at]?.startsWith('-') === true) {
    if (!runner.flags.has(rest[at] ?? '')) return false;
    at += 1;
  }
  const spec = rest[at] ?? '';
  const name = PACKAGE.exec(spec)?.[1];
  if (name === undefined || FILE_LIKE.test(name)) return false;
  // What the package itself is given: no path, no `$`, no flag that loads local code (a registry package's own content is the residual).
  return rest.slice(at + 1).every(word => !LOADS_CODE.test(word) && wordIsPlain(word, roots, false));
}

/** (c): an absolute binary outside the repository, given nothing that reaches into it. */
function ridesAsHostBinary(command: readonly string[], roots: readonly string[]): boolean {
  const program = command[0] ?? '';
  const name = posix.basename(program).replace(/\.(?:exe|cmd|bat)$/iu, '');
  if (!program.startsWith('/') || program.includes('$') || HOST_RUNNERS.test(name) || reachesRepository(program, roots))
    return false;
  return command.slice(1).every(word => wordIsPlain(word, roots, true));
}

/** Whether one command line may ride: (b) or (c). */
function commandRides(command: readonly string[], roots: readonly string[]): boolean {
  const program = command[0] ?? '';
  const name = posix
    .basename(program)
    .replace(/\.(?:exe|cmd|bat)$/iu, '')
    .toLowerCase();
  const runner = RUNNERS[name];
  if (runner === undefined) return ridesAsHostBinary(command, roots);
  // A runner is a bare name or an absolute path outside the repository, never a relative one.
  if (program.includes('/') && (!program.startsWith('/') || program.includes('$') || reachesRepository(program, roots)))
    return false;
  return ridesAsPackage(command.slice(1), runner, roots);
}

/** Whether this server, started from `root` (whose real path is `top`), is place-only: it does not match what may ride. */
export function isPlaceOnly(declaration: McpDeclaration, root: string, top?: string): boolean {
  if (isRecord(declaration.raw) && 'cwd' in declaration.raw) return true;
  const roots = tops(root, top);
  if (declaration.transport !== 'stdio')
    return declaration.headersHelper !== undefined && !commandRides(words(declaration.headersHelper), roots);
  if (!environmentIsPlain(declaration.env, roots)) return true;
  // Arguments are split into words as a person would read them, so a command line in one string is judged word by word.
  return !commandRides([...words(declaration.command), ...declaration.args.flatMap(words)], roots);
}

/** Whether a definition is place-only, asked once the real top of the folder is known (`undefined`: git does not know it). */
export type PlaceOnly = (top: string | undefined) => boolean;
