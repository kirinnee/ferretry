/**
 * WHAT IS APPROVED IS SHOWN WHOLE (pure). A person says yes to one stored text, and the ferret that builds reads every character of it. So every text
 * with a yes beside it (the item's own copy of a plan, a task's plan on its page, a design's page) goes through THIS function on its way to the page:
 * headings, lists, quotes, tables, bold, slanted words and code still read as a page, and everything else stands there by its letters.
 *
 * It is said ONCE, by the view that hands the text to the prose, never over its own answer: a backslash the text holds is shown, so the backslashes
 * put in here would be shown the second time.
 *
 * What stays LIVE is the caller's word ({@link StaysLive}), and by default nothing does. Only a view that knows a link's whole address (a page of the
 * same design) or a picture's bytes (one of this version) may keep it, and only one that shows the source beside it a formula in a sentence.
 */

import { everySignSeen } from '@ferretry/std';
import { formulaEndAt } from '@ferretry/std/drawn-parts';

/**
 * What stays live of a text, asked for each address as the text writes it, a heading (`#…`) included: say yes only to one that is known to its end.
 * Nothing said: nothing stays live. A link or a picture with a title in quotes, or with an address outside (`https://…`), is never asked about: it stays
 * letters.
 */
interface StaysLive {
  /** `[words](address)` */
  readonly link?: (address: string) => boolean;
  /** `![words](address)` */
  readonly picture?: (address: string) => boolean;
  /**
   * A link to the outside web is a link, with its whole address behind it, and the box of a task (`- [x]`) is a box: every letter but the brackets
   * still stands there. A link whose words name an address themselves stays letters: they could name another one.
   */
  readonly beside?: boolean;
  /** A formula and a small part in a sentence (`$x^2$`, `:spark[3,5]`, `:kbd[Enter]`) are drawn: only for a view that puts the source of the line beside it. */
  readonly sourced?: boolean;
}
const NOTHING: StaysLive = {};

/** An outside link. Its address ends where every reader ends it, as a bare one does. */
const OUTSIDE = /\[([^[\]]+)\]\((https?:\/\/(?:[^\s()<>"'\\`|&]|&(?!#?[\p{L}\p{N}]+;))+)\)/uy;
const NAMES_AN_ADDRESS = /:\/\/|www\.|@/iu;
/** Words with a dot inside them, as an address has: `garden.example`. */
const DOTTED = /(?<![\p{L}\p{N}-])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
/** What a dot stands before in the name of a file, and no reader takes for an address. */
const FILE_ENDING =
  /\.(?:md|txt|pdf|csv|tsv|log|lock|json|ya?ml|toml|xml|html|css|[cm]?[jt]sx?|sh|py|rb|rs|go|java|sql|svg|png|jpe?g|gif|webp)$/iu;
/** Whether the words of a link name an address themselves, which could be another one than the link's. */
const nameAnAddress = (words: string): boolean =>
  NAMES_AN_ADDRESS.test(words) ||
  [...words.matchAll(DOTTED)].some(([word]) => /\.\p{L}{2,}$/u.test(word) && !FILE_ENDING.test(word));

/** What draws the letters of a formula unseen, over each other, or not at all, and a name of its own for one of these. */
const UNSEEN =
  /\\(?:[hv]?phantom|(?:text)?color|f?colorbox|(?:math)?[rlc]lap|smash|mathchoice|raisebox|[gex]?def|let|futurelet|(?:re|provide)?newcommand|[mh]?skip|m?kern|hspace)(?!\p{L})|(?<!\\)(?:\\\\)*%/u;
/** Whether the formula `tex` may hold words that nobody sees in its drawing: where somebody says yes to it, it stays letters. */
export const mayHideWords = (tex: string): boolean => UNSEEN.test(tex);
/** The small parts of a sentence, by the words that open them. A pipe would end a cell of a table. */
const SMALL_PART = /:(?:kbd|mouse|spark)\[[^\]\n|]{1,500}\]/uy;

const LINK = /(!?)\[([^[\]]*)\]\(([^\s()<>"'\\&]+)\)/gu;
// Bold, and slanted words, that stand as words of their own. In a path like "src/**/tests/**" the stars are characters of the path, and in "snake_case" or
// "__init__" the lines are. What is slanted begins with a letter or a number.
const MARKED =
  /(?<![^\s(])(?:\*\*(?=\S)([^*]+?)(?<=\S)\*\*|([*_])(?=[\p{L}\p{N}])((?:(?!\2).)+?)(?<=\S)\2)(?![^\s.,;:!?)])/gu;

const escaped = (text: string): string =>
  text
    // A pipe behind a backslash is a character of its cell: it stays one when the backslash is shown.
    .replace(/\\(\||(?=[!-/:-@[-`{-~]|$))/gu, (_, pipe: string) => (pipe === '' ? '\\\\' : '\\\\\\|'))
    // A `_` inside a word is only a `_`; a `*` or `~` with a space on both sides is only itself (at an end, a code span may stand beside it).
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/(?<=\S|^)[*~]|[*~](?=\S|$)/gu, '\\$&')
    .replace(/\[/gu, '\\[')
    // By name and not behind a backslash: an address right before one of them would take the backslash for its own.
    .replace(/&(?=#?[\p{L}\p{N}]+;)/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/`/gu, '\\`')
    // Two of them make a formula, which does not show its own signs (one on lines of its own is drawn with its source: `page-parts.ts`).
    .replace(/\$/gu, '\\$&')
    // An address with no `http` before it is only words: a page would make a link of it that does not say where it leads.
    .replace(/(?<=www)\./giu, '\\.');

/** Where a bare address ends: at a space, or at a sign that could be read as Markdown behind it. */
const ADDRESS = /^(?:https?|ftp):\/\/(?:[^\s<>`|\\&]|&(?!#?[\p{L}\p{N}]+;))+/iu;

/**
 * The address at the front of `text`, without the signs that belong to the sentence around it; '' when there is none. A run of such signs is only
 * asked from its first one: from each of them, a long run would take the square of its length.
 */
const addressAt = (text: string): string => {
  const whole = ADDRESS.exec(text)?.[0] ?? '';
  const words = whole.replace(/(?<![.,:;!?"'*_~])[.,:;!?"'*_~]+$/u, '');
  const closed =
    words.endsWith(')') && !words.includes('(') ? words.replace(/(?<![)\].,:;!?"'*_~])[)\].,:;!?"'*_~]+$/u, '') : words;
  return /:\/\/./u.test(closed) ? closed : '';
};

interface Drawn {
  readonly end: number;
  readonly kept: string;
}
/** The outside link at `at`, with its address behind it. */
const outsideLink = (text: string, at: number): Drawn | undefined => {
  OUTSIDE.lastIndex = at;
  const [all, words = '', address = ''] = OUTSIDE.exec(text) ?? [];
  if (all === undefined || words.trim() === '') return undefined;
  if (words === address) return { end: at + all.length, kept: `<${address}>` };
  return nameAnAddress(words)
    ? undefined
    : { end: at + all.length, kept: `[${escaped(words)}](${address}) (<${address}>)` };
};
/** The formula or the small part at `at`, as it stands. */
const inSentence = (text: string, at: number): Drawn | undefined => {
  if (text.charAt(at) === '$') {
    const end = formulaEndAt(text, at);
    const kept = text.slice(at, end);
    return end === undefined || mayHideWords(kept) ? undefined : { end, kept };
  }
  if (/[\p{L}\p{N}:]/u.test(text.charAt(at - 1))) return undefined;
  SMALL_PART.lastIndex = at;
  const all = SMALL_PART.exec(text)?.[0];
  return all === undefined ? undefined : { end: at + all.length, kept: all };
};

/** Only the marks that may stand before the words of a line. */
const AT_THE_FRONT = /^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*$/u;

/**
 * `draw` for everything but two things. The line is read once from the left, and whichever begins first wins:
 *  - A CODE SPAN stays as it is, because every sign inside one is drawn. Not one that holds a pipe: a row of a table is cut at its pipes before
 *    anybody looks for spans. Not one of three marks at the front of a line either: it would open a block for one reader and not for another.
 *  - AN ADDRESS stands between `<` and `>`, so it says where it ends. A bare one runs on to the next space and takes every sign behind it along.
 */
const outsideCode = (
  text: string,
  draw: (words: string) => string,
  live: StaysLive = NOTHING,
  drew?: () => void,
): string => {
  const ends = new Map<number, number[]>();
  for (const { 0: run, index } of [...text.matchAll(/`+/gu)].reverse()) {
    const places = ends.get(run.length);
    if (places === undefined) ends.set(run.length, [index]);
    else places.push(index);
  }
  const spent = new Set<number>();
  const marks = /`+|(?:https?|ftp):\/\/|[[$]|:(?=(?:kbd|mouse|spark)\[)/giu;
  let out = '';
  let from = 0;
  for (let mark = marks.exec(text); mark !== null; mark = marks.exec(text)) {
    const at = mark.index;
    let kept = '';
    let end = at;
    if (mark[0].startsWith('`')) {
      const places = ends.get(mark[0].length) ?? [];
      while ((places.at(-1) ?? text.length) <= at) places.pop();
      end = (places.at(-1) ?? at - mark[0].length) + mark[0].length;
      kept = text.slice(at, end);
      if (kept === '' || spent.has(at)) continue;
      // By its letters, both its marks too, so neither opens another span.
      if (kept.includes('|') || (mark[0].length > 2 && AT_THE_FRONT.test(text.slice(0, at)))) {
        spent.add(end - mark[0].length);
        continue;
      }
    } else if (mark[0] === '[' || mark[0] === '$' || mark[0] === ':') {
      // Behind a backslash, or as a picture, it is letters.
      if (/[\\!]/u.test(text.charAt(at - 1))) continue;
      const part =
        mark[0] === '[' ? live.beside === true && outsideLink(text, at) : live.sourced === true && inSentence(text, at);
      if (part === false || part === undefined) continue;
      end = part.end;
      kept = part.kept;
      if (mark[0] !== '[') drew?.();
    } else {
      const address = addressAt(text.slice(at));
      if (address === '') continue;
      end = at + address.length;
      kept = `<${address}>`;
    }
    out += draw(text.slice(from, at)) + kept;
    from = end;
    marks.lastIndex = end;
  }
  return out + draw(text.slice(from));
};

/** Text that a Markdown page draws letter for letter; a code span stays one, because every character of it is drawn. */
export const asWritten = (text: string): string => outsideCode(everySignSeen(text), escaped);

const withMarks = (words: string): string => {
  let out = '';
  let from = 0;
  for (const marked of words.matchAll(MARKED)) {
    const [all, bold, sign = '**', slanted = ''] = marked;
    out += `${escaped(words.slice(from, marked.index))}${sign}${escaped(bold ?? slanted)}${sign}`;
    from = marked.index + all.length;
  }
  return out + escaped(words.slice(from));
};

const withLinks =
  (live: StaysLive) =>
  (text: string): string => {
    let out = '';
    let from = 0;
    for (const link of text.matchAll(LINK)) {
      const [all, sign = '', words = '', target = ''] = link;
      if ((sign === '!' ? live.picture : live.link)?.(target) !== true) continue;
      // The words of a picture are drawn only when the picture is not, so they stand beside it too.
      const beside = sign === '' || words === '' ? '' : ` ${escaped(words)}`;
      out += `${withMarks(text.slice(from, link.index))}${sign}[${escaped(words)}](${target})${beside}`;
      from = link.index + all.length;
    }
    return out + withMarks(text.slice(from));
  };

/** Words far behind a list's mark or a quote's would be read as code: they stand right behind it. */
const nearItsMark = (line: string): string =>
  line.replace(/^[ \t]*(?:(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))[ \t]*)+/u, front =>
    front.replace(/(?<=[^ \t][ \t])[ \t]{4,}|(?<=[^ \t])[ \t]*\t[ \t]*/gu, (_, at: number) =>
      /[ \t]/u.test(front.charAt(at - 1)) ? '' : ' ',
    ),
  );

const HEADING = /^(?:[ \t]*(?:>|[-*+]|\d{1,9}[.)]))*[ \t]*#{1,6}[ \t]/u;
/** The signs that may end a heading's line are not drawn: these are. */
const hashesKept = (line: string): string => {
  const words = line.trimEnd();
  const from = words.length - (/#+$/u.exec(words.slice(-7))?.[0].length ?? 0);
  return from < words.length && HEADING.test(words) && /[ \t]/u.test(words.charAt(from - 1))
    ? `${words.slice(0, from)}\\${words.slice(from)}`
    : line;
};

/** One line outside a code block: its list mark, its bold and its slanted words stay Markdown, every other character is shown. */
const proseLine = (line: string, live: StaysLive, drew?: () => void): string => {
  const seen = everySignSeen(line);
  const [, lead = '', rest = ''] =
    (live.beside === true ? /^(\s*[-*+][ \t]+\[[ xX]\] (?=[^ \t]))(.*)$/su.exec(seen) : null) ??
    /^(\s*(?:[-*+]\s+)?)(.*)$/su.exec(seen) ??
    [];
  const words = outsideCode(rest, withLinks(live), live, drew);
  if (lead.trim() !== '') return hashesKept(lead + words);
  return hashesKept(
    lead +
      words
        // Three colons at the front of a line open a box of the reader's own, which folds what it holds.
        .replace(/^:::/u, '\\:::')
        // Two of them at the edge ask for the list of the headings.
        .replace(/^::(?=toc)/u, '\\::')
        // A line of these makes a heading of the line above it, and is not drawn.
        .replace(/^((?:>\s*)*)(=+\s*)$/u, '$1\\$2'),
  );
};

/** The pipes between the cells of a row, without the two that frame it: one behind a backslash is a character of its cell. */
const innerPipes = (line: string): readonly number[] => {
  const first = line.search(/[^\s>]/u);
  const last = line.trimEnd().length - 1;
  return [...line.matchAll(/\\.|\|/gsu)]
    .filter(each => each[0] === '|' && each.index !== first && each.index !== last)
    .map(each => each.index);
};

const underAHead = (line: string): boolean => line.includes('-') && !/[^|:\-\s>]/u.test(line);
/** How many columns the line under a table's head gives it; 0 when it is no such line. */
const columnsOf = (line: string): number => {
  const row = line.replace(/^[\s>]+/u, '').trimEnd();
  if (!/^[\s|:-]+$/u.test(row) || !/[|:]/u.test(row)) return 0;
  const cells = row.replace(/^\|/u, '').replace(/\|$/u, '').split('|');
  return cells.every(cell => /^:?-+:?$/u.test(cell.trim())) ? cells.length : 0;
};

/** A row with more cells than its table has columns: the page would draw only the first ones, so the rest stand in the last one. */
const wholeRow = (line: string, columns: number): string => {
  let out = '';
  let from = 0;
  for (const at of innerPipes(line).slice(columns - 1)) {
    out += `${line.slice(from, at)}\\`;
    from = at;
  }
  return out + line.slice(from);
};

/** How far in a line's words stand; a tab goes on to the next fourth place. */
const indentOf = (line: string): number => {
  let at = 0;
  for (const sign of line) {
    if (sign === '\t') at += 4 - (at % 4);
    else if (sign === ' ') at += 1;
    else break;
  }
  return at;
};

/** A list a line may stand in: where the words of its last item stand, in the text and on the page's side, and the number that item has. */
interface OpenList {
  words: number;
  written: number;
  readonly kind: string;
  last: number;
}
/** A line that ends every list it does not stand inside of, with no empty line before it: a rule, a heading, a quote, the line under a table's head. */
const ENDS_LISTS = /^(?:#{1,6}(?:[ \t]|$)|>|(?:[-*_][ \t]*){3,}$|[|:-][|:\- \t]*[|:-]$)/u;

/**
 * WHERE A LINE STANDS. Two readers do not always agree on where a list ends, and a line that is an item's words for one is code for the other. So every
 * line goes out exactly where the words of its own item stand, or less than four in when it is in no list: never far enough to be code.
 *
 * A page counts the items of a numbered list itself, from the first one's number on. A number that is not the next one would be drawn as another, so
 * such a line keeps its own number as a word (`counted`).
 */
const places = () => {
  const open: OpenList[] = [];
  let gap = true;
  let bare = false;
  /** The innermost list whose words stand no farther in than `indent`. */
  const around = (indent: number): OpenList | undefined => open.findLast(list => list.words <= indent);
  return {
    around,
    end: () => {
      open.length = 0;
    },
    /** A line without words. An item with nothing in it ends there. */
    empty: () => {
      if (bare) open.pop();
      bare = false;
      gap = true;
    },
    line: (raw: string): { readonly indent: number; readonly counted: boolean } => {
      const after = gap;
      gap = false;
      const indent = indentOf(raw);
      const rest = raw.trimStart();
      const ends = ENDS_LISTS.test(rest);
      const [mark = '', number, sign = ''] = ends ? [] : (/^(?:(\d{1,9})([.)])|[-+*])(?=[ \t]|$)/u.exec(rest) ?? []);
      const holder = around(indent);
      const at = holder?.written ?? Math.min(indent, 3);
      bare = mark !== '' && rest.trimEnd() === mark;
      if (mark === '') {
        if (after || ends) while (open.length > 0 && open.at(-1) !== holder) open.pop();
        return { indent: at, counted: true };
      }
      // An item with nothing in it does not end the words or the table above it: it is a line of theirs.
      if (bare && !after && open.length === 0) {
        bare = false;
        return { indent: at, counted: true };
      }
      while (open.length > 0 && open.at(-1) !== holder && open.at(-2) !== holder) open.pop();
      const beside = open.at(-1) === holder ? undefined : open.at(-1);
      const kind = number === undefined ? mark : sign;
      const count = Number(number ?? 0);
      const room = mark.length + (/^[ \t]{1,4}(?=[^ \t])/u.exec(rest.slice(mark.length))?.[0].length ?? 1);
      if (beside === undefined || beside.kind !== kind) {
        if (beside !== undefined) open.pop();
        open.push({ words: indent + room, written: at + room, kind, last: count });
        return { indent: at, counted: true };
      }
      // No item of the list, but a line of the one before it: its number stands there as a word.
      if (number !== undefined && count !== beside.last + 1) return { indent: at, counted: false };
      Object.assign(beside, { words: indent + room, written: at + room, last: count });
      return { indent: at, counted: true };
    },
  };
};

/**
 * The languages a code block may keep behind its mark: a code block of an approved text is ALWAYS plain code. Any other word there would make the reader
 * draw a part of its own (a picture, a chart, a tree) in place of the lines, or would not be drawn at all, so it stands above the block instead.
 */
const LANGUAGES: ReadonlySet<string> = new Set(
  (
    'bash c conf console cpp cs css csv diff dockerfile env go graphql html http ini java javascript js json json5 jsonc jsx kotlin lua make ' +
    'makefile markdown md nix patch php proto py python rb rs ruby rust sh shell sql swift text toml ts tsx txt typescript xml yaml yml zsh'
  ).split(' '),
);
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/su;

/** A mark for a code block that no line of the text ends. */
export const longerThanAny = (text: string): string =>
  '~'.repeat([...text.matchAll(/~+/gu)].reduce((most, run) => Math.max(most, run[0].length), 2) + 1);

/** The block a line opens: the line that opens it again on a next page, and the mark that closes it. */
export interface OpenedCode {
  readonly mark: string;
  readonly line: string;
}
export interface WrittenLine {
  readonly text: string;
  /** Which line of the text it was made of, from 0 on. */
  readonly at: number;
  /** The words behind the mark of the block that opens next, which stand above it. */
  readonly names?: true;
  /** On the line that opens a block: the words behind its mark, when that mark stands at the very edge of the page. */
  readonly word?: string;
  readonly opens?: OpenedCode;
  readonly closes?: true;
  /** It holds a formula or a small part that is drawn (`sourced`), so its source belongs beside it. */
  readonly sourced?: true;
}

/**
 * The lines of a text as they go to the page. A code block is drawn as it is. It always starts at the edge of the page, wherever it was written: inside
 * a list the list could end it earlier than its own last line does, and the lines after that would be no code any more.
 */
export const writtenLines = (markdown: string, live: StaysLive = NOTHING): readonly WrittenLine[] => {
  const lines: WrittenLine[] = [];
  let at = -1;
  const push = (line: Omit<WrittenLine, 'at'>): void => void lines.push({ ...line, at });
  let open: (OpenedCode & { readonly indent: number }) | undefined;
  // The columns of the table the lines may be in, until an empty line ends it: the fewest that any line named.
  let columns = 0;
  const lists = places();
  // Whether a line that stands four in is code of its own: after an empty line, in no list.
  let fresh = true;
  let inset = false;
  let last = '';
  let plain: string | undefined;
  for (const raw of markdown.split(/\r\n|\r|\n/u)) {
    at += 1;
    const [, lead = '', mark = '', behind = ''] = FENCE.exec(raw) ?? [];
    const deep = /^(?: {4}| {0,3}\t)/u.test(raw) && raw.trim() !== '';
    if (inset && open !== undefined && !deep && raw.trim() !== '') {
      // It ended with the line before: this one is no part of it.
      lines.push({ text: open.mark, at: at - 1, closes: true });
      open = undefined;
      inset = false;
    } else if (open === undefined && deep && fresh && lists.around(indentOf(raw)) === undefined) {
      plain ??= longerThanAny(markdown);
      open = { mark: plain, line: plain, indent: 4 };
      inset = true;
      columns = 0;
      push({ text: plain, opens: open });
    }
    fresh = /^[ \t]*$/u.test(raw);
    const before = last;
    last = raw;
    if (open !== undefined) {
      if (
        !inset &&
        mark !== '' &&
        behind.trim() === '' &&
        mark[0] === open.mark[0] &&
        mark.length >= open.mark.length
      ) {
        push({ text: open.mark, closes: true });
        open = undefined;
      } else push({ text: everySignSeen(raw.replace(/^\s*/u, spaces => spaces.slice(open?.indent ?? 0))) });
      continue;
    }
    if (mark !== '' && !(mark.startsWith('`') && behind.includes('`'))) {
      const words = behind.trim();
      const known = LANGUAGES.has(words.toLowerCase());
      const above = proseLine(nearItsMark(words), live);
      if (words !== '' && !known) push({ text: columns === 0 ? above : wholeRow(above, columns), names: true });
      open = { mark, line: known ? mark + words : mark, indent: lead.length };
      push({ text: open.line, opens: open, ...(lead === '' ? { word: words } : {}) });
      columns = 0;
      lists.end();
      continue;
    }
    if (fresh) {
      lists.empty();
      columns = 0;
      push({ text: '' });
      continue;
    }
    const named = columnsOf(raw);
    // A line that may be the one under a table's head for one reader and not for another: an empty line between the two, and it is for none.
    if (named === 0 && before.includes('|') && underAHead(raw)) {
      lists.empty();
      columns = 0;
      push({ text: '' });
    }
    const { indent, counted } = lists.line(raw);
    let sourced = false;
    const words = proseLine(nearItsMark(' '.repeat(indent) + raw.trimStart()), live, () => {
      sourced = true;
    });
    const text = counted ? words : words.replace(/^(\s*\d+)/u, '$1\\');
    if (named > 0) columns = columns === 0 ? named : Math.min(columns, named);
    push({ text: columns === 0 ? text : wholeRow(text, columns), ...(sourced ? { sourced: true } : {}) });
  }
  if (inset && open !== undefined) push({ text: open.mark, closes: true });
  return lines;
};

/** A whole text, for a view that shows it on one page. */
export const letterForLetter = (markdown: string, live: StaysLive = NOTHING): string =>
  writtenLines(markdown, live)
    .map(line => line.text)
    .join('\n');
