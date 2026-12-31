/**
 * A PERSON'S OWN WORDS, READY TO BE READ AS DURIAN MARKDOWN. A person types a message, not a document: `2*3*4`, `List<Rose>`, `3. no`, `C:\*`,
 * `[1]:` and `---` are letters to them, and Markdown would take some of them away, or draw them as something else.
 *
 * So the rule stands the other way round here: ONLY WHAT CLEARLY READS AS A MARK STAYS ONE, everything else is a letter and gets a backslash before it, which
 * the reader takes off again. A mark is: a heading, a bullet, a quote, a table that holds every cell of its rows, a closed fence or box, code between
 * back-ticks, a link with an address of the web, and `**` `__` `~~` `*` `_` in pairs around words. Code, addresses and references are handed on untouched.
 * Pure; `marks` says whether anything is left to draw at all.
 */
import { findReferences } from '@ferretry/app/references/grammar';
import { closesBox, opensDrawnBox } from '../../contract/drawn-parts.ts';

interface Typed {
  /** What the reader is given. */
  readonly source: string;
  /** Something in it is drawn as more than the letters it is. */
  readonly marks: boolean;
}

/** A piece no rule looks into stands in the line as a number between private signs: these two where it is a word to the marks around it, those two where it is not. */
const [WORD, WORD_END, SIGN, SIGN_END] = ['\uE000', '\uE001', '\uE002', '\uE003'];
/** Stands before a star or a line that is a letter, until the other signs have their backslash. */
const LETTER = '\uE004';
const HELD = /[\uE000\uE002](\d+)[\uE001\uE003]/gu;
const PRIVATE = /[\uE000-\uE003]/u;
const CODE = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/gu;
const LINK = /(?<![\p{L}\p{N}!\\\]])\[([^[\]\n]+)\]\((https?:\/\/[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)\)/gu;
const ADDRESS =
  /<https?:\/\/[^\s<>]+>|(?:https?:\/\/|(?<![\p{L}\p{N}])www\.)[^\s<>`\uE000-\uE003]*[^\s<>`\uE000-\uE003.,;:!?'")*_~\]]/gu;
const MAIL = /[a-z0-9][\w.+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+/giu;
const RUN = /~+|\*+|_+/gu;

/** A mark opens nothing behind these: `2*3`, `a/*`, `git:*`. */
const INSIDE_A_WORD = /[\p{L}\p{N}/:\uE001]/u;
const GOES_ON = /[\p{L}\p{N}/\uE000]/u;
const BEGINS = /[\p{L}\p{N}"'\u201C\u2018([{\uE000\uE002]/u;
/** Two stars mean more than one: a sign may stand behind them too. */
const BEGINS_BOLD = /[\p{L}\p{N}"'\u201C\u2018([{\uE000\uE002#$\u20AC+@&%-]/u;
const ENDS = /[\p{L}\p{N}"'\u201D\u2019)\]}.,!?:;%\uE001\uE003]/u;
const is = (kind: RegExp, sign: string | undefined): boolean => sign !== undefined && kind.test(sign);
const SIDE_BY_SIDE = 12;
const isMark = (sign: string | undefined): boolean => sign === '*' || sign === '_' || sign === '~';

/** Where the marks in a paragraph stand that are pairs around words: `[from, to)` of each. */
function pairs(text: string): ReadonlySet<number> {
  const kept = new Set<number>();
  const open: { readonly mark: string; readonly at: number }[] = [];
  for (const { 0: mark, index } of text.matchAll(RUN)) {
    if (mark.startsWith('~') ? mark.length !== 2 : mark.length > 3) continue;
    // Marks may stand side by side (`**_so_**`): what counts is the sign before the first and after the last of them.
    let before = index - 1;
    while (index - before < SIDE_BY_SIDE && isMark(text[before])) before -= 1;
    let after = index + mark.length;
    while (after - index < SIDE_BY_SIDE && isMark(text[after])) after += 1;
    const [left, right] = [text[before], text[after]];
    const pair = open.findLastIndex(each => each.mark === mark);
    const from = open[pair];
    if (from !== undefined && is(ENDS, left) && !is(GOES_ON, right)) {
      const inside = text.slice(from.at + mark.length, index);
      // `__init__` is the name of a file, and nothing else stands between such lines.
      if (!(mark === '__' && /^\w+$/u.test(inside)) && !/\n[ \t]*\n/u.test(inside)) {
        for (const start of [from.at, index]) for (let at = 0; at < mark.length; at += 1) kept.add(start + at);
        open.length = pair;
        continue;
      }
    }
    if (is(mark.length === 2 ? BEGINS_BOLD : BEGINS, right) && !is(INSIDE_A_WORD, left)) open.push({ mark, at: index });
  }
  return kept;
}

/** What Markdown would read in a line that is no mark here. */
const SIGNS = /[\\`[\]{}^$=<|]|&(?=#?[a-z0-9]{1,32};)|(?<=<\/?[a-z][^<>\n]*)>/giu;

/** One stretch of lines with no fence in it: the lines that open something are told first, then the marks inside them. */
function words(text: string): Typed {
  let marks = false;
  const held: string[] = [];
  /** `word`: to the marks around it, it is one. `drawn`: it is more than the letters it is. */
  const hold = (piece: string, { word = false, drawn = true } = {}): string => {
    marks ||= drawn;
    held.push(piece);
    return `${word ? WORD : SIGN}${held.length - 1}${word ? WORD_END : SIGN_END}`;
  };
  const back = (value: string): string => {
    let out = value;
    // A link's name may hold a held piece itself.
    while (PRIVATE.test(out)) out = out.replace(HELD, (_all, at: string) => held[Number(at)] ?? '');
    return out;
  };
  // Code first: nothing in it is a mark. Only inside a paragraph, and never over the line that opens another thing.
  let rest = text.replace(CODE, (all: string, _marks: string, inside: string) =>
    /\n[ \t]*(?:[^\s\p{L}\p{N}("']|\n|\d+[.)])/u.test(inside) ? all : hold(all, { word: true }),
  );
  rest = rest.replace(LINK, (_all, name: string, address: string) => {
    const [from, to] = [hold('['), hold(`](${address})`)];
    return `${from}${name}${to}`;
  });
  rest = rest
    // In angle brackets it ends where it ends here, also where a sign follows it at once.
    .replace(ADDRESS, (all, at: number, whole: string) =>
      hold(all.startsWith('http') && /\S/u.test(whole[at + all.length] ?? '') ? `<${all}>` : all, { word: true }),
    )
    .replace(MAIL, all => hold(all, { word: true, drawn: false }));
  let at = 0;
  let signs = '';
  for (const match of findReferences(rest)) {
    if (PRIVATE.test(match.raw)) continue;
    signs += rest.slice(at, match.start) + hold(match.raw, { word: true, drawn: false });
    at = match.end;
  }
  rest = signs + rest.slice(at);

  const lines = rest.split('\n');
  const table = tableLines(lines);
  const front = lines.map((line, index) => {
    if (table.has(index)) {
      marks = true;
      // The pipes stay, and the line under the head whole.
      return table.get(index) === 'rule' ? hold(line) : line.replace(/\|/gu, () => hold('|'));
    }
    return opening(line.trimEnd(), hold, lines[index - 1] ?? '');
  });
  rest = front.join('\n');
  const kept = pairs(rest);
  marks ||= kept.size > 0;
  const written = [...rest.matchAll(/[\s\S]/gu)]
    .map(({ 0: sign, index }) => (isMark(sign) && !kept.has(index) ? LETTER + sign : sign))
    .join('');
  return { source: back(written.replace(SIGNS, '\\$&').replaceAll(LETTER, '\\')), marks };
}

type Hold = (piece: string, how?: { readonly word?: boolean; readonly drawn?: boolean }) => string;

/** What opens a line: a heading, a bullet, a quote stay; a number, a rule, a plus and four spaces are what was typed. */
function opening(line: string, hold: Hold, before: string): string {
  const letter = (sign: string): string => hold(`\\${sign}`, { drawn: false });
  const quote = /^( {0,3}>(?= |$) ?)(.*)$/su.exec(line);
  if (quote !== null) return hold(quote[1] ?? '') + opening(quote[2] ?? '', hold, '');
  const heading = /^( {0,3}#{1,6} +)(?=\S)(.*?)( +)?(#+)?$/su.exec(line);
  if (heading !== null) {
    const [, mark = '', name = '', space = '', end = ''] = heading;
    return hold(mark) + name + space + (end === '' ? '' : letter(end[0] ?? '') + end.slice(1));
  }
  const bullet = /^([ \t]*)([-*])( {1,4}|\t)(?=\S)(.*)$/su.exec(line);
  if (bullet !== null && !/^[ \t]*([-*])(?:[ \t]*\1){2,}$/u.test(line)) {
    const [, room = '', sign = '', space = '', rest = ''] = bullet;
    // Deeper than three spaces it is a bullet only under another one; anywhere else four spaces open code.
    if (room.length < 4 || /^[ \t]*[-*] /u.test(before)) {
      const box = /^\[[ xX]\] (?=\S)/u.exec(rest)?.[0] ?? '';
      return hold(room + sign + space + box) + rest.slice(box.length);
    }
  }
  // Four spaces after an empty line open code: they stay as wide as they are, and are no mark.
  const wide = /^[ \t]*/u.exec(line)?.[0].replaceAll('\t', '    ') ?? '';
  return (
    (wide.length < 4 ? wide : '\u00A0'.repeat(wide.length)) +
    line
      .trimStart()
      .replace(/^(?:[-+=#>]|:(?=::))/u, letter)
      .replace(/^(\d{1,9})([.)])(?=\s|$)/u, (_all, number: string, sign: string) => number + letter(sign))
  );
}

const cellsOf = (line: string): number =>
  line
    .trim()
    .replace(/^\||\|$/gu, '')
    .split('|').length;

/** The lines of a table that shows every cell typed: its head, the rule under it and its rows, none of them longer than the head. */
function tableLines(lines: readonly string[]): ReadonlyMap<number, 'row' | 'rule'> {
  const found = new Map<number, 'row' | 'rule'>();
  for (let at = 1; at < lines.length; at += 1) {
    const [head = '', rule = ''] = [lines[at - 1], lines[at]];
    if (!/^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/u.test(rule) || !rule.includes('|')) continue;
    if (!head.includes('|') || head.includes('\\') || found.has(at - 1) || cellsOf(head) !== cellsOf(rule)) continue;
    let end = at + 1;
    while (end < lines.length && (lines[end] ?? '').includes('|')) end += 1;
    if (lines.slice(at + 1, end).some(row => row.includes('\\') || cellsOf(row) > cellsOf(head))) continue;
    for (let row = at - 1; row < end; row += 1) found.set(row, row === at ? 'rule' : 'row');
  }
  return found;
}

const FENCE = /^((?: {0,3}>)* {0,3}(?:[-*] +)?)(`{3,}|~{3,})([^\n]*)$/u;

/** The line that closes the fence opened at `from`, or undefined: then its marks are letters. */
function fenceEnd(lines: readonly string[], from: number): number | undefined {
  const [, , mark = '', info = ''] = FENCE.exec(lines[from] ?? '') ?? [];
  if (mark === '' || (mark.startsWith('`') && info.includes('`'))) return undefined;
  for (let at = from + 1; at < lines.length; at += 1) {
    const close = /^[ >]*(`{3,}|~{3,})[ \t]*$/u.exec(lines[at] ?? '')?.[1];
    if (close?.startsWith(mark) === true) return at;
  }
  return undefined;
}

/** The line that ends the box `from` opens (tabs, rows that open), or undefined. */
function boxEnd(lines: readonly string[], from: number): number | undefined {
  if (!opensDrawnBox(lines[from] ?? '')) return undefined;
  for (let at = from + 1; at < lines.length; at += 1) {
    const end = fenceEnd(lines, at);
    if (end !== undefined) at = end;
    else if (closesBox(lines[at] ?? '')) return at;
    else if (/^:::[a-z]/u.test(lines[at] ?? '')) return undefined;
  }
  return undefined;
}

export function asTyped(text: string): Typed {
  const lines = text
    .replace(/\r\n?/gu, '\n')
    .replace(/[\uE000-\uE004]/gu, '')
    .split('\n');
  const out: string[] = [];
  let marks = false;
  let own: string[] = [];
  const flush = (): void => {
    if (own.length === 0) return;
    const read = words(own.join('\n'));
    marks ||= read.marks;
    out.push(read.source);
    own = [];
  };
  const ends = new Set<number>();
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? '';
    const box = boxEnd(lines, at);
    if (box !== undefined) ends.add(box);
    if (box !== undefined || ends.has(at)) {
      flush();
      out.push(line);
      marks = true;
      continue;
    }
    const end = fenceEnd(lines, at);
    if (end === undefined) {
      own.push(line);
      continue;
    }
    flush();
    out.push(...lines.slice(at, end + 1));
    marks = true;
    at = end;
  }
  flush();
  return { source: out.join('\n'), marks };
}
