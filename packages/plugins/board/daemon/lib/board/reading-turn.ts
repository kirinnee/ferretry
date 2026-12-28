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

// ── the text of the ferret's own item ─────────────────────────────────────────────────────────────────────────────────

const PATH = '[\\w./-]+';
/** The start of a command: of the text, of a line, or after the command before it. */
const HEAD = '(^|\\n|;|&&)[ \\t]*';
/** A text the shell hands over as it stands: the QUOTED end mark means that nothing in it is worked out. */
const AS_IT_STANDS = '<<[ \\t]*(["\'])(\\w+)\\QUOTE[ \\t]*\\n(?:[\\s\\S]*?\\n)??\\MARK(?=\\n|$)';
const asItStands = (quote: number): string =>
  AS_IT_STANDS.replace('QUOTE', String(quote)).replace('MARK', String(quote + 1));
/** `cat > <file> <<'E'`, the text, `E`. */
const TEXT_TO_FILE = new RegExp(`${HEAD}cat[ \\t]*>[ \\t]*(["']?)(${PATH})\\2[ \\t]*${asItStands(4)}`, 'gu');
/** `fy agenda add --file - <<'E'`, the text, `E`. */
const TEXT_TO_ITEM = new RegExp(
  `${HEAD}(fy agenda (?:add|put|edit|patch|again)\\b[^\\n;|&<>$\`]*?--file[ =]-)[ \\t]*${asItStands(3)}`,
  'gu',
);
/** `fy agenda show A1 --yaml > <file>`: the item it wrote before, read into the file it is written anew from. */
const ITEM_READ = new RegExp(
  `(\\bfy agenda show [\\^!]?\\w+(?: --yaml)?)\\s*>\\s*(["']?)(${PATH})\\2(?=\\s*(?:$|;|&&|\\n))`,
  'gu',
);
/** The file a command of the agenda takes the text from. */
const ITEM_FILE = new RegExp(
  `\\bfy agenda (?:add|put|edit|patch|again)\\b[^\\n;|&]*?--file[ =](["']?)(${PATH})\\1(?=\\s|[;&|]|$)`,
  'gu',
);
/** `f=/tmp/item.yaml` before the commands that say `$f`. */
const NAMED = new RegExp(`^\\s*([A-Za-z_]\\w*)=(["']?)(${PATH})\\2[ \\t]*(?:\\n|;|&&)`, 'u');
/** The one move to a temporary folder that everything after it stands in, and any other move. */
const MOVED = new RegExp(`^cd[ \\t]+(["']?)(${PATH})\\1[ \\t]*&&`, 'u');
const MOVES = new RegExp(`${HEAD}cd\\b`, 'u');
const ANY_TEXT = new RegExp(asItStands(1), 'gu');

const isTemporary = (path: string): boolean => /^(?:\/private)?\/tmp\/./u.test(path) && !path.split('/').includes('..');

/** One command text, with the plain temporary path put in for a name it gave it, and the temporary folder it moved to first of all (and nowhere after). */
interface Typed {
  readonly text: string;
  readonly folder: string | undefined;
}

const typedOf = (command: string): Typed => {
  const wrapped = WRAPPED.exec(command.trim());
  let text = (wrapped === null ? command : (wrapped[2] ?? wrapped[3] ?? '')).trim();
  const known = new Set<string>();
  for (let named = NAMED.exec(text); named !== null; named = NAMED.exec(text)) {
    const [whole, name = '', , path = ''] = named;
    // Named twice, or a path nobody can be sure of: the text stays as it is, and then it is work.
    if (known.has(name) || !isTemporary(path)) break;
    known.add(name);
    text = text
      .slice(whole.length)
      .replace(new RegExp(`\\$(?:\\{${name}\\}|${name}\\b)`, 'gu'), () => path)
      .trim();
  }
  const [move = '', , folder = ''] = MOVED.exec(text) ?? [];
  const stays = move !== '' && isTemporary(folder) && !MOVES.test(text.slice(move.length).replace(ANY_TEXT, ''));
  return { text, folder: stays ? folder : undefined };
};

/** The whole path of a file a command names: a plain name stands in the folder it moved to. */
const wholeOf = (path: string, { folder }: Typed): string =>
  path.includes('/') || folder === undefined ? path : `${folder.replace(/\/$/u, '')}/${path}`;

/** The files a `fy agenda` command of these takes the text of an item from; a plain name when nobody can tell its folder. */
const itemFilesOf = (commands: readonly string[]): ReadonlySet<string> =>
  new Set(
    commands.flatMap(command => {
      const typed = typedOf(command);
      const files = [...typed.text.replace(ANY_TEXT, '').matchAll(ITEM_FILE)];
      return files.map(each => wholeOf(each[2] ?? '', typed));
    }),
  );

/** Whether a file is the text of an item: it lies under `/tmp`, and the agenda takes it. */
const isItemFile = (path: string, items: ReadonlySet<string>): boolean =>
  isTemporary(path) && (items.has(path) || items.has(path.slice(path.lastIndexOf('/') + 1)));

const plainly = (command: string, items: ReadonlySet<string>): boolean => {
  const typed = typedOf(command);
  const isItem = (path: string): boolean => isItemFile(wholeOf(path, typed), items);
  const text = typed.text
    .replace(TEXT_TO_FILE, (whole, head: string, _quote, path: string) => (isItem(path) ? `${head}echo` : whole))
    .replace(TEXT_TO_ITEM, (_whole, head: string, add: string) => `${head}${add}`)
    .replace(ITEM_READ, (whole, read: string, _quote, path: string) => (isItem(path) ? read : whole));
  return partsOf(text.replace(SILENCED, ''))?.every(reads) === true;
};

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
  const items = itemFilesOf(calls.flatMap(call => commandOf(call.input) ?? []));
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
