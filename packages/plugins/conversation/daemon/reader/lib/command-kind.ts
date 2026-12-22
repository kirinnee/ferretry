/**
 * WHAT A SHELL COMMAND IS FOR, as one fixed word: test, typecheck, lint, build, install, git, ci, sleep, ferret, search or read.
 * Pure: it reads a MASKED command line and returns the word, or nothing when the command is none of these. The command
 * itself never leaves the reader.
 *
 * It looks at the real VERB of each simple command: past `cd x &&`, `nice`, `env A=b`, `direnv exec .`, `timeout 60`,
 * `bash -c '…'`, `npx` and the like, and in a chain (`;`, `&&`, `||`, `|`, newline, a loop body) every command is looked at and
 * the kind that WAITS longest wins ({@link ORDER}). Quoted text is one word and is never run: `echo "bun test"`, a commit
 * message and a heredoc body count for nothing, while the script after `-c` is a command line and is read.
 */
import type { ContextCommandKind } from '../../../contract/index.ts';

/** The kinds, the one that usually waits longest first: a chain takes the first of these any command in it has. */
const ORDER: readonly ContextCommandKind[] = [
  'ci',
  'ferret',
  'test',
  'build',
  'typecheck',
  'lint',
  'sleep',
  'install',
  'git',
  'search',
  'read',
];

/** The most characters read of one command line, and how deep `bash -c '…'` is followed. */
const MAX_CHARS = 20_000;
const MAX_DEPTH = 3;

interface Word {
  readonly text: string;
}

/** Words of one line, grouped into simple commands. A quoted string is one word; `$(…)` and backticks are part of their word. */
function simpleCommands(source: string): readonly (readonly Word[])[] {
  const commands: Word[][] = [];
  let words: Word[] = [];
  let current = '';
  let started = false;
  const endWord = (): void => {
    if (started) words.push({ text: current });
    current = '';
    started = false;
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  const heredocs: string[] = [];
  const text = source.length > MAX_CHARS ? source.slice(0, MAX_CHARS) : source;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    if (char === '\\') {
      current += text[at + 1] ?? '';
      started = true;
      at += 1;
    } else if (char === "'" || char === '"') {
      const close = char;
      started = true;
      for (at += 1; at < text.length && text[at] !== close; at += 1) {
        if (close === '"' && text[at] === '\\') at += 1;
        current += text[at] ?? '';
      }
    } else if (char === '$' && text[at + 1] === '(') {
      // A command substitution is one word: what it runs is not this line's command.
      let depth = 0;
      started = true;
      for (; at < text.length; at += 1) {
        if (text[at] === '(') depth += 1;
        else if (text[at] === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
    } else if (char === '`') {
      started = true;
      for (at += 1; at < text.length && text[at] !== '`'; at += 1);
    } else if (char === '#' && !started) {
      for (; at < text.length && text[at] !== '\n'; at += 1);
      at -= 1;
    } else if (char === '<' && text[at + 1] === '<' && text[at + 2] !== '<') {
      // A heredoc: its body, up to the delimiter line, is data.
      const delimiter = /^<<-?\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/u.exec(text.slice(at));
      if (delimiter !== null) {
        heredocs.push(delimiter[1] ?? delimiter[2] ?? delimiter[3] ?? '');
        at += delimiter[0].length - 1;
        endWord();
      }
    } else if (char === '\n') {
      endCommand();
      const delimiter = heredocs.shift();
      if (delimiter !== undefined) {
        const end = new RegExp(`^[\\t ]*${delimiter.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}[\\t ]*$`, 'mu').exec(
          text.slice(at + 1),
        );
        at = end === null ? text.length : at + 1 + end.index + end[0].length;
      }
    } else if (
      char === ';' ||
      char === '&' ||
      char === '|' ||
      char === '(' ||
      char === ')' ||
      char === '{' ||
      char === '}'
    ) {
      // `{` and `}` only separate when they stand alone (`{ a; }`), never inside `${A}` or `a{1,2}`.
      if ((char === '{' || char === '}') && (started || (text[at + 1] ?? ' ').trim() !== '')) {
        current += char;
        started = true;
      } else endCommand();
    } else if (char === ' ' || char === '\t' || char === '\r') endWord();
    else {
      current += char;
      started = true;
    }
  }
  endCommand();
  return commands;
}

const LOOP_WORDS = new Set(['until', 'while', 'for', 'do', 'done', 'then', 'else', 'elif', 'fi', 'if', 'in', '!']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const DURATION = /^\d+(?:\.\d+)?[smhd]?$/u;
/** Programs that run the program after them, and the options of each that take a value. */
const WRAPPERS: Readonly<Record<string, ReadonlySet<string>>> = {
  nice: new Set(['-n', '--adjustment']),
  ionice: new Set(['-c', '-n', '-p', '-P', '-u']),
  nohup: new Set(),
  time: new Set(['-f', '-o']),
  command: new Set(),
  exec: new Set(['-a']),
  builtin: new Set(),
  setsid: new Set(),
  stdbuf: new Set(['-i', '-o', '-e']),
  caffeinate: new Set(['-t', '-w']),
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '-C', '-S']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  npx: new Set(['-p', '--package', '-c']),
  bunx: new Set(['-p', '--package']),
  pnpx: new Set(),
  uvx: new Set(['--from', '--with']),
};
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

const base = (word: string): string => word.split('/').at(-1) ?? word;

/** The words of one simple command with every wrapper taken off; a `-c` script is returned for the caller to read as a line. */
function unwrapped(words: readonly Word[]): { readonly argv: readonly string[]; readonly script?: string } {
  let at = 0;
  const texts = words.map(word => word.text);
  for (let guard = 0; guard < 64 && at < texts.length; guard += 1) {
    const word = texts[at] as string;
    const name = base(word);
    if (ASSIGNMENT.test(word) || LOOP_WORDS.has(word)) at += 1;
    else if (Object.hasOwn(WRAPPERS, name)) {
      const valued = WRAPPERS[name] as ReadonlySet<string>;
      at += 1;
      for (; at < texts.length; at += 1) {
        const option = texts[at] as string;
        if (valued.has(option)) at += 1;
        else if (name === 'nice' && /^-\d+$/u.test(option)) continue;
        else if (name === 'env' && ASSIGNMENT.test(option)) continue;
        else if (!option.startsWith('-')) break;
      }
      if (name === 'timeout' && DURATION.test(texts[at] ?? '')) at += 1;
    } else if (name === 'direnv' && texts[at + 1] === 'exec') at += 3;
    else if (name === 'nix' && (texts[at + 1] === 'develop' || texts[at + 1] === 'shell')) {
      const run = texts.indexOf('-c', at);
      if (run < 0) break;
      at = run + 1;
    } else if (name === 'nix-shell' && texts.includes('--run'))
      return { argv: [], script: texts[texts.indexOf('--run') + 1] };
    else if ((name === 'bun' && texts[at + 1] === 'x') || (name === 'uv' && texts[at + 1] === 'run')) at += 2;
    else if (
      (name === 'pnpm' && (texts[at + 1] === 'exec' || texts[at + 1] === 'dlx')) ||
      (name === 'yarn' && texts[at + 1] === 'dlx')
    )
      at += 2;
    else if (SHELLS.has(name)) {
      const flag = texts.slice(at + 1).findIndex(option => /^-[a-z]*c[a-z]*$/u.test(option));
      return flag < 0 ? { argv: [] } : { argv: [], script: texts[at + 1 + flag + 1] };
    } else if (name === 'eval') return { argv: [], script: texts.slice(at + 1).join(' ') };
    else break;
  }
  return { argv: texts.slice(at).map((text, index) => (index === 0 ? base(text) : text)) };
}

/** What a package script, a task or a make target is called, in a word of ours. */
function scriptKind(name: string | undefined): ContextCommandKind | undefined {
  if (name === undefined) return undefined;
  if (/test|spec|e2e|vitest|jest|\b(?:unit|int|sit)\b/iu.test(name)) return 'test';
  if (/type-?check|tsc|types/iu.test(name)) return 'typecheck';
  if (/lint|format|fmt|prettier|eslint|knip|static/iu.test(name)) return 'lint';
  if (/build|compile|bundle|dist/iu.test(name)) return 'build';
  if (/install|setup|bootstrap/iu.test(name)) return 'install';
  return undefined;
}

const TEST_PROGRAMS = new Set(['jest', 'vitest', 'pytest', 'mocha', 'ava', 'tap', 'phpunit', 'rspec', 'ctest', 'bats']);
const TYPECHECK_PROGRAMS = new Set(['tsc', 'tsgo', 'vue-tsc', 'mypy', 'pyright', 'svelte-check', 'astro-check']);
const LINT_PROGRAMS = new Set([
  'eslint',
  'oxlint',
  'biome',
  'prettier',
  'ruff',
  'shellcheck',
  'golangci-lint',
  'knip',
  'pre-commit',
  'markdownlint',
  'stylelint',
  'hadolint',
  'actionlint',
  'shfmt',
  'treefmt',
  'dprint',
]);
const BUILD_PROGRAMS = new Set([
  'vite',
  'webpack',
  'esbuild',
  'rollup',
  'make',
  'cmake',
  'gradle',
  'mvn',
  'ninja',
  'goreleaser',
]);
/** Programs that only look for something: the lowest rank, so any other word in a chain wins. */
const SEARCH_PROGRAMS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'find', 'fd', 'fdfind', 'ag', 'ack']);
/**
 * Programs that only print a file, and the options of each that take a value (so the value is never taken for the file).
 * `sed` is one only as `sed -n` and never in place.
 */
const PRINT_PROGRAMS: Readonly<Record<string, ReadonlySet<string>>> = {
  cat: new Set(),
  head: new Set(['-n', '-c', '--lines', '--bytes']),
  tail: new Set(['-n', '-c', '--lines', '--bytes', '--pid', '-s', '--sleep-interval']),
  less: new Set(['-p', '-P', '-b', '-h', '-j', '-t', '-T', '-x', '-y', '-z', '-#']),
  more: new Set(['-n', '-p']),
  bat: new Set(['-l', '--language', '-r', '--line-range', '--theme', '--style', '--tabs', '--terminal-width']),
  nl: new Set(['-b', '-d', '-f', '-h', '-i', '-l', '-n', '-s', '-v', '-w']),
  sed: new Set(['-e', '-f', '--expression', '--file']),
};
/** A word that sends output into a file (`>x`, `>>x`, `1>x`); a stderr redirect (`2>/dev/null`) prints the file all the same. */
const WRITES = /^1?>/u;

/** Whether a command only prints a file: one of {@link PRINT_PROGRAMS} with a file to print, and nothing written. */
function printsFile(program: string, rest: readonly string[]): boolean {
  // An own member only: a line that starts with `constructor` or `toString` is no program of this table.
  const valued = Object.hasOwn(PRINT_PROGRAMS, program) ? PRINT_PROGRAMS[program] : undefined;
  if (valued === undefined || rest.some(word => WRITES.test(word))) return false;
  let operands = 0;
  let script = false;
  let quiet = false;
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at] as string;
    if (program === 'sed' && (word === '--in-place' || /^-[A-Za-z]*i/u.test(word))) return false;
    if (program === 'sed' && /^-[A-Za-z]*n[A-Za-z]*$/u.test(word)) quiet = true;
    if (program === 'sed' && (word === '-e' || word === '-f' || word.startsWith('--expression'))) script = true;
    if (valued.has(word)) at += 1;
    else if (!word.startsWith('-') && !word.startsWith('<')) operands += 1;
  }
  // `sed -n 5p` alone reads a pipe: its first operand is the script, unless an option gave one.
  return program === 'sed' ? quiet && operands > (script ? 0 : 1) : operands > 0;
}

const INSTALL_VERBS = new Set(['install', 'i', 'add', 'ci', 'update', 'upgrade', 'fetch']);

/** The kind of ONE simple command, or none. */
function kindOfSimple(argv: readonly string[]): ContextCommandKind | undefined {
  const [program, sub, third] = argv;
  if (program === undefined) return undefined;
  if (program === 'sleep') return 'sleep';
  if (program === 'git') return sub === 'grep' ? 'search' : 'git';
  if (SEARCH_PROGRAMS.has(program)) return 'search';
  if (printsFile(program, argv.slice(1))) return 'read';
  if (/^fy\d*$/u.test(program)) return sub === 'wait' ? 'ferret' : undefined;
  if (program === 'gh')
    return (sub === 'run' && third === 'watch') || (sub === 'pr' && third === 'checks') ? 'ci' : undefined;
  if (TEST_PROGRAMS.has(program)) return 'test';
  if (TYPECHECK_PROGRAMS.has(program)) return 'typecheck';
  if (LINT_PROGRAMS.has(program)) return 'lint';
  if (BUILD_PROGRAMS.has(program)) return program === 'make' ? (scriptKind(sub) ?? 'build') : 'build';
  switch (program) {
    case 'bun':
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'deno':
    case 'task':
    case 'just': {
      if (sub === 'test') return 'test';
      if (sub === 'build') return 'build';
      if (sub === 'install' || sub === 'add' || sub === 'i') return 'install';
      const named =
        sub === 'run' || sub === 'run-script' || program === 'task' || program === 'just'
          ? sub === 'run' || sub === 'run-script'
            ? third
            : sub
          : undefined;
      if (named !== undefined) return scriptKind(named);
      return program === 'yarn' && sub === undefined ? 'install' : undefined;
    }
    case 'cargo':
      if (sub === 'test' || sub === 'nextest' || sub === 'bench') return 'test';
      if (sub === 'check') return 'typecheck';
      if (sub === 'clippy' || sub === 'fmt') return 'lint';
      if (sub === 'build' || sub === 'doc') return 'build';
      return sub !== undefined && INSTALL_VERBS.has(sub) ? 'install' : undefined;
    case 'go':
      if (sub === 'test') return 'test';
      if (sub === 'vet') return 'typecheck';
      if (sub === 'build') return 'build';
      return sub === 'install' || sub === 'get' || (sub === 'mod' && third === 'download') ? 'install' : undefined;
    case 'nix':
    case 'docker':
    case 'podman':
      return sub === 'build' || (program === 'docker' && sub === 'buildx') ? 'build' : undefined;
    case 'playwright':
      return sub === 'test' ? 'test' : undefined;
    case 'pip':
    case 'pip3':
    case 'apt':
    case 'apt-get':
    case 'brew':
    case 'dnf':
    case 'yum':
    case 'apk':
    case 'pacman':
      return sub !== undefined && INSTALL_VERBS.has(sub) ? 'install' : undefined;
    default:
      return undefined;
  }
}

interface Seen {
  readonly kinds: Set<ContextCommandKind>;
  loop: boolean;
  gh: boolean;
}

function look(source: string, depth: number, seen: Seen): void {
  for (const words of simpleCommands(source)) {
    if (words.some(word => word.text === 'until' || word.text === 'while' || word.text === 'for')) seen.loop = true;
    const { argv, script } = unwrapped(words);
    if (script !== undefined && depth < MAX_DEPTH) look(script, depth + 1, seen);
    const kind = kindOfSimple(argv);
    if (kind !== undefined) seen.kinds.add(kind);
    if (argv[0] === 'gh') seen.gh = true;
  }
}

/**
 * The kind of a masked command line, or `undefined` when it is none of the fixed words. A loop or a sleep around `gh` is
 * `ci`: the ferret is waiting for a run, however it spelled the wait.
 */
export function commandKindOf(masked: string): ContextCommandKind | undefined {
  const seen: Seen = { kinds: new Set(), loop: false, gh: false };
  look(masked, 0, seen);
  if (seen.gh && (seen.loop || seen.kinds.has('sleep'))) return 'ci';
  return ORDER.find(kind => seen.kinds.has(kind));
}
