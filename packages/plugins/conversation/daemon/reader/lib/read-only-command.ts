/**
 * WHETHER A SHELL COMMAND ONLY READS. Context's "repeats" count a command run again only when running it twice cannot have
 * changed anything, so a state-changing command is never counted as a saving. The test is deliberately narrow and
 * fails closed: a command is read-only only when every part of it is a known reader, with no redirect, no chaining, no
 * substitution and no flag that writes or runs something. Anything else (unknown, unparsed, or doubtful) is NOT read-only.
 * Pure; the text is already masked by the caller.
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
  'file',
  'tree',
  'pwd',
  'du',
  'uniq',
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

function gitReads(words: readonly string[]): boolean {
  let at = 1;
  // `git -C <dir> <subcommand>` names a folder first.
  while (words[at] === '-C' || words[at] === '--no-pager') at += words[at] === '-C' ? 2 : 1;
  const sub = words[at];
  return sub !== undefined && GIT_READERS.has(sub) && !words.some(word => word.startsWith('--output'));
}

function segmentReads(segment: string): boolean {
  const words = segment.trim().split(/\s+/u);
  const first = words[0];
  if (first === undefined || first === '') return false;
  const command = nameOf(first);
  if (command === 'git') return gitReads(words);
  if (command === 'sed')
    return (
      words.includes('-n') &&
      !words.some(word => /^-[a-zA-Z]*i/u.test(word) || word === '--in-place') &&
      words.slice(1).some(word => SED_PRINT.test(word))
    );
  if (command === 'find') return !words.some(word => FIND_ACTIONS.has(word));
  if (command === 'sort') return !words.some(word => /^-[a-zA-Z]*o/u.test(word) || word.startsWith('--output'));
  if (command === 'rg') return !words.some(word => word.startsWith('--pre'));
  return SIMPLE_READERS.has(command);
}

/** True only when the command line provably reads and changes nothing. */
export function isReadOnlyCommand(commandLine: string): boolean {
  const text = unquoted(commandLine.trim().replace(SHELL_WRAPPER, '').trim());
  if (text === '' || UNPROVEN_SYNTAX.test(text)) return false;
  return text.split('|').every(segmentReads);
}
