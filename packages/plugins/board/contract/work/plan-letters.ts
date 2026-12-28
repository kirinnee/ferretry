/**
 * WHAT IS APPROVED IS SHOWN WHOLE (pure). A person says yes to one stored text, and the ferret that builds reads every character of it. So every text
 * with a yes beside it (the item's own copy of a plan, a task's plan on its page, a design's page) goes through THIS function on its way to the page:
 * headings, lists, quotes, tables, bold and code still read as a page, and everything else stands there by its letters.
 *
 * It is said ONCE, by the view that hands the text to the prose, never over its own answer: a backslash the text holds is shown, so the backslashes
 * put in here would be shown the second time.
 *
 * What stays LIVE is the caller's word ({@link StaysLive}), and by default nothing does. Only a view that knows a link's whole address (a page of the
 * same design) or a picture's bytes (one of this version) may keep it.
 */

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
}
const NOTHING: StaysLive = {};

const LINK = /(!?)\[([^[\]]*)\]\(([^\s()<>"'\\&]+)\)/gu;
// Bold that stands as a word of its own. In a path like "src/**/tests/**" the stars are characters of the path.
const BOLD = /((?<![^\s(])\*\*(?=\S)[^*]+?(?<=\S)\*\*(?![^\s.,;:!?)]))/u;

/** Characters that take no room or turn the ones around them. The joiners and the emoji sign count only where no script or emoji needs them. */
const UNSEEN =
  /[^\P{Cc}\t\n\r]|(?!\u200C|\u200D|[\uFE00-\uFE0F])\p{Default_Ignorable_Code_Point}|[\u2028\u2029\u2800\uFFF9-\uFFFB]|(?<![\p{Lo}\p{M}])\u200C|(?<![\p{Extended_Pictographic}\p{Lo}\p{M}\p{Emoji_Modifier}])\u200D|(?<![\p{Extended_Pictographic}\p{Lo}0-9#*])[\uFE00-\uFE0F]/gu;

/** A text in which every character is seen: one that takes no room stands by its number, `<U+200B>`. */
export const everySignSeen = (text: string): string =>
  text.replace(UNSEEN, each => `<U+${(each.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`);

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
    // An address with no `http` before it is only words: a page would make a link of it that does not say where it leads.
    .replace(/(?<=www)\./giu, '\\.');

/** Where a bare address ends: at a space, or at a sign that could be read as Markdown behind it. */
const ADDRESS = /^(?:https?|ftp):\/\/(?:[^\s<>`|\\&]|&(?!#?[\p{L}\p{N}]+;))+/iu;

/** The address at the front of `text`, without the signs that belong to the sentence around it; '' when there is none. */
const addressAt = (text: string): string => {
  const whole = ADDRESS.exec(text)?.[0] ?? '';
  const words = whole.replace(/[.,:;!?"'*_~]+$/u, '');
  const closed = words.endsWith(')') && !words.includes('(') ? words.replace(/[)\].,:;!?"'*_~]+$/u, '') : words;
  return /:\/\/./u.test(closed) ? closed : '';
};

/** Only the marks that may stand before the words of a line. */
const AT_THE_FRONT = /^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*$/u;

/**
 * `draw` for everything but two things. The line is read once from the left, and whichever begins first wins:
 *  - A CODE SPAN stays as it is, because every sign inside one is drawn. Not one that holds a pipe: a row of a table is cut at its pipes before
 *    anybody looks for spans. Not one of three marks at the front of a line either: it would open a block for one reader and not for another.
 *  - AN ADDRESS stands between `<` and `>`, so it says where it ends. A bare one runs on to the next space and takes every sign behind it along.
 */
const outsideCode = (text: string, draw: (words: string) => string): string => {
  const ends = new Map<number, number[]>();
  for (const { 0: run, index } of [...text.matchAll(/`+/gu)].reverse()) {
    const places = ends.get(run.length);
    if (places === undefined) ends.set(run.length, [index]);
    else places.push(index);
  }
  const spent = new Set<number>();
  const marks = /`+|(?:https?|ftp):\/\//giu;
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

const withBold = (words: string): string =>
  words
    .split(BOLD)
    .map((part, at) => (at % 2 === 1 ? `**${escaped(part.slice(2, -2))}**` : escaped(part)))
    .join('');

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
      out += `${withBold(text.slice(from, link.index))}${sign}[${escaped(words)}](${target})${beside}`;
      from = link.index + all.length;
    }
    return out + withBold(text.slice(from));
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

/** One line outside a code block: its list mark and its bold stay Markdown, every other character is shown. */
const proseLine = (line: string, live: StaysLive): string => {
  const [, lead = '', rest = ''] = /^(\s*(?:[-*+]\s+)?)(.*)$/su.exec(everySignSeen(line)) ?? [];
  const words = outsideCode(rest, withLinks(live));
  if (lead.trim() !== '') return hashesKept(lead + words);
  return hashesKept(
    lead +
      words
        // Three colons at the front of a line open a box of the reader's own, which folds what it holds.
        .replace(/^:::/u, '\\:::')
        // A line of these makes a heading of the line above it, and is not drawn.
        .replace(/^=+\s*$/u, '\\$&'),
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

interface OrderedPlace {
  readonly content: number;
  readonly kind: string;
  last: number;
}
/**
 * The lists a line may stand in. A page counts the items of a numbered list itself, from the first one's number on, so a number that is not the next one
 * would be drawn as another: such a line keeps its own number as a word.
 */
const countsLists = (): {
  readonly item: (line: string) => boolean;
  readonly inside: () => boolean;
  readonly end: () => void;
} => {
  const open: OrderedPlace[] = [];
  let gap = false;
  let bare = false;
  const leave = (indent: number): void => {
    while (open.length > 0 && indent < (open.at(-1)?.content ?? 0)) open.pop();
  };
  return {
    end: () => {
      open.length = 0;
    },
    inside: () => open.length > 0,
    /** Whether the line is an item whose number is not the one a page would draw. */
    item: line => {
      if (/^[ \t]*$/u.test(line)) {
        // An item with nothing in it ends at an empty line.
        if (bare) open.pop();
        bare = false;
        gap = true;
        return false;
      }
      const after = gap;
      gap = false;
      const [all = '', lead = '', number, sign = ''] =
        /^([ \t]*)(?:(\d{1,9})([.)])|([-+*]))(?=[ \t]|$)/u.exec(line) ?? [];
      const indent = /^[ \t]*/u.exec(line)?.[0].length ?? 0;
      bare = all !== '' && line.trim() === all.trim();
      if (all === '') {
        if (after || /^[ \t]*(?:#{1,6}[ \t]|>)/u.test(line)) leave(indent);
        return false;
      }
      // The list this item goes on with is the one inside the same item as itself, wherever its own mark stands.
      while (open.length > 1 && lead.length < (open.at(-2)?.content ?? 0)) open.pop();
      const list = open.at(-1);
      const kind = number === undefined ? all.trim() : sign;
      const count = Number(number ?? 0);
      if (list === undefined || lead.length >= list.content || list.kind !== kind) {
        if (list !== undefined && lead.length < list.content) open.pop();
        open.push({ content: all.length + 1, kind, last: count });
        return false;
      }
      if (number === undefined) return false;
      if (count !== list.last + 1) return true;
      list.last = count;
      return false;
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
  readonly opens?: OpenedCode;
  readonly closes?: true;
}

/**
 * The lines of a text as they go to the page. A code block is drawn as it is. It always starts at the edge of the page, wherever it was written: inside
 * a list the list could end it earlier than its own last line does, and the lines after that would be no code any more.
 */
export const writtenLines = (markdown: string, live: StaysLive = NOTHING): readonly WrittenLine[] => {
  const lines: WrittenLine[] = [];
  let open: (OpenedCode & { readonly indent: number }) | undefined;
  // The columns of the table the lines may be in, until an empty line ends it: the fewest that any line named.
  let columns = 0;
  const lists = countsLists();
  // Whether a line that stands four in is code of its own: after an empty line, in no list.
  let fresh = true;
  let inset = false;
  let plain: string | undefined;
  for (const raw of markdown.split(/\r\n|\r|\n/u)) {
    const [, lead = '', mark = '', behind = ''] = FENCE.exec(raw) ?? [];
    const deep = /^(?: {4}| {0,3}\t)/u.test(raw) && raw.trim() !== '';
    if (inset && open !== undefined && !deep && raw.trim() !== '') {
      lines.push({ text: open.mark, closes: true });
      open = undefined;
      inset = false;
    } else if (open === undefined && deep && fresh && !lists.inside()) {
      plain ??= longerThanAny(markdown);
      open = { mark: plain, line: plain, indent: 4 };
      inset = true;
      columns = 0;
      lines.push({ text: plain, opens: open });
    }
    fresh = /^[ \t]*$/u.test(raw);
    if (open !== undefined) {
      if (
        !inset &&
        mark !== '' &&
        behind.trim() === '' &&
        mark[0] === open.mark[0] &&
        mark.length >= open.mark.length
      ) {
        lines.push({ text: open.mark, closes: true });
        open = undefined;
      } else lines.push({ text: everySignSeen(raw.replace(/^\s*/u, spaces => spaces.slice(open?.indent ?? 0))) });
      continue;
    }
    if (mark !== '' && !(mark.startsWith('`') && behind.includes('`'))) {
      const words = behind.trim();
      const known = LANGUAGES.has(words.toLowerCase());
      const above = proseLine(words, live);
      if (words !== '' && !known) lines.push({ text: columns === 0 ? above : wholeRow(above, columns) });
      open = { mark, line: known ? mark + words : mark, indent: lead.length };
      lines.push({ text: open.line, opens: open });
      columns = 0;
      lists.end();
      continue;
    }
    // Far in, but no code of its own: a row under a table would become one there.
    const near = nearItsMark(deep && !lists.inside() ? `   ${raw.trimStart()}` : raw);
    const own = lists.item(near);
    const text = own ? proseLine(near, live).replace(/^(\s*\d+)/u, '$1\\') : proseLine(near, live);
    const named = columnsOf(raw);
    if (fresh) columns = 0;
    else if (named > 0) columns = columns === 0 ? named : Math.min(columns, named);
    lines.push({ text: columns === 0 ? text : wholeRow(text, columns) });
  }
  if (inset && open !== undefined) lines.push({ text: open.mark, closes: true });
  return lines;
};

/** A whole text, for a view that shows it on one page. */
export const letterForLetter = (markdown: string, live: StaysLive = NOTHING): string =>
  writtenLines(markdown, live)
    .map(line => line.text)
    .join('\n');
