/**
 * Whether a repository server RUNS A FILE OF THE REPOSITORY (docs/mcp-scopes.md › Trust scopes › A server that runs a
 * repository file). Pure.
 *
 * An approval is of one definition, but a definition that names a file of the repository (`node mcp/server.js`, `./bin/mcp`,
 * `uv run server.py`, a Codex `cwd`) starts DIFFERENT code in every clone, branch and repository that ships the same entry
 * with a file of its own. So such a server is PLACE-ONLY: its approval is good only in the place it was made (this checkout,
 * this branch) and anywhere else it asks again. The rule is conservative on purpose — when unsure, place-only:
 *
 * - a `cwd`, a relative path anywhere in the command, arguments or environment, an absolute path inside the repository, or a
 *   bare name that looks like a file (`server.py`);
 * - a program that runs or builds whatever the repository holds (`node`, `python`, `uv`, `bun`, `deno`, `npm`, `make`, a shell…),
 *   with or without such an argument;
 * - for an address server, a `headersHelper` command judged the same way.
 *
 * What is NOT caught is declared in the docs: a package fetched by name (`npx pkg`, `uvx pkg`) and a binary found on PATH run
 * whatever that name resolves to on the machine, and a repository's own `.npmrc` or `node_modules` can change that.
 */
import { posix } from 'node:path';
import type { McpDeclaration } from '../inventory/declarations.ts';

/** Programs that run, build or test whatever the repository holds. */
const RUNNERS =
  /^(?:node(?:js)?|bun|deno|python[0-9.]*|pypy[0-9]*|uv|poetry|pipenv|ruby|bundle|perl|php|lua|java|dotnet|go|cargo|make|just|task|gradle|mvn|npm|pnpm|yarn|tsx|ts-node|sh|bash|zsh|dash|ksh|fish|env|xargs|time|nice|nohup|sudo|exec|pwsh|powershell|cmd)$/iu;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const words = (text: string): readonly string[] => text.split(/\s+/u).filter(word => word !== '');

/** Whether one piece of a command line names something inside the repository, or may. */
function insideRepository(piece: string, root: string): boolean {
  if (piece === '' || piece.startsWith('-') || piece.startsWith('@')) return false;
  if (piece.startsWith('/')) {
    const path = posix.normalize(piece);
    return path === root || path.startsWith(`${root}/`);
  }
  return (
    piece === '.' ||
    piece === '..' ||
    piece.startsWith('~') ||
    piece.includes('/') ||
    (/\.[A-Za-z][A-Za-z0-9]{0,7}$/u.test(piece) && !piece.includes('@'))
  );
}

/** Whether a word of a command line (a path, `--flag=path`, `KEY=path`, `a:b`) names something inside the repository. */
function wordInside(word: string, root: string): boolean {
  if (word.includes('://')) return false;
  return word.split(/[=:,;]/u).some(piece => insideRepository(piece, root));
}

/** One command line, judged: its program, and what it is given. */
function commandRunsRepoFile(command: readonly string[], rest: readonly string[], root: string): boolean {
  const program = command[0] ?? '';
  const name = posix.basename(program).replace(/\.(?:exe|cmd|bat)$/iu, '');
  if (insideRepository(program, root) || RUNNERS.test(name)) return true;
  return [...command.slice(1), ...rest].some(word => wordInside(word, root));
}

/** Whether this server, started from `root`, runs a file of that repository (so its approval is good only where it was made). */
export function runsRepoFile(declaration: McpDeclaration, root: string): boolean {
  const top = posix.normalize(root).replace(/(?<=.)\/+$/u, '');
  if (isRecord(declaration.raw) && 'cwd' in declaration.raw) return true;
  if (declaration.transport !== 'stdio')
    return declaration.headersHelper !== undefined && commandRunsRepoFile(words(declaration.headersHelper), [], top);
  const environment = Object.values(declaration.env).flatMap(words);
  return commandRunsRepoFile(words(declaration.command), [...declaration.args.flatMap(words), ...environment], top);
}
