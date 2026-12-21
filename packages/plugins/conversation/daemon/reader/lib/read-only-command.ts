/**
 * WHETHER A SHELL COMMAND ONLY READS. Context's "repeats" count a command run again only when running it twice cannot have
 * changed anything, so a state-changing command is never counted as a saving. The test is an ALLOW LIST and fails closed:
 *
 * 1. the line must be plain words: a quote is accepted only around a WHOLE word (and decoded exactly), and any `$`,
 *    backslash, backtick, glob character, brace, parenthesis, `!`, redirect, chain or leading `~` / `#` leaves it unproven;
 * 2. the command must be one of the known readers below (not `sort`, which writes temporary runs, nor `rg`, which reads
 *    a config file named by the environment), by its plain name (a `bash -c` / `sh -c` wrapper is never opened,
 *    and `git` is never a reader: split index, FSMonitor, lazy fetch and pagers make every git form a possible writer);
 * 3. every option must be on that command's list in its EXACT spelling (no abbreviation, no unknown long option, a bundle
 *    of short flags only when each letter is listed, an option's value always the next word or `--name=value`);
 *    options that read a file (`-f`, `--file`, `--ignore-file`) or run something (`--pre`, `-exec`) are simply not listed.
 *
 * Losing a true repeat is fine; counting a write, or two reads of different files, as one is not. Pure; the text is
 * already masked by the caller.
 */

/** What an option's value must look like. A `pattern` or `script` also stands in for the pattern operand. */
type Kind = 'num' | 'text' | 'pattern' | 'script';

interface Spec {
  /** Short flags that take no value, as letters (`'nbs'` allows `-n -b -s -nb`). */
  readonly short?: string;
  /** Short options that take a value: it is the NEXT word, and the option ends a bundle. */
  readonly shortValue?: Readonly<Record<string, Kind>>;
  /** Long flags, whole names (`--number`), no value. */
  readonly long?: readonly string[];
  /** Long options with a value, whole names, spelled `--name=value` or `--name value`. */
  readonly longValue?: Readonly<Record<string, Kind>>;
  /** Accepts the `-5` spelling of a count. */
  readonly count?: boolean;
  /** The first operand is a pattern, filter or script unless an option gave one. */
  readonly pattern?: Kind;
  /** Reads standard input when it names no file. */
  readonly stdin?: boolean;
  readonly maxOperands?: number;
  /** `sed`: only prints when told to be quiet. */
  readonly quiet?: boolean;
}

/** `sed -n '12,40p'`: the one script that only prints. */
const SED_PRINT = /^\d+(?:,(?:\d+|\$))?p$/u;
const NUMBER = /^\+?\d+$/u;

const GREP: Spec = {
  short: 'ivwxclLnHhosrRaEFIb',
  shortValue: { A: 'num', B: 'num', C: 'num', m: 'num', e: 'pattern' },
  long: [
    '--ignore-case',
    '--invert-match',
    '--word-regexp',
    '--line-regexp',
    '--count',
    '--files-with-matches',
    '--files-without-match',
    '--line-number',
    '--with-filename',
    '--no-filename',
    '--only-matching',
    '--recursive',
    '--extended-regexp',
    '--fixed-strings',
    '--no-messages',
    '--text',
  ],
  longValue: {
    '--max-count': 'num',
    '--context': 'num',
    '--after-context': 'num',
    '--before-context': 'num',
    '--regexp': 'pattern',
    '--include': 'text',
    '--exclude': 'text',
    '--exclude-dir': 'text',
  },
  pattern: 'text',
  stdin: true,
};

const SPECS: Readonly<Record<string, Spec>> = {
  cat: {
    short: 'nbsAETv',
    long: ['--number', '--number-nonblank', '--squeeze-blank', '--show-all', '--show-ends', '--show-tabs'],
    stdin: true,
  },
  tac: { stdin: true },
  nl: { stdin: true },
  ls: {
    short: 'laAhtrSd1FRp',
    long: ['--all', '--almost-all', '--human-readable', '--recursive', '--reverse', '--directory'],
  },
  head: {
    short: 'qv',
    shortValue: { n: 'num', c: 'num' },
    longValue: { '--lines': 'num', '--bytes': 'num' },
    count: true,
    stdin: true,
  },
  tail: {
    short: 'qv',
    shortValue: { n: 'num', c: 'num' },
    longValue: { '--lines': 'num', '--bytes': 'num' },
    count: true,
    stdin: true,
  },
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  wc: { short: 'lwcmL', long: ['--lines', '--words', '--bytes', '--chars'], stdin: true },
  stat: {},
  pwd: { maxOperands: 0 },
  cut: { short: 's', shortValue: { b: 'text', c: 'text', d: 'text', f: 'text' }, stdin: true },
  basename: {},
  dirname: {},
  realpath: {},
  readlink: { short: 'f' },
  which: {},
  du: {
    short: 'hsack',
    shortValue: { d: 'num' },
    long: ['--human-readable', '--summarize', '--total'],
    longValue: { '--max-depth': 'num' },
  },
  jq: {
    short: 'rcnesS',
    long: ['--raw-output', '--compact-output', '--null-input', '--slurp', '--sort-keys'],
    pattern: 'text',
    stdin: true,
  },
  tree: { short: 'adfl', shortValue: { L: 'num', I: 'text', P: 'text' }, long: ['--noreport'] },
  file: { short: 'bi', long: ['--brief', '--mime', '--mime-type'] },
  sed: {
    short: 'nEsr',
    shortValue: { e: 'script' },
    long: ['--quiet', '--silent', '--regexp-extended', '--separate'],
    longValue: { '--expression': 'script' },
    pattern: 'script',
    stdin: true,
    quiet: true,
  },
};

/** The `find` tests and actions that only look: whole names, never an action that writes or runs something. */
const FIND_FLAGS = new Set(['-print', '-empty', '-not', '-and', '-or', '-a', '-o']);
const FIND_VALUES: Readonly<Record<string, Kind>> = {
  '-name': 'text',
  '-iname': 'text',
  '-path': 'text',
  '-ipath': 'text',
  '-type': 'text',
  '-size': 'text',
  '-mtime': 'text',
  '-mmin': 'text',
  '-perm': 'text',
  '-user': 'text',
  '-maxdepth': 'num',
  '-mindepth': 'num',
};

const kindOk = (kind: Kind, value: string): boolean =>
  kind === 'num' ? NUMBER.test(value) : kind === 'script' ? SED_PRINT.test(value) : true;

interface Parsed {
  readonly operands: readonly string[];
  readonly recursive: boolean;
  readonly spec: Spec;
}

/**
 * Judge a segment's words against a command's option list. `undefined` when ANY word is not provably a known form;
 * otherwise the plain operands (the pattern or script taken off the front when the command has one).
 */
function parseOptions(spec: Spec, words: readonly string[]): Parsed | undefined {
  const operands: string[] = [];
  let patterned = false;
  let recursive = false;
  let quiet = false;
  let ended = false;
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at] ?? '';
    if (ended || word === '-' || !word.startsWith('-')) {
      operands.push(word);
      continue;
    }
    if (word === '--') ended = true;
    else if (word.startsWith('--')) {
      const name = word.split('=')[0] ?? word;
      const valued = spec.longValue?.[name];
      if (valued !== undefined) {
        const value = word.includes('=') ? word.slice(word.indexOf('=') + 1) : words[++at];
        if (value === undefined || !kindOk(valued, value)) return undefined;
        if (valued === 'pattern' || valued === 'script') patterned = true;
      } else if (spec.long?.includes(word) !== true) return undefined;
      if (word === '--recursive') recursive = true;
      if (word === '--quiet' || word === '--silent') quiet = true;
    } else if (spec.count === true && /^-\d+$/u.test(word)) continue;
    else {
      for (let char = 1; char < word.length; char += 1) {
        const letter = word[char] ?? '';
        const valued = spec.shortValue?.[letter];
        if (valued !== undefined) {
          if (char !== word.length - 1) return undefined;
          const value = words[++at];
          if (value === undefined || !kindOk(valued, value)) return undefined;
          if (valued === 'pattern' || valued === 'script') patterned = true;
        } else if (spec.short?.includes(letter) !== true) return undefined;
        if (letter === 'r' || letter === 'R') recursive = true;
        if (letter === 'n' && spec.quiet === true) quiet = true;
      }
    }
  }
  if (spec.quiet === true && !quiet) return undefined;
  if (spec.pattern !== undefined && !patterned) {
    const first = operands.shift();
    if (first === undefined || !kindOk(spec.pattern, first)) return undefined;
  }
  if (spec.maxOperands !== undefined && operands.length > spec.maxOperands) return undefined;
  return { operands, recursive, spec };
}

/** `find START... TEST...`: the starting points, then only tests and flags on the list. */
function parseFind(words: readonly string[]): Parsed | undefined {
  let at = 1;
  const starts: string[] = [];
  while (at < words.length && !(words[at] ?? '').startsWith('-')) starts.push(words[at++] ?? '');
  for (; at < words.length; at += 1) {
    const word = words[at] ?? '';
    const kind = FIND_VALUES[word];
    if (kind !== undefined) {
      const value = words[++at];
      if (value === undefined || !kindOk(kind, value)) return undefined;
    } else if (!FIND_FLAGS.has(word)) return undefined;
  }
  return { operands: starts, recursive: false, spec: {} };
}

/** Characters that redirect, chain, background or substitute: any of them leaves the command unproven, even quoted. */
const UNPROVEN_SYNTAX = /[;&<>`\n\r]|\$\(|\$\{/u;
/** In an unquoted word: expansion, escape, glob, brace, group, history. */
const UNQUOTED_SYNTAX = /[$\\`*?[\]{}!()<>;&'"]/u;
const QUOTED_DOUBLE_SYNTAX = /[$\\`!]/u;
const SEPARATORS = new Set([' ', '\t']);

/**
 * The line as plain words, one array per `|` segment, or `undefined` when any word is not exactly what it looks like.
 * A quote is accepted only around a whole word; unquoted words may hold none of the characters the shell would expand.
 */
function shellWords(text: string): string[][] | undefined {
  const segments: string[][] = [];
  let words: string[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text[at] ?? '';
    if (SEPARATORS.has(char)) at += 1;
    else if (char === '|') {
      if (words.length === 0) return undefined;
      segments.push(words);
      words = [];
      at += 1;
    } else if (char === "'" || char === '"') {
      const close = text.indexOf(char, at + 1);
      if (close < 0) return undefined;
      const word = text.slice(at + 1, close);
      if (char === '"' && QUOTED_DOUBLE_SYNTAX.test(word)) return undefined;
      const after = text[close + 1];
      if (after !== undefined && after !== '|' && !SEPARATORS.has(after)) return undefined;
      words.push(word);
      at = close + 1;
    } else {
      let end = at;
      while (end < text.length && text[end] !== '|' && !SEPARATORS.has(text[end] ?? '')) end += 1;
      const word = text.slice(at, end);
      if (UNQUOTED_SYNTAX.test(word) || /^[~#]/u.test(word)) return undefined;
      words.push(word);
      at = end;
    }
  }
  if (words.length === 0) return undefined;
  segments.push(words);
  return segments;
}

const COMMAND_NAME = /^(?:\/(?:usr\/)?bin\/)?([a-z][a-z-]*)$/u;

function parseSegment(words: readonly string[]): Parsed | undefined {
  const command = COMMAND_NAME.exec(words[0] ?? '')?.[1];
  if (command === undefined) return undefined;
  if (command === 'find') return parseFind(words);
  const spec = SPECS[command];
  return spec === undefined ? undefined : parseOptions(spec, words);
}

/** `operand` as an absolute path from `folder`, with `.`, `..` and empty segments folded away. */
function resolveIn(folder: string, operand: string): string {
  const parts = folder.split('/').filter(segment => segment !== '');
  for (const segment of operand.split('/')) {
    if (segment === '..') parts.pop();
    else if (segment !== '' && segment !== '.') parts.push(segment);
  }
  return `/${parts.join('/')}`;
}

/**
 * An operand a repeat may rely on: a stable absolute path, or a relative one that — resolved against the recorded folder
 * FIRST — lands on a stable absolute path (`proc/self/stat` from `/` is `/proc/self/stat`). With no recorded folder a
 * relative operand is not judged here: `namesPlaceOutright` refuses it.
 */
const stableOperand = (operand: string, folder: string | undefined): boolean => {
  if (operand.startsWith('/')) return isStableAbsolute(operand);
  return folder === undefined || (isStableAbsolute(folder) && isStableAbsolute(resolveIn(folder, operand)));
};

/**
 * The line as one parsed segment per pipe stage, or `undefined` when any of it is unproven. A shell wrapper (`bash -c`, `sh -c`)
 * is never opened: its argument's quoting is the OUTER shell's to expand, so no reader of it can be proven.
 */
function parsedLine(commandLine: string, folder?: string): Parsed[] | undefined {
  const text = commandLine.trim();
  if (text === '' || UNPROVEN_SYNTAX.test(text)) return undefined;
  const segments = shellWords(text);
  if (segments === undefined) return undefined;
  const parsed = segments.map(parseSegment);
  if (!parsed.every(part => part !== undefined)) return undefined;
  // A process path or a `..` walk is no place a repeat can be proven to read, whether or not the folder is known.
  return (parsed as Parsed[]).every(part => part.operands.every(operand => stableOperand(operand, folder)))
    ? (parsed as Parsed[])
    : undefined;
}

/**
 * True only when the command line provably reads and changes nothing. `folder` is the recorded working directory, when there
 * is one: a relative operand is resolved against it before the process-path check.
 */
export const isReadOnlyCommand = (commandLine: string, folder?: string): boolean =>
  parsedLine(commandLine, folder) !== undefined;

/**
 * Whether a path names the same place wherever the command runs. `/proc/self/cwd/x`, `/dev/fd/N` and `/dev/stdin` reach the
 * caller's own folder or streams, and a `.`, `..` or empty segment can walk into them, so none of those is proven.
 */
export function isStableAbsolute(path: string): boolean {
  const [root, ...rest] = path.split('/');
  if (root !== '') return false;
  if (
    rest.some((segment, index) => segment === '.' || segment === '..' || (segment === '' && index !== rest.length - 1))
  )
    return false;
  const [first, second] = rest;
  return first !== 'proc' && !(first === 'dev' && ['fd', 'stdin', 'stdout', 'stderr'].includes(second ?? ''));
}

/**
 * Whether a read-only command names every place it reads by an ABSOLUTE path, so it reads the same thing wherever it runs
 * (`cat /p/a.txt`, `rg needle /p/src`). A place left to the folder the command runs in (`cat a.txt`, `ls`,
 * `rg needle`, `grep -r needle`) is NOT: two runs of it in different folders read different things. Each pipe
 * stage answers for itself: it needs an absolute operand of its own unless it is a later stage that reads what is piped in
 * and does not search the folder (`grep -r` does). No option reads a file, so there is no pattern file to name. Fails closed.
 * Call only with a command that reads only.
 */
export function namesPlaceOutright(commandLine: string): boolean {
  const parsed = parsedLine(commandLine);
  if (parsed === undefined) return false;
  return parsed.every((part, index) => {
    if (!part.operands.every(isStableAbsolute)) return false;
    const pipedIn = index > 0 && part.spec.stdin === true && !part.recursive;
    return pipedIn || part.operands.length > 0;
  });
}
