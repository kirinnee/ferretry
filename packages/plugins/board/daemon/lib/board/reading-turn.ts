/**
 * DID A TURN ONLY READ? (docs/board.md "A plain question makes no task"). A question is answered with nothing changed: the read and search tools, the web, and
 * a CLOSED list of plain reading commands, also several of them in a row. Everything else, and everything nobody can judge (another tool, a program outside
 * the list, something a shell works out first, a redirect), is work: then the task is seen. Never the other way round. Pure and total.
 */
import type { TranscriptEvent } from './transcript-events.ts';
import { commandOf, type Turn } from './turn-check.ts';

const READING_TOOLS: ReadonlySet<string> = new Set([
  ...['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'TodoWrite', 'ToolSearch', 'Skill'],
  ...['web_search', 'view_image', 'update_plan'],
]);
const SHELLS: ReadonlySet<string> = new Set(['Bash', 'shell', 'local_shell', 'shell_command', 'exec_command']);

const PLAIN: ReadonlySet<string> = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'wc', 'pwd', 'cd', 'echo', 'stat']);
const GIT: ReadonlySet<string> = new Set(['status', 'log', 'diff', 'show', 'ls-files']);
/** `sed -n '1,80p' file`: the lines of a file, and no other thing sed can do. */
const SED_LINES = /^\d+(?:,(?:\d+|\$))?p$/u;
/** What `fy` can be asked about; a word that starts, sends or stops something is none of them ("fy new list"). */
const FY_NOUNS: ReadonlySet<string> = new Set(['task', 'topic', 'agenda', 'project', 'board', 'loop', 'round']);
const FY_READS: ReadonlySet<string> = new Set(['show', 'ls', 'list', 'all', 'search', 'status']);
/** The verbs of a ferret's own item: the answer to a question stands in the chat and in one small item. */
const FY_ITEM: ReadonlySet<string> = new Set(['add', 'put', 'edit', 'patch', 'again', 'done', 'template', 'guide']);
const FIND_ACTS = /^-(?:exec|execdir|ok|okdir|delete|fprint\w*|fls)$/u;

/** The words of every command of the text, quotes taken off; `undefined`: a redirect, a job left running, or something a shell works out first. */
const partsOf = (line: string): readonly (readonly string[])[] | undefined => {
  const parts: string[][] = [[]];
  let word: string | undefined;
  let quote: string | undefined;
  const end = (): void => {
    if (word !== undefined) parts.at(-1)?.push(word);
    word = undefined;
  };
  const signs = [...line];
  // Whether the last sign between two commands asks for another one (`|`, `&&`, `||`; not a line end or a `;`).
  let more = false;
  for (let at = 0; at < signs.length; at += 1) {
    const sign = signs[at] as string;
    if (quote !== "'" && (sign === '`' || sign === '$' || sign === '\\')) return undefined;
    if (quote !== undefined) {
      if (sign === quote) quote = undefined;
      else word = (word ?? '') + sign;
      continue;
    }
    if (sign === '#' && word === undefined) {
      // A comment, whatever stands in it: up to the end of its line.
      while (at + 1 < signs.length && signs[at + 1] !== '\n') at += 1;
    } else if (sign === '"' || sign === "'") {
      quote = sign;
      word ??= '';
    } else if ('<>()\r'.includes(sign)) return undefined;
    else if (sign === '\n') {
      end();
      if (parts.at(-1)?.length !== 0) {
        parts.push([]);
        more = false;
      }
    } else if ('|;&'.includes(sign)) {
      const twice = signs[at + 1] === sign;
      if (sign === '&' ? !twice : sign === ';' && twice) return undefined;
      if (twice) at += 1;
      end();
      parts.push([]);
      more = sign !== ';';
    } else if (/\s/u.test(sign)) end();
    else word = (word ?? '') + sign;
  }
  end();
  if (parts.length > 1 && parts.at(-1)?.length === 0 && !more) parts.pop();
  return quote !== undefined || parts.some(part => part.length === 0) ? undefined : parts;
};

const reads = ([program = '', ...words]: readonly string[]): boolean => {
  if (PLAIN.has(program)) return true;
  if (program === 'sed')
    return words[0] === '-n' && SED_LINES.test(words[1] ?? '') && !words.slice(2).some(word => word.startsWith('-'));
  if (program === 'rg') return !words.some(word => word.startsWith('--pre') || word.startsWith('--hostname-bin'));
  if (program === 'find') return !words.some(word => FIND_ACTS.test(word));
  if (program === 'git')
    return (
      GIT.has(words[0] ?? '') &&
      !words.some(word => word.startsWith('--output') || word === '--ext-diff' || word === '-o')
    );
  if (program !== 'fy') return false;
  const [noun = '', verb = ''] = words;
  return (
    (FY_NOUNS.has(noun) && FY_READS.has(verb)) ||
    (noun === 'agenda' && FY_ITEM.has(verb)) ||
    (noun === 'signal' && verb === 'done')
  );
};

/** What only silences a stream changes nothing. */
const SILENCED = /\s\d?>{1,2}\s*(?:&\d|\/dev\/null)(?=\s|$)/gu;
const WRAPPED = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (?:(["'])([\s\S]*)\1|([\s\S]*))$/u;
/** The text of an item, written to a temporary file by the shell itself: the quoted end mark means that nothing in it is worked out. */
const ITEM_TEXT = /^cat\s*>\s*((?:\/private)?\/tmp\/[\w./-]+)\s*<<\s*(["'])(\w+)\2\n[\s\S]*?\n\3(?:\n|$)\s*/u;

/** The item it wrote before, read into the file it is written anew from. */
const ITEM_READ =
  /(\bfy agenda show [\^!]?\w+(?: --yaml)?)\s*>\s*((?:\/private)?\/tmp\/[\w./-]+)(?=\s*(?:$|;|&&|\n))/gu;

const plainly = (typed: string, items: string): boolean => {
  const wrapped = WRAPPED.exec(typed.trim());
  let line = (wrapped === null ? typed : (wrapped[2] ?? wrapped[3] ?? '')).trim();
  const item = ITEM_TEXT.exec(line);
  if (item !== null && isItemFile(item[1] ?? '', items)) {
    line = line.slice(item[0].length).trim();
    if (line === '') return true;
  }
  line = line.replace(ITEM_READ, (whole, read: string, path: string) => (isItemFile(path, items) ? read : whole));
  const parts = partsOf(line.replace(SILENCED, ''));
  return parts?.every(reads) === true;
};

/** A temporary file that a `fy agenda` command of the same turn takes: the text of the item, and no change of anything. */
const isItemFile = (path: string, items: string): boolean =>
  /^(?:\/private)?\/tmp\//u.test(path) && !path.includes('..') && items.includes(path);

/**
 * Everything a ferret did since `from`, as one turn: a message in the middle of a turn, or the notice of a finished command, begins no new one, so work before
 * it still counts. When what was read does not reach back to `from` there may be more, so its beginning is not known.
 */
export const sinceThen = (events: readonly TranscriptEvent[], from: string, limit: number): Turn => {
  const start = Date.parse(from);
  const at = (event: TranscriptEvent): number => Date.parse(event.timestamp ?? '');
  const whole = events.length < limit || events.some(event => at(event) < start);
  const first = events.findIndex(event => at(event) >= start);
  const own = first < 0 ? [] : events.slice(first);
  const opener = own.find(event => event.kind === 'message' && event.role === 'user');
  return whole && opener?.kind === 'message'
    ? { opener: opener.text, startedAt: from, events: own }
    : { opener: '', startedAt: undefined, events: own };
};

/** What a turn came to: it only read and answered, it read and nothing was said, or it did something. */
export type TurnCameTo = 'answered' | 'silent' | 'worked';

export const turnCameTo = (turn: Turn): TurnCameTo => {
  // A turn whose beginning is not in what was read may have done anything before.
  if (turn.startedAt === undefined || turn.opener === '') return 'worked';
  const calls = turn.events.flatMap(event => (event.kind === 'tool-call' ? [event.call] : []));
  const items = calls
    .flatMap(call => commandOf(call.input) ?? [])
    .filter(command => /\bfy agenda (?:add|put|edit|patch|again)\b/u.test(command))
    .join('\n');
  for (const { name, input } of calls) {
    if (READING_TOOLS.has(name)) continue;
    if (name === 'Write' || name === 'Edit') {
      const path = (input as { readonly file_path?: unknown } | null)?.file_path;
      if (typeof path === 'string' && isItemFile(path, items)) continue;
      return 'worked';
    }
    const command = SHELLS.has(name) ? commandOf(input) : undefined;
    if (command === undefined || !plainly(command, items)) return 'worked';
  }
  const last = turn.events.findLastIndex(event => event.kind === 'tool-call');
  return turn.events
    .slice(last + 1)
    .some(event => event.kind === 'message' && event.role === 'assistant' && event.text.trim() !== '')
    ? 'answered'
    : 'silent';
};
