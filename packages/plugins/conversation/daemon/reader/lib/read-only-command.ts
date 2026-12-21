/**
 * WHETHER A SHELL COMMAND ONLY READS. Context's "repeats" count a command run again only when running it twice cannot have
 * changed anything, so a state-changing command is never counted as a saving. The test is an ALLOW LIST and fails closed:
 *
 * 1. the line must be plain words: a quote is accepted only around a WHOLE word (and decoded exactly), and any `$`,
 *    backslash, backtick, glob character, brace, parenthesis, `!`, redirect, chain or leading `~` / `#` leaves it unproven;
 * 2. the command must be one of the known readers below, by its plain name (a `bash -c` / `sh -c` wrapper is never opened);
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
  rg: {
    short: 'isSvwxclLnNHIoFu',
    shortValue: { A: 'num', B: 'num', C: 'num', m: 'num', d: 'num', t: 'text', T: 'text', e: 'pattern' },
    long: [
      '--ignore-case',
      '--smart-case',
      '--case-sensitive',
      '--invert-match',
      '--word-regexp',
      '--line-regexp',
      '--count',
      '--files-with-matches',
      '--files-without-match',
      '--line-number',
      '--no-line-number',
      '--with-filename',
      '--no-filename',
      '--no-heading',
      '--heading',
      '--only-matching',
      '--fixed-strings',
      '--hidden',
      '--no-ignore',
      '--column',
    ],
    longValue: {
      '--max-count': 'num',
      '--max-depth': 'num',
      '--context': 'num',
      '--after-context': 'num',
      '--before-context': 'num',
      '--regexp': 'pattern',
      '--type': 'text',
      '--type-not': 'text',
    },
    pattern: 'text',
    stdin: true,
  },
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
  sort: {
    short: 'nrufbhVg',
    shortValue: { k: 'text', t: 'text' },
    long: ['--reverse', '--numeric-sort', '--unique', '--ignore-case'],
    stdin: true,
  },
  uniq: { short: 'cdui', shortValue: { f: 'num', s: 'num', w: 'num' }, maxOperands: 1, stdin: true },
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

const GIT_DIFFING: Spec = {
  short: 'pw',
  shortValue: { U: 'num' },
  long: [
    '--stat',
    '--shortstat',
    '--numstat',
    '--name-only',
    '--name-status',
    '--no-color',
    '--patch',
    '--no-ext-diff',
    '--cached',
    '--staged',
  ],
  longValue: { '--unified': 'num' },
  count: true,
};
const GIT_LOGGING: Spec = {
  ...GIT_DIFFING,
  long: [
    ...(GIT_DIFFING.long ?? []),
    '--oneline',
    '--graph',
    '--decorate',
    '--abbrev-commit',
    '--no-merges',
    '--merges',
    '--first-parent',
    '--reverse',
    '--follow',
    '--all',
  ],
  longValue: {
    '--max-count': 'num',
    '--since': 'text',
    '--until': 'text',
    '--author': 'text',
    '--grep': 'text',
    '--format': 'text',
    '--pretty': 'text',
  },
};
const GIT_SPECS: Readonly<Record<string, Spec>> = {
  status: { short: 'sb', long: ['--short', '--branch', '--porcelain'] },
  log: GIT_LOGGING,
  diff: GIT_DIFFING,
  show: GIT_LOGGING,
  blame: { short: 'w', shortValue: { L: 'text' }, long: ['--porcelain'] },
  'ls-files': {
    short: 'comdsz',
    long: ['--cached', '--others', '--modified', '--deleted', '--stage', '--exclude-standard'],
  },
  'ls-tree': { short: 'rdltz', long: ['--name-only', '--long'] },
  'rev-parse': {
    long: [
      '--show-toplevel',
      '--abbrev-ref',
      '--git-dir',
      '--is-inside-work-tree',
      '--show-prefix',
      '--verify',
      '--short',
    ],
  },
  'rev-list': {
    long: ['--count', '--reverse', '--no-merges', '--first-parent', '--all'],
    longValue: { '--max-count': 'num' },
    count: true,
  },
  grep: {
    short: 'nivwclLhH',
    shortValue: { e: 'pattern' },
    long: [
      '--count',
      '--line-number',
      '--ignore-case',
      '--word-regexp',
      '--invert-match',
      '--files-with-matches',
      '--name-only',
    ],
    pattern: 'text',
  },
  describe: { long: ['--tags', '--always', '--long'] },
  shortlog: { short: 'sne', long: ['--summary', '--numbered', '--email'] },
  'cat-file': { short: 'ptse' },
};

const kindOk = (kind: Kind, value: string): boolean =>
  kind === 'num' ? NUMBER.test(value) : kind === 'script' ? SED_PRINT.test(value) : true;

interface Parsed {
  readonly operands: readonly string[];
  readonly recursive: boolean;
  readonly spec: Spec;
  /** A `git` command: its place is the `-C` folder, not an operand. */
  readonly git?: { readonly folder?: string };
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

/** `status` and `diff` refresh the index (a write) unless git is told not to take optional locks. */
const REFRESHES_INDEX = new Set(['status', 'diff']);

/**
 * `git [--no-optional-locks] [-C DIR] [--no-pager] SUBCOMMAND ...`: a listed subcommand with only its listed options.
 * `status` and `diff` count only behind `--no-optional-locks` as the FIRST git option, which keeps them from writing the index.
 */
function parseGit(words: readonly string[]): Parsed | undefined {
  let at = 1;
  let folder: string | undefined;
  const noLocks = words[1] === '--no-optional-locks';
  if (noLocks) at = 2;
  for (; at < words.length; at += 1) {
    if (words[at] === '--no-pager') continue;
    if (words[at] !== '-C') break;
    const value = words[++at];
    if (value === undefined) return undefined;
    folder ??= value;
  }
  const sub = words[at] ?? '';
  const spec = GIT_SPECS[sub];
  if (spec === undefined || (REFRESHES_INDEX.has(sub) && !noLocks)) return undefined;
  const parsed = parseOptions(spec, words.slice(at));
  return parsed === undefined ? undefined : { ...parsed, git: folder === undefined ? {} : { folder } };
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
  if (command === 'git') return parseGit(words);
  if (command === 'find') return parseFind(words);
  const spec = SPECS[command];
  return spec === undefined ? undefined : parseOptions(spec, words);
}

/**
 * The line as one parsed segment per pipe stage, or `undefined` when any of it is unproven. A shell wrapper (`bash -c`, `sh -c`)
 * is never opened: its argument's quoting is the OUTER shell's to expand, so no reader of it can be proven.
 */
function parsedLine(commandLine: string): Parsed[] | undefined {
  const text = commandLine.trim();
  if (text === '' || UNPROVEN_SYNTAX.test(text)) return undefined;
  const segments = shellWords(text);
  if (segments === undefined) return undefined;
  const parsed = segments.map(parseSegment);
  return parsed.every(part => part !== undefined) ? (parsed as Parsed[]) : undefined;
}

/** True only when the command line provably reads and changes nothing. */
export const isReadOnlyCommand = (commandLine: string): boolean => parsedLine(commandLine) !== undefined;

/**
 * Whether a path names the same place wherever the command runs. `/proc/self/cwd/x`, `/dev/fd/N` and `/dev/stdin` reach the
 * caller's own folder or streams, and a `.`, `..` or empty segment can walk into them, so none of those is proven.
 */
function absolute(path: string): boolean {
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
 * (`cat /p/a.txt`, `rg needle /p/src`, `git -C /p log`). A place left to the folder the command runs in (`cat a.txt`, `ls`,
 * `git status`, `rg needle`, `grep -r needle`) is NOT: two runs of it in different folders read different things. Each pipe
 * stage answers for itself: it needs an absolute operand of its own unless it is a later stage that reads what is piped in
 * and does not search the folder (`grep -r` does). No option reads a file, so there is no pattern file to name. Fails closed.
 * Call only with a command that reads only.
 */
export function namesPlaceOutright(commandLine: string): boolean {
  const parsed = parsedLine(commandLine);
  if (parsed === undefined) return false;
  return parsed.every((part, index) => {
    if (part.git !== undefined) return part.git.folder !== undefined && absolute(part.git.folder);
    if (!part.operands.every(absolute)) return false;
    const pipedIn = index > 0 && part.spec.stdin === true && !part.recursive;
    return pipedIn || part.operands.length > 0;
  });
}
