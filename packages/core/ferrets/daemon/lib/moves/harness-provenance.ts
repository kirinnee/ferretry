import { isHarnessCommand, isHarnessWords, isStatusLineWords, isToolsServerWords, programOf } from '@ferretry/std';
import { classifyProcessArgv } from './command-classifier.ts';
import { shellHeads } from './command-tables.ts';
import type { ProcRow } from './process-table.ts';
import { type InflightVerdict, verdictBlocksMove } from './verdict.ts';

/** Why a process in the pane's tree is the agent's own and therefore restarts with its CLI. */
type KnownProcessKind =
  | 'ferretry-tools'
  | 'status-line'
  | 'harness'
  | 'language-server'
  | 'configured-server'
  | 'tool-server'
  | 'job-attachment';

export interface KnownProcess {
  readonly kind: KnownProcessKind;
  /** The plain-words name the confirmation shows. */
  readonly label: string;
  /**
   * Set on the `fy job attach|run` process itself (not on the shell around it) when the keeper proved it: the job it
   * holds. The card lists these; the wrapper shells that only carry one stay quiet.
   */
  readonly attachment?: { readonly jobId: string; readonly jobName: string; readonly jobEnded?: true };
}

/** A tool server the project's own configuration asks the harness to start. */
export interface ConfiguredServer {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
}

/** Where a process's standard input and output lead (`pipe:[…]`, `socket:[…]`, a file), where the host can say. */
export interface ProcessLines {
  readonly stdin?: string | undefined;
  readonly stdout?: string | undefined;
  /** Every line its PARENT holds: the proof of who is at the other end. */
  readonly parentHolds?: ReadonlySet<string> | undefined;
  /** Whether it carries {@link CLAUDE_CALL_VARIABLE}; absent where that could not be read. */
  readonly claudeCall?: boolean | undefined;
}

/**
 * Claude Code gives this variable to every command of the agent (a call, one in the background, a monitor) and to none of the servers it
 * keeps for itself. A Claude that was itself started by a call hands it on to its servers too: they then count as work.
 */
export const CLAUDE_CALL_VARIABLE = 'CLAUDE_CODE_CHILD_SESSION';

export interface Provenance {
  /** The pane's own pid: everything the harness starts is below it. */
  readonly rootPid: number;
  /** What the pane's own process runs; absent where it could not be read. */
  readonly rootArgv?: string | undefined;
  /** The lines of the processes {@link unexplainedChildren} asked about, and of what the pane itself runs. */
  readonly lines?: ReadonlyMap<number, ProcessLines>;
  /** The CLI's binary name (`fy`), single-sourced by the composition root. */
  readonly binaryName: string;
  /** The arguments after the binary that start the tools server (`mcp serve`), as the fleet writes them into every runtime. */
  readonly toolsServerArguments: readonly string[];
  /** The subcommand the status line runs (`statusline`), as the fleet writes it into every Claude runtime. */
  readonly statuslineSubcommand: string;
  readonly configuredServers: readonly ConfiguredServer[];
}

const LANGUAGE_SERVERS = new Set(
  'typescript-language-server tsserver gopls rust-analyzer pyright pyright-langserver pylsp clangd lua-language-server nixd nil jdtls vscode-json-language-server vscode-css-language-server bash-language-server yaml-language-server'.split(
    ' ',
  ),
);

const basename = (word: string): string => word.split('/').at(-1) ?? '';
const stem = (word: string): string => basename(word).replace(/\.(?:[cm]?js|ts)$/, '');
const tokensOf = (argv: string): readonly string[] => argv.split(/\s+/).filter(Boolean);
/** A row's words, from the exact command line where the kernel gave it: a line break there parts two words. */
const wordsOf = (row: ProcRow): readonly string[] => tokensOf(row.command ?? row.argv);

const program = programOf;
const isHarnessCli = isHarnessWords;

export { isHarnessCommand };

function containsSequence(values: readonly string[], wanted: readonly string[]): boolean {
  if (wanted.length === 0) return false;
  for (let start = 0; start + wanted.length <= values.length; start++)
    if (wanted.every((word, offset) => values[start + offset] === word)) return true;
  return false;
}

/**
 * `npx -y foo-mcp` shows up as `npm exec foo-mcp`, so flags are ignored and the first positional
 * words are what must appear, in order. A server configured with no arguments is matched by program.
 */
function matchesConfigured(values: readonly string[], server: ConfiguredServer): boolean {
  const words = server.args.filter(word => !word.startsWith('-'));
  if (words.length > 0) return containsSequence(values.map(stem), words.map(stem));
  return stem(program(values)) === stem(server.command);
}

/** The language server a row runs: by its program's name, or by the package its script lies in (`…/node_modules/<name>/lib/cli.mjs`). */
function languageServer(values: readonly string[]): string | undefined {
  const target = program(values);
  const packaged = /\/node_modules\/([^/]+)\//u.exec(target)?.[1];
  return [stem(target), packaged].find(name => name !== undefined && LANGUAGE_SERVERS.has(name));
}

const isShell = (argv: string): boolean => shellHeads.has(basename(tokensOf(argv)[0] ?? '').replace(/^-/u, ''));
/** `-c`, or a cluster that carries it: `-lc`, `-ic`. */
const COMMAND_FLAG = /^-[a-z]*c[a-z]*$/u;

/** `zsh -c …`, `/bin/bash -lc …`: a shell handed one command line to run. */
export const isCommandShell = (argv: string): boolean =>
  isShell(argv) &&
  tokensOf(argv)
    .slice(1)
    .some(word => COMMAND_FLAG.test(word));

/** The helpers a ferret can have run something for it; a status line and a language server only ever work for themselves. */
const RUN_COMMANDS: ReadonlySet<KnownProcessKind> = new Set(['ferretry-tools', 'configured-server', 'tool-server']);

const TOOLS_SERVER: KnownProcess = { kind: 'ferretry-tools', label: 'The Ferretry tools server' };
const HARNESS: KnownProcess = { kind: 'harness', label: 'The agent’s own CLI' };

function identify(values: readonly string[], provenance: Provenance): KnownProcess | undefined {
  if (isToolsServerWords(values, provenance.binaryName, provenance.toolsServerArguments)) return TOOLS_SERVER;
  // Before the harness check: the person's own status line it chains can be named anything at all.
  if (isStatusLineWords(values, provenance.binaryName, provenance.statuslineSubcommand))
    return { kind: 'status-line', label: 'The agent’s status line' };
  if (isHarnessCli(values)) return HARNESS;
  const server = languageServer(values);
  if (server !== undefined) return { kind: 'language-server', label: `The ${server} language server` };
  const configured = provenance.configuredServers.find(server => matchesConfigured(values, server));
  return configured === undefined
    ? undefined
    : { kind: 'configured-server', label: `The “${configured.name}” tool server from the project config` };
}

/** What a row's own command line says would be lost if it ended now. */
const verdictOf = (row: ProcRow): InflightVerdict =>
  row.command === undefined ? classifyProcessArgv(row.argv, 'lossy') : classifyProcessArgv(row.command, 'exact');

/** Whether a program that has both lines to the harness is none of the agent's commands. */
type NoCommand = (own: ProcessLines) => boolean;

/**
 * The harnesses whose way with a command was LOOKED AT, by their program's name: Claude, which marks each command it runs, and Codex,
 * which never gives one both lines. Another harness may start its commands with a pipe on either side and no mark, so one that is not
 * here is not known, and what it runs is a job. A name in a path is enough, and the stricter one stands first.
 */
const LOOKED_AT: ReadonlyMap<string, NoCommand> = new Map<string, NoCommand>([
  ['claude', own => own.claudeCall === false],
  ['codex', () => true],
]);

/** What the harness above a row asks of it. A program between the two that has another name (a package's wrapped binary) is passed over. */
function harnessLookedAt(
  row: ProcRow,
  provenance: Provenance,
  byPid: ReadonlyMap<number, ProcRow>,
): NoCommand | undefined {
  const named = (words: readonly string[]): NoCommand | undefined =>
    isHarnessCli(words) ? [...LOOKED_AT].find(([name]) => program(words).includes(name))?.[1] : undefined;
  for (let above = byPid.get(row.ppid); above !== undefined; above = byPid.get(above.ppid)) {
    const found = named(wordsOf(above));
    if (found !== undefined) return found;
  }
  return named(tokensOf(provenance.rootArgv ?? ''));
}

/** The words with which a package manager fetches a program and runs it through a shell of its own (`npm exec x` opens `sh -c x`). */
const PACKAGE_STARTERS: Readonly<Record<string, readonly string[] | undefined>> = {
  npx: [],
  'npx-cli': [],
  pnpx: [],
  bunx: [],
  npm: ['exec', 'x'],
  'npm-cli': ['exec', 'x'],
  pnpm: ['dlx', 'exec'],
  yarn: ['dlx', 'exec'],
  bun: ['x'],
};

/** Whether a row is a package manager starting ONE program: the shells below it are that program's own, not commands for the ferret. */
function startsAPackage(row: ProcRow | undefined): boolean {
  if (row === undefined) return false;
  const words = wordsOf(row);
  // `bun x` is the runtime itself; everywhere else the runtime runs the manager's script.
  const target = basename(words[0] ?? '') === 'bun' && words[1] === 'x' ? 'bun' : stem(program(words));
  const verbs = PACKAGE_STARTERS[target];
  if (verbs === undefined) return false;
  if (verbs.length === 0) return true;
  const at = target === 'bun' ? 0 : words.indexOf(program(words));
  const verb = words.slice(at + 1).find(word => !word.startsWith('-'));
  return verb !== undefined && verbs.includes(verb);
}

/** A shell that waits for commands and runs none of its own: what stands below it is a command somebody gave it. */
const isIdleShell = (row: ProcRow | undefined): boolean =>
  row !== undefined && isShell(row.argv) && verdictOf(row) === 'safe_to_kill';

/**
 * Whether what a tool server started is work FOR THE FERRET, which its server must not hide: anything that would leave something half
 * done, and whatever a SHELL runs that the gate would hold for anywhere else, a script nobody knows included. A shell handed one
 * command often gives its place to it: `bash -c './release.sh'` stands in the table as `/bin/sh ./release.sh`, so a shell that runs a
 * file is a command like one that was handed text. A program with no shell to be seen that nobody knows cannot be told from the
 * server's own helper (a browser), also when a shell gave it its place: it stays the server's.
 */
function isWorkOfTheFerret(
  row: ProcRow,
  parent: ProcRow | undefined,
  provenance: Provenance,
  startsItself: boolean,
): boolean {
  const verdict = verdictOf(row);
  if (verdict === 'destructive_to_interrupt') return true;
  if (!verdictBlocksMove(verdict) || startsItself) return false;
  // A package puts a script before our own client, so the fresh tools server below an old one can be a shell.
  if (isToolsServerWords(wordsOf(row), provenance.binaryName, provenance.toolsServerArguments)) return false;
  return isShell(row.argv) || isIdleShell(parent);
}

/** No harness lets a hook run longer than this unless the person says so; a program that has is no hook. */
const HOOK_LIMIT_SECONDS = 600;
const isLine = (link: string | undefined): boolean => link !== undefined && /^(?:pipe|socket):/u.test(link);

/**
 * Whether the parent holds the other end of a line. The two ends of a pipe are one number. A runtime such as Node or Bun gives its
 * child one of a PAIR of sockets instead, which the kernel numbers one after the other when it makes them.
 */
function isAtTheOtherEnd(link: string | undefined, parentHolds: ReadonlySet<string> | undefined): boolean {
  const [, kind, number] = /^(pipe|socket):\[(\d+)\]$/u.exec(link ?? '') ?? [];
  if (parentHolds === undefined || number === undefined) return false;
  if (kind === 'pipe') return parentHolds.has(`pipe:[${number}]`);
  return [1, -1].some(step => parentHolds.has(`socket:[${String(Number(number) + step)}]`));
}

/**
 * A program the harness TALKS TO, by the evidence of its two lines: a tool server hears the harness on its standard input and
 * answers on its standard output, so the harness itself holds the other end of both. A command of the agent's seldom has both: Codex
 * gives it a terminal or no input at all, Claude mostly writes its output to a file ({@link harnessLookedAt}: no other harness was
 * looked at, and below one nothing is known by its lines). That matters because a shell often gives its place to
 * the last command it runs, so "a child of the harness that is no shell" is just as often a `git push`, and the last program of a
 * `make | tee log` hears another program, not the harness. A wrong yes would end a job without a word: in doubt it is a job.
 *
 * - Below Claude the lines are not enough: a monitor's command can have both. So it must also be free of the mark Claude gives to
 *   every command ({@link CLAUDE_CALL_VARIABLE}), and where that cannot be read it is a job.
 * - The one that holds BOTH lines the pane's own process was started with is the agent itself behind its launcher. With only the
 *   first of them it is a command that was given no input of its own: work.
 * - A shell handed a command is a call or a hook, never a server.
 * - A hook that gave its place away looks like a server while it runs, so a program that would leave something half done must first
 *   have outlived a hook.
 */
function byItsLines(
  row: ProcRow,
  provenance: Provenance,
  byPid: ReadonlyMap<number, ProcRow>,
): KnownProcess | undefined {
  const own = provenance.lines?.get(row.pid);
  if (own === undefined || !isLine(own.stdin) || !isLine(own.stdout)) return undefined;
  if (harnessLookedAt(row, provenance, byPid)?.(own) !== true) return undefined;
  const pane = provenance.lines?.get(provenance.rootPid);
  if (own.stdin === pane?.stdin) return own.stdout === pane?.stdout ? HARNESS : undefined;
  // The pane's own shell is no harness: what it is joined to is a pipeline.
  if (row.ppid === provenance.rootPid && isShell(provenance.rootArgv ?? 'sh')) return undefined;
  if (![own.stdin, own.stdout].every(link => isAtTheOtherEnd(link, own.parentHolds))) return undefined;
  if (verdictOf(row) === 'destructive_to_interrupt' && row.startedSecondsAgo <= HOOK_LIMIT_SECONDS) return undefined;
  return { kind: 'tool-server', label: 'A tool server the agent keeps' };
}

/**
 * The programs between a pane that runs a SHELL and the harness it leads to: a start script, a person's own launcher. The agent
 * is not the shell, so it must be below, and what stands in between only carries it. A pane that runs the harness itself has none,
 * and a chain through a shell that was handed a command is a call of the agent's, not a launcher.
 */
function launchers(
  rows: readonly ProcRow[],
  provenance: Provenance,
  byPid: ReadonlyMap<number, ProcRow>,
): ReadonlySet<number> {
  const found = new Set<number>();
  if (provenance.rootArgv === undefined || !isShell(provenance.rootArgv)) return found;
  const first = rows.find(row => isHarnessCli(wordsOf(row)));
  for (let above = byPid.get(first?.ppid ?? 0); above !== undefined; above = byPid.get(above.ppid)) {
    if (isCommandShell(above.argv)) return new Set();
    found.add(above.pid);
  }
  return found;
}

/**
 * The processes in a pane's tree that are the agent's OWN, found by where they came from.
 *
 * A name alone never qualifies: the row must also be a child of the pane or of a harness (a CLI the pane runs). A `codex` the agent
 * launched through a tool call is parented by that shell and stays unclassified — work the agent started is not the
 * harness's own. A child of a recognised helper (the `node` an `npx` server spawns, a browser) is inherited, because it was started on
 * the helper's behalf. A tool server can also run a command FOR THE FERRET (an apply, a push, a script nobody knows), so such a child
 * is not hidden by its parent: it stands for itself, and so does what it starts ({@link isWorkOfTheFerret}).
 *
 * THE TOOLS SERVER IS THE EXCEPTION: `fy mcp serve` is recognised below ANY program that is no shell. Only a harness starts one, so
 * one below a harness nobody recognised (a wrapper's, or one the agent started) is that harness's, never a job of its own; what
 * holds the move there is the program above it. One in the agent's own shell stays the agent's (and holds nothing either: the
 * classifier says so).
 *
 * `rows` must list parents before children, which {@link descendantsOf} guarantees.
 */
export function identifyKnownProcesses(
  rows: readonly ProcRow[],
  provenance: Provenance,
): ReadonlyMap<number, KnownProcess> {
  const known = new Map<number, KnownProcess>();
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const carrying = launchers(rows, provenance, byPid);
  // The shells between a package manager and the program it starts: `sh -c search-mcp`, and the script `.bin/search-mcp` below it.
  const starting = new Set<number>();
  for (const row of rows) {
    const parent = known.get(row.ppid);
    if (parent !== undefined && parent.kind !== 'harness') {
      const above = byPid.get(row.ppid);
      if (isShell(row.argv) && (starting.has(row.ppid) || startsAPackage(above))) starting.add(row.pid);
      if (!RUN_COMMANDS.has(parent.kind) || !isWorkOfTheFerret(row, above, provenance, starting.has(row.pid)))
        known.set(row.pid, parent);
      continue;
    }
    if (row.ppid === provenance.rootPid || parent?.kind === 'harness') {
      const found = carrying.has(row.pid)
        ? HARNESS
        : (identify(wordsOf(row), provenance) ?? byItsLines(row, provenance, byPid));
      if (found !== undefined) known.set(row.pid, found);
      continue;
    }
    if (
      !isShell(byPid.get(row.ppid)?.argv ?? '') &&
      isToolsServerWords(wordsOf(row), provenance.binaryName, provenance.toolsServerArguments)
    )
      known.set(row.pid, TOOLS_SERVER);
  }
  return known;
}

/** The children of the pane and of its harness that nothing explained yet: the ones whose lines are worth reading. */
export function unexplainedChildren(
  rows: readonly ProcRow[],
  rootPid: number,
  known: ReadonlyMap<number, KnownProcess>,
): readonly number[] {
  return rows
    .filter(row => !known.has(row.pid) && (row.ppid === rootPid || known.get(row.ppid)?.kind === 'harness'))
    .filter(row => !isCommandShell(row.argv))
    .map(row => row.pid);
}
