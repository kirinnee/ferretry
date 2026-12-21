/**
 * WHETHER A SHELL COMMAND ONLY READS. Context's "repeats" count a command run again only when running it twice cannot have
 * changed anything, so a state-changing command is never counted as a saving. The test is deliberately narrow and
 * fails closed: a command is read-only only when every part of it is a known reader, with no redirect, no chaining, no
 * substitution and no flag that writes or runs something. Anything else (unknown, unparsed, or doubtful) is NOT read-only.
 * Pure; the text is already masked by the caller.
 */

/**
 * Readers that read EVERYWHERE they are used. A reader with a mode that writes (`tree -o FILE`, `uniq IN OUT`, `file -C`)
 * is not here: each has its own check below that allows only its read-only forms.
 */
const SIMPLE_READERS = new Set([
  'cat',
  'tac',
  'nl',
  'ls',
  'head',
  'tail',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'wc',
  'stat',
  'pwd',
  'du',
  'cut',
  'basename',
  'dirname',
  'realpath',
  'readlink',
  'which',
  'jq',
]);

const GIT_READERS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'ls-files',
  'ls-tree',
  'rev-parse',
  'rev-list',
  'grep',
  'describe',
  'shortlog',
  'cat-file',
]);

/** Characters that redirect, chain, background or substitute: any of them leaves the command unproven. */
const UNPROVEN_SYNTAX = /[;&<>`\n\r]|\$\(|\$\{/u;
const SHELL_WRAPPER = /^(?:ba|z|da)?sh\s+-[a-z]*c\s+/u;
/** `sed -n '12,40p'`: the one sed form that only prints. */
const SED_PRINT = /^\d+(?:,(?:\d+|\$))?p$/u;
const FIND_ACTIONS = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls',
]);

/** The whole line is one quoted string (`"cat a.txt"`, as `bash -c "cat a.txt"` leaves it): the text inside. */
const unquoted = (text: string): string => {
  const first = text[0];
  return text.length >= 2 &&
    (first === '"' || first === "'") &&
    text.at(-1) === first &&
    !text.slice(1, -1).includes(first)
    ? text.slice(1, -1)
    : text;
};

const nameOf = (word: string): string => word.split('/').at(-1) ?? word;

/**
 * Whether `word` is a long option that getopt would resolve to `name`: the whole name, or any cut-short spelling of three
 * or more characters (`--comp`), each with an optional `=value`. A cut-short spelling that fits several options is an
 * error to the program, which writes nothing, so over-matching only fails closed.
 */
const spellsLong = (word: string, name: string): boolean => {
  const head = word.split('=')[0] ?? word;
  return head.length >= 3 && name.startsWith(head);
};

function gitReads(words: readonly string[]): boolean {
  let at = 1;
  // `git -C <dir> <subcommand>` names a folder first.
  while (words[at] === '-C' || words[at] === '--no-pager') at += words[at] === '-C' ? 2 : 1;
  const sub = words[at];
  if (sub === undefined || !GIT_READERS.has(sub)) return false;
  if (words.some(word => word.startsWith('--output') || spellsLong(word, '--output'))) return false;
  // `git grep -O<cmd>` / `--open-files-in-pager` runs a program (bundled too: `-nOless`).
  return sub !== 'grep' || !words.some(word => /^-[a-zA-Z]*O/u.test(word) || spellsLong(word, '--open-files-in-pager'));
}

/** Long sed options that cannot write or run anything (a cut-short spelling is read by `spellsLong`). */
const SED_QUIET_LONG = ['--quiet', '--silent'] as const;
const SED_PLAIN_LONG = [
  '--regexp-extended',
  '--separate',
  '--null-data',
  '--zero-terminated',
  '--unbuffered',
  '--debug',
  '--posix',
  '--sandbox',
] as const;

/**
 * `sed` reads only when it is told to print (`-n`) and EVERY script it runs is a plain `Np` / `N,Mp` print: any other
 * script can write (`w FILE`), run (`e`) or edit in place. Fails closed on an option it does not know (`-i`, `-f`, `--in-place=SUFFIX`).
 */
function sedReads(words: readonly string[]): boolean {
  let quiet = false;
  const scripts: string[] = [];
  const rest = words.slice(1);
  let at = 0;
  /** The word after the current one (an option's value), stepping onto it. */
  const next = (): string | undefined => rest[++at];
  for (; at < rest.length; at += 1) {
    const word = rest[at] ?? '';
    if (word === '--') break;
    if (word.startsWith('--')) {
      if (spellsLong(word, '--expression')) {
        const value = word.includes('=') ? word.slice(word.indexOf('=') + 1) : next();
        if (value === undefined) return false;
        scripts.push(value);
      } else if (SED_QUIET_LONG.some(name => spellsLong(word, name))) quiet = true;
      else if (!SED_PLAIN_LONG.some(name => spellsLong(word, name))) return false;
    } else if (word.startsWith('-') && word.length > 1) {
      if (!/^-[nsErzu]*e?$/u.test(word)) return false;
      if (word.includes('n')) quiet = true;
      if (word.endsWith('e')) {
        const value = next();
        if (value === undefined) return false;
        scripts.push(value);
      }
    } else if (scripts.length === 0) scripts.push(word);
  }
  return quiet && scripts.length > 0 && scripts.every(script => SED_PRINT.test(script));
}

/**
 * The line as shell words: one array of DECODED words per `|` segment, or `undefined` when it cannot be read safely
 * (an unterminated quote, a trailing backslash, an empty segment). Every check below judges these decoded words, never the
 * raw text, because the shell removes quotes and escapes BEFORE the program sees an option: `sort '-o' f` writes.
 * A quoted or escaped leading `~` is a literal name, not the home folder, so it is kept as `./~`.
 */
function shellWords(text: string): string[][] | undefined {
  const segments: string[][] = [];
  let words: string[] = [];
  let word: string | undefined;
  const add = (char: string): void => {
    word = (word ?? '') + char;
  };
  const addLiteral = (char: string): void => {
    if (char === '~' && (word ?? '') === '') word = './';
    add(char);
  };
  const endWord = (): void => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? '';
    if (char === "'") {
      const close = text.indexOf("'", at + 1);
      if (close < 0) return undefined;
      word ??= '';
      for (const inner of text.slice(at + 1, close)) addLiteral(inner);
      at = close;
    } else if (char === '"') {
      word ??= '';
      at += 1;
      for (; at < text.length && text[at] !== '"'; at += 1) {
        const inner = text[at] ?? '';
        const escaped = text[at + 1] ?? '';
        if (inner === '$' && /[A-Za-z_0-9@*#?!$-]/u.test(escaped)) return undefined;
        if (inner === '\\' && '"\\$'.includes(escaped) && escaped !== '') {
          addLiteral(escaped);
          at += 1;
        } else addLiteral(inner);
      }
      if (text[at] !== '"') return undefined;
    } else if (char === '\\') {
      const escaped = text[at + 1];
      if (escaped === undefined) return undefined;
      addLiteral(escaped);
      at += 1;
    } else if (char === '|') {
      endWord();
      if (words.length === 0) return undefined;
      segments.push(words);
      words = [];
    } else if (/\s/u.test(char)) endWord();
    else add(char);
  }
  endWord();
  if (words.length === 0) return undefined;
  segments.push(words);
  return segments;
}

function segmentReads(words: readonly string[]): boolean {
  const first = words[0];
  if (first === undefined || first === '') return false;
  const command = nameOf(first);
  if (command === 'git') return gitReads(words);
  if (command === 'sed') return sedReads(words);
  if (command === 'find') return !words.some(word => FIND_ACTIONS.has(word));
  if (command === 'sort')
    return !words.some(
      word => /^-[a-zA-Z]*o/u.test(word) || spellsLong(word, '--output') || spellsLong(word, '--compress-program'),
    );
  if (command === 'rg') return !words.some(word => word.startsWith('--pre') || word.startsWith('--hostname-bin'));
  if (command === 'tree') return treeReads(words);
  if (command === 'uniq') return uniqReads(words);
  if (command === 'file') return !words.some(word => spellsLong(word, '--compile') || /^-[a-zA-Z]*C/u.test(word));
  return SIMPLE_READERS.has(command);
}

/** `tree` writes its listing with `-o FILE` (also bundled, `-ao FILE`) and writes one in every folder with `-R`. */
const treeReads = (words: readonly string[]): boolean =>
  !words.some(word => word.startsWith('--o') || /^-[a-zA-Z]*[oR]/u.test(word));

/** The long `uniq` options that take their value as the NEXT word (`--skip-fields 1`), spelled whole or cut short. */
const UNIQ_LONG_WITH_VALUE = ['--skip-fields', '--skip-chars', '--check-chars'] as const;

/**
 * `uniq [OPTION]... [INPUT [OUTPUT]]` writes to a second operand. Reads only with at most one operand, counting an option's
 * own value (`-f 1`, `-cf 1`, `--skip-fields 1`) as no operand and everything after `--` as one.
 */
function uniqReads(words: readonly string[]): boolean {
  let operands = 0;
  let valueNext = false;
  let ended = false;
  for (const word of words.slice(1)) {
    if (valueNext) valueNext = false;
    else if (ended || word === '-' || !word.startsWith('-')) operands += 1;
    else if (word === '--') ended = true;
    else if (word.startsWith('--')) valueNext = UNIQ_LONG_WITH_VALUE.some(name => name.startsWith(word));
    else valueNext = /^-[a-zA-Z]*[fsw]$/u.test(word);
  }
  return operands <= 1;
}

/** The line with a `bash -c` wrapper and one pair of enclosing quotes removed, or `undefined` when it is unproven syntax. */
function prepared(commandLine: string): string | undefined {
  const text = unquoted(commandLine.trim().replace(SHELL_WRAPPER, '').trim());
  return text === '' || UNPROVEN_SYNTAX.test(text) ? undefined : text;
}

/** True only when the command line provably reads and changes nothing. */
export function isReadOnlyCommand(commandLine: string): boolean {
  const text = prepared(commandLine);
  const segments = text === undefined ? undefined : shellWords(text);
  return segments !== undefined && segments.every(segmentReads);
}

const ABSOLUTE = /^[/~]/u;

/** Commands that read standard input when no file is named (and then read the pipe, not the folder). */
const READS_STDIN = new Set([
  'cat',
  'tac',
  'nl',
  'head',
  'tail',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'wc',
  'cut',
  'jq',
  'sort',
  'uniq',
  'sed',
]);
/** The commands whose first operand is a pattern, filter or script unless `-e` / `-f` supplies one. */
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'jq', 'sed']);

/**
 * The options that take a VALUE, per command: their value is neither a place nor a pattern. Short ones are letters (the
 * value is the rest of the bundle or the next word), long ones whole names (the value is the next word unless spelled
 * `--name=value`). `pattern` names a pattern/script, `file` a file the command READS, `skip` a plain value.
 */
interface ValueOptions {
  readonly short: Readonly<Record<string, 'pattern' | 'file' | 'skip'>>;
  readonly long: Readonly<Record<string, 'pattern' | 'file' | 'skip'>>;
}
const GREP_OPTIONS: ValueOptions = {
  short: { e: 'pattern', f: 'file', A: 'skip', B: 'skip', C: 'skip', m: 'skip', d: 'skip', D: 'skip' },
  long: {
    '--regexp': 'pattern',
    '--file': 'file',
    '--after-context': 'skip',
    '--before-context': 'skip',
    '--context': 'skip',
    '--max-count': 'skip',
    '--directories': 'skip',
    '--devices': 'skip',
    '--include': 'skip',
    '--exclude': 'skip',
    '--exclude-dir': 'skip',
    '--label': 'skip',
    '--binary-files': 'skip',
  },
};
const VALUE_OPTIONS: Readonly<Record<string, ValueOptions>> = {
  grep: GREP_OPTIONS,
  egrep: GREP_OPTIONS,
  fgrep: GREP_OPTIONS,
  rg: {
    short: {
      e: 'pattern',
      f: 'file',
      A: 'skip',
      B: 'skip',
      C: 'skip',
      m: 'skip',
      g: 'skip',
      t: 'skip',
      T: 'skip',
      M: 'skip',
    },
    long: {
      '--regexp': 'pattern',
      '--file': 'file',
      '--after-context': 'skip',
      '--before-context': 'skip',
      '--context': 'skip',
      '--max-count': 'skip',
      '--glob': 'skip',
      '--type': 'skip',
      '--type-not': 'skip',
      '--max-depth': 'skip',
    },
  },
  jq: { short: { f: 'file' }, long: { '--from-file': 'file', '--indent': 'skip' } },
  sed: { short: { e: 'pattern' }, long: { '--expression': 'pattern' } },
  head: { short: { n: 'skip', c: 'skip' }, long: { '--lines': 'skip', '--bytes': 'skip' } },
  tail: { short: { n: 'skip', c: 'skip' }, long: { '--lines': 'skip', '--bytes': 'skip' } },
  cut: {
    short: { b: 'skip', c: 'skip', d: 'skip', f: 'skip' },
    long: { '--bytes': 'skip', '--characters': 'skip', '--delimiter': 'skip', '--fields': 'skip' },
  },
  du: { short: { d: 'skip' }, long: { '--max-depth': 'skip' } },
  tree: { short: { L: 'skip', I: 'skip', P: 'skip' }, long: {} },
  ls: { short: { w: 'skip', I: 'skip' }, long: { '--width': 'skip', '--ignore': 'skip' } },
  sort: { short: { k: 'skip', t: 'skip' }, long: { '--key': 'skip', '--field-separator': 'skip' } },
  uniq: { short: { f: 'skip', s: 'skip', w: 'skip' }, long: {} },
};
const NO_OPTIONS: ValueOptions = { short: {}, long: {} };

interface Operands {
  /** Pattern, filter or program files the command READS: each is a place. */
  readonly files: string[];
  /** Plain operands (after the pattern or script, when the command has one): each is a place, bar a sed script. */
  readonly targets: string[];
  /** `grep -r`: with no path it searches the current folder even when something is piped in. */
  readonly recursive: boolean;
}

/**
 * Split a segment's words into the files it reads by option and its plain operands, stepping over every option VALUE
 * (so `-m 5` is no operand) and taking the pattern, filter or script operand off the front when no `-e` / `-f` gave
 * one. `undefined` when an option is spelled so its value cannot be told (`-fpats.txt`, a missing value).
 */
function operandsOf(command: string, words: readonly string[]): Operands | undefined {
  const table = VALUE_OPTIONS[command] ?? NO_OPTIONS;
  const files: string[] = [];
  const targets: string[] = [];
  let recursive = false;
  let patterned = false;
  let ended = false;
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at] ?? '';
    if (ended || word === '-' || !word.startsWith('-')) {
      if (word !== '-') targets.push(word);
      continue;
    }
    if (word === '--') ended = true;
    else if (word.startsWith('--')) {
      const name = word.split('=')[0] ?? word;
      if (/^--(?:dereference-)?recursive$/u.test(name)) recursive = true;
      const kind = table.long[name];
      if (kind === undefined) continue;
      const value = word.includes('=') ? word.slice(word.indexOf('=') + 1) : words[++at];
      if (value === undefined) return undefined;
      if (kind === 'file') files.push(value);
      if (kind !== 'skip') patterned = true;
      if (name === '--directories' && value === 'recurse') recursive = true;
    } else {
      for (let char = 1; char < word.length; char += 1) {
        const letter = word[char] ?? '';
        if (letter === 'r' || letter === 'R') recursive = true;
        const kind = table.short[letter];
        if (kind === undefined) continue;
        const rest = word.slice(char + 1);
        if (kind === 'file' && rest !== '') return undefined;
        const value = rest === '' ? words[++at] : rest;
        if (value === undefined) return undefined;
        if (kind === 'file') files.push(value);
        if (kind !== 'skip') patterned = true;
        if (letter === 'd' && value === 'recurse') recursive = true;
        break;
      }
    }
  }
  if (PATTERN_FIRST.has(command) && !patterned) targets.shift();
  return { files, targets, recursive };
}

/**
 * Whether a read-only command names every place it reads by an ABSOLUTE path, so it reads the same thing wherever it runs
 * (`cat /p/a.txt`, `rg needle /p/src`, `git -C /p log`). Anything that leaves a place to the folder the command runs in
 * (`cat a.txt`, `ls`, `git status`, `rg -f /p/pats.txt` which searches the current folder) is NOT: two runs of it in
 * different folders read different things. Each segment answers for itself: it needs its own absolute path unless it is
 * a later stage of a pipe that reads what is piped in. Pattern and program files must be absolute too, and a number is
 * only ever an option's value, never a file named `123`. Fails closed: anything it cannot tell says "no".
 * Call only with a command that reads only.
 */
export function namesPlaceOutright(commandLine: string): boolean {
  const text = prepared(commandLine);
  const segments = text === undefined ? undefined : shellWords(text);
  if (segments === undefined) return false;
  return segments.every((words, index) => {
    const command = nameOf(words[0] ?? '');
    if (command === 'git') {
      const folder = words[words.indexOf('-C') + 1];
      return words.includes('-C') && folder !== undefined && ABSOLUTE.test(folder);
    }
    const split = operandsOf(command, words);
    if (split === undefined) return false;
    const places = [...split.files, ...split.targets];
    if (!places.every(place => ABSOLUTE.test(place))) return false;
    const pipedIn = index > 0 && READS_STDIN.has(command) && !split.recursive;
    return pipedIn || split.targets.length > 0;
  });
}
