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
const SED_PRINT = /^['"]?\d+(?:,(?:\d+|\$))?p['"]?$/u;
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

const unquoted = (text: string): string => {
  const first = text[0];
  return text.length >= 2 && (first === '"' || first === "'") && text.at(-1) === first ? text.slice(1, -1) : text;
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

function segmentReads(segment: string): boolean {
  const words = segment.trim().split(/\s+/u);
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

/** True only when the command line provably reads and changes nothing. */
export function isReadOnlyCommand(commandLine: string): boolean {
  const text = unquoted(commandLine.trim().replace(SHELL_WRAPPER, '').trim());
  if (text === '' || UNPROVEN_SYNTAX.test(text)) return false;
  return text.split('|').every(segmentReads);
}

const ABSOLUTE = /^['"]?[/~]/u;
const NUMBER = /^\d+$/u;
/** The commands whose first operand is a pattern or a filter, not a place. */
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'jq']);

/**
 * The operands of a pattern-first command split into the files its `-f FILE` / `--file FILE` / `--from-file FILE` options
 * name (a pattern or program file the command READS, so a place) and the plain operands; `undefined` when a file option is
 * spelled so its value cannot be told (`-fpats.txt`, a missing value). With a file option there is no pattern operand.
 */
function patternOperands(words: readonly string[]): { files: string[]; operands: string[] } | undefined {
  const files: string[] = [];
  const operands: string[] = [];
  let at = 1;
  const next = (): string | undefined => words[++at];
  for (; at < words.length; at += 1) {
    const word = words[at] ?? '';
    const long = /^--(?:file|from-file)(?:=(.*))?$/u.exec(word);
    if (long !== null || /^-[a-zA-Z]*f$/u.test(word)) {
      const value = long?.[1] ?? next();
      if (value === undefined) return undefined;
      files.push(value);
    } else if (/^-[a-zA-Z]*f./u.test(word) && !word.startsWith('--')) return undefined;
    else if (!word.startsWith('-')) operands.push(word);
  }
  if (files.length === 0) operands.shift();
  return { files, operands };
}

/**
 * Whether a read-only command names every place it reads by an ABSOLUTE path, so it reads the same thing wherever it runs
 * (`cat /p/a.txt`, `rg needle /p/src`, `git -C /p log`). Anything that leaves a place to the folder the command runs in
 * (`cat a.txt`, `ls`, `git status`) is NOT: two runs of it in different folders read different things. Fails closed: an
 * operand it cannot tell is a pattern, a number or an absolute path says "no". Call only with a command that reads only.
 */
export function namesPlaceOutright(commandLine: string): boolean {
  const text = unquoted(commandLine.trim().replace(SHELL_WRAPPER, '').trim());
  let absolute = false;
  for (const segment of text.split('|')) {
    const words = segment.trim().split(/\s+/u);
    const command = nameOf(words[0] ?? '');
    if (command === 'git') {
      const folder = words[words.indexOf('-C') + 1];
      if (!words.includes('-C') || folder === undefined || !ABSOLUTE.test(folder)) return false;
      absolute = true;
      continue;
    }
    let operands = words.slice(1).filter(word => !word.startsWith('-'));
    if (PATTERN_FIRST.has(command)) {
      const split = patternOperands(words);
      if (split === undefined) return false;
      operands = [...split.files, ...split.operands];
    }
    for (const operand of operands) {
      if (ABSOLUTE.test(operand)) absolute = true;
      else if (!NUMBER.test(operand) && !SED_PRINT.test(operand)) return false;
    }
  }
  return absolute;
}
