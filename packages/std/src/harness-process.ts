/**
 * WHAT A HARNESS'S PROCESSES LOOK LIKE FROM OUTSIDE — two facts the move gate (Ferrets) and the job keeper (Terminals)
 * must read the same way, so they are owned once here (fact-ownership: two programs must agree on one fact).
 *
 * - {@link claudeTaskId}: Claude Code writes the stdout of EVERY Bash tool call (foreground ones too) to `…/tasks/<id>.output`, so a
 *   path like that proves nothing about whether a call was backgrounded; the id is what
 *   ties a process to the harness's own task record (the Processes tab, a kept job's attachment).
 * - {@link isHarnessCommand}: whether a command line runs a harness CLI (`claude`, `codex`, a wrapper named after one, or
 *   the script a JavaScript runtime was handed). It is how an attachment's harness is found among its ancestors.
 * - {@link isToolsServerWords} and {@link isStatusLineWords}: the two programs of Ferretry's own that every harness is launched with.
 *   The gate and the Processes tab must agree that neither is the agent's work.
 *
 * Pure: no IO, no clock.
 */

const RUNTIMES = new Set(['node', 'nodejs', 'bun', 'deno']);
const HARNESS_NAME = /^\.?(claude|codex)(-[\w.-]+)?$/;
const HARNESS_PATH = /\/(@anthropic-ai\/claude-code|@openai\/codex)\//;

const basename = (word: string): string => word.split('/').at(-1) ?? '';
const stem = (word: string): string => basename(word).replace(/\.(?:[cm]?js|ts)$/, '');

/** The Claude Code task id a path names (`…/tasks/<id>.output`), or `undefined`. One rule for the CLI, the gate and the Processes view. */
export function claudeTaskId(path: string): string | undefined {
  return /\/tasks\/([A-Za-z0-9_-]{1,64})\.output$/u.exec(path)?.[1];
}

/** The program a command line runs: the script when a JavaScript runtime was handed one, else the head word. */
export function programOf(values: readonly string[]): string {
  const head = values[0] ?? '';
  if (!RUNTIMES.has(basename(head))) return head;
  return values.slice(1).find(value => !value.startsWith('-')) ?? head;
}

/** Whether these words (a command line, split) run a harness CLI. */
export function isHarnessWords(values: readonly string[]): boolean {
  const target = programOf(values);
  return HARNESS_NAME.test(stem(target)) || HARNESS_PATH.test(target);
}

/** Whether a command line runs a harness CLI (`claude`, `codex`, a wrapper named after one, or its script). */
export function isHarnessCommand(argv: string): boolean {
  return isHarnessWords(argv.split(/\s+/u).filter(Boolean));
}

/**
 * Whether these words (a command line, split) run `<binary> job attach|run …`, however the binary was spelled: `fy`,
 * `/nix/store/…/bin/fy`, `bun …/fy.ts`. It is the ONE reading of "this process is a job attachment's program", shared by
 * the keeper (which refuses to register any other process as an attachment) and the move gate (which refuses to trust any
 * other row). THE ARGV IS NECESSARY, NEVER SUFFICIENT: anything can be named like this, so the keeper's registry entry is
 * still the proof; this only keeps an unrelated program from being registered as one.
 */
export function isJobAttachWords(values: readonly string[], binaryName: string): boolean {
  const verb = jobVerb(values, binaryName);
  return verb === 'attach' || verb === 'run';
}

/** The verb of a `<binary> job <verb>` call; `undefined` for any other program. */
function jobVerb(values: readonly string[], binaryName: string): string | undefined {
  // The binary is the PROGRAM: the first word, or the script a JavaScript runtime was handed (`bun …/fy.ts`).
  // `echo fy job attach` is not.
  const at = values.findIndex(value => stem(value) === binaryName);
  const asProgram = at === 0 || (at === 1 && RUNTIMES.has(basename(values[0] ?? '')));
  return asProgram && values[at + 1] === 'job' ? values[at + 2] : undefined;
}

/**
 * Which kept job a command line STARTS: its `--name`, or the job's own command where it gives none; `undefined` when it starts none (one that
 * only attaches). A call as it was typed and the process it became answer the same: blanks and quotes, which the process has lost, do not count.
 */
export function startedJob(argv: string, binaryName: string): string | undefined {
  const values = argv.split(/\s+/u).filter(Boolean);
  if (jobVerb(values, binaryName) !== 'run') return undefined;
  const end = values.indexOf('--');
  const own = values.slice(0, end === -1 ? undefined : end).join(' ');
  const name = /\s--name[\s=](\S+)/u.exec(own)?.[1];
  const plain = (words: string): string => words.replaceAll(/[\s'"\\]/gu, '');
  return name === undefined ? `-- ${plain(values.slice(end + 1).join(''))}` : plain(name);
}

/** {@link isJobAttachWords} for a command line as one string. */
export function isJobAttachCommand(argv: string, binaryName: string): boolean {
  return isJobAttachWords(argv.split(/\s+/u).filter(Boolean), binaryName);
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish']);

/** A word as the shell would read it: a process list shows `sh -c 'fy' statusline` with the quotes the command was written with. */
const unquoted = (word: string): string => word.replace(/^'(.*)'$/u, '$1');

/**
 * Whether a word names the client: `fy`, `/nix/store/…/bin/fy`, `fy.ts`, the `.fy-wrapped` a Nix package leaves beside its launcher,
 * or a preview's own copy (`fy5`).
 */
function isClient(word: string, binaryName: string): boolean {
  const name = stem(unquoted(word)).replace(/^\.(.+)-wrapped$/u, '$1');
  return name === binaryName || (name.startsWith(binaryName) && /^\d+$/u.test(name.slice(binaryName.length)));
}

/**
 * Whether these words run Ferretry's tools server, `<fy> mcp serve`, as their own PROGRAM: the binary itself, the script a JavaScript
 * runtime was handed (whatever flags the runtime has), or the launcher script a package puts before the binary (`bash -e …/fy`).
 * `echo fy mcp serve` is not, and neither is a shell that was handed the words with `-c`.
 */
export function isToolsServerWords(
  values: readonly string[],
  binaryName: string,
  toolsServerArguments: readonly string[],
): boolean {
  const at = values.findIndex(value => isClient(value, binaryName));
  if (at === -1 || !toolsServerArguments.every((word, offset) => values[at + 1 + offset] === word)) return false;
  if (at === 0) return true;
  const head = basename(values[0] ?? '');
  const between = values.slice(1, at);
  if (RUNTIMES.has(head)) return between.every(word => word.startsWith('-') || word === 'run');
  return SHELLS.has(head) && between.every(word => word.startsWith('-') && !word.includes('c'));
}

/**
 * Whether these words are Claude's `statusLine.command` or the `<fy> statusline` it starts. Claude runs the command through
 * `sh -c` after every turn. Every Claude ferret's is the script claude-code writes (`usageStatusLine`), whose last word but the
 * chained line of the person's is `… '<fy>' statusline`; an older one is just `'<fy>' statusline [--then …]`. In a script the pair
 * counts only where a command stands: after the login it is handed, or first. Where the list prints a line break as `?`, the word
 * after it is stuck to the subcommand.
 */
export function isStatusLineWords(
  values: readonly string[],
  binaryName: string,
  statuslineSubcommand: string,
): boolean {
  const at = values.findIndex(
    (value, index) => isClient(value, binaryName) && values[index + 1]?.split('?')[0] === statuslineSubcommand,
  );
  if (at === -1) return false;
  if (at === 0 || (at === 1 && RUNTIMES.has(basename(values[0] ?? '')))) return true;
  if (!SHELLS.has(basename(values[0] ?? '')) || !/^-[a-z]*c$/u.test(values[1] ?? '')) return false;
  return at === 2 || values.slice(2, at).some(word => word.startsWith('FY_CREDENTIAL='));
}
