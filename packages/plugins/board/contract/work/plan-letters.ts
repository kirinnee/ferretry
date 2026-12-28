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
 * Nothing said: nothing stays live. A link or a picture with a title in quotes is never asked about, it stays letters.
 */
interface StaysLive {
  /** `[words](address)` */
  readonly link?: (address: string) => boolean;
  /** `![words](address)` */
  readonly picture?: (address: string) => boolean;
}
const NOTHING: StaysLive = {};

const CODE_SPAN = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/gu;
const LINK = /(!?)\[([^[\]]*)\]\(([^\s()<>"'\\&]+)\)/gu;
// Bold that stands as a word of its own. In a path like "src/**/tests/**" the stars are characters of the path.
const BOLD = /((?<![^\s(])\*\*(?=\S)[^*]+?(?<=\S)\*\*(?![^\s.,;:!?)]))/u;

/** Characters that take no room or turn the ones around them. The joiners and the emoji sign count only where no script or emoji needs them. */
const UNSEEN =
  /[^\P{Cc}\t\n\r]|(?!\u200C|\u200D|[\uFE00-\uFE0F])\p{Default_Ignorable_Code_Point}|[\u2028\u2029\u2800\uFFF9-\uFFFB]|(?<![\p{Lo}\p{M}])\u200C|(?<![\p{Extended_Pictographic}\p{Lo}\p{M}\p{Emoji_Modifier}])\u200D|(?<![\p{Extended_Pictographic}\p{Lo}0-9#*])[\uFE00-\uFE0F]/gu;

/** A character that would not be seen, by its number: `<U+200B>`. */
const seen = (text: string): string =>
  text.replace(UNSEEN, each => `<U+${(each.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`);

const escaped = (text: string): string =>
  text
    // A pipe behind a backslash is a character of its cell: it stays one when the backslash is shown.
    .replace(/\\(\||(?=[!-/:-@[-`{-~]|$))/gu, (_, pipe: string) => (pipe === '' ? '\\\\' : '\\\\\\|'))
    // A `_` inside a word is only a `_`; a `*` or `~` with a space on both sides is only itself.
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/(?<=\S)[*~]|[*~](?=\S)/gu, '\\$&')
    .replace(/</gu, '\\<')
    .replace(/\[/gu, '\\[')
    .replace(/&(?=#?[\p{L}\p{N}]+;)/gu, '\\&')
    .replace(/`/gu, '\\`');

/** `draw` for everything but the code spans, which stay as they are: they are looked for FIRST, so no mark inside one is read as Markdown. */
const outsideCode = (text: string, draw: (words: string) => string): string => {
  let out = '';
  let from = 0;
  for (const span of text.matchAll(CODE_SPAN)) {
    out += draw(text.slice(from, span.index)) + span[0];
    from = span.index + span[0].length;
  }
  return out + draw(text.slice(from));
};

/** Text that a Markdown page draws letter for letter; a code span stays one, because every character of it is drawn. */
export const asWritten = (text: string): string => outsideCode(seen(text), escaped);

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

/** One line outside a code block: its list mark and its bold stay Markdown, every other character is shown. */
const proseLine = (line: string, live: StaysLive): string => {
  const [, lead = '', rest = ''] = /^(\s*(?:[-*+]\s+)?)(.*)$/su.exec(seen(line)) ?? [];
  // Three colons at the front of a line open a box of the reader's own, which folds what it holds.
  return lead + outsideCode(rest, withLinks(live)).replace(/^:::/u, lead === '' ? '\\:::' : ':::');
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
  for (const raw of markdown.split(/\r\n|\r|\n/u)) {
    const [, lead = '', mark = '', behind = ''] = FENCE.exec(raw) ?? [];
    if (open !== undefined) {
      if (mark !== '' && behind.trim() === '' && mark[0] === open.mark[0] && mark.length >= open.mark.length) {
        lines.push({ text: open.mark, closes: true });
        open = undefined;
      } else lines.push({ text: seen(raw.replace(/^\s*/u, spaces => spaces.slice(open?.indent ?? 0))) });
      continue;
    }
    if (mark !== '' && !(mark.startsWith('`') && behind.includes('`'))) {
      const words = behind.trim();
      const known = LANGUAGES.has(words.toLowerCase());
      if (words !== '' && !known) lines.push({ text: proseLine(words, live) });
      open = { mark, line: known ? mark + words : mark, indent: lead.length };
      lines.push({ text: open.line, opens: open });
      columns = 0;
      continue;
    }
    const text = proseLine(raw, live);
    const named = columnsOf(raw);
    if (raw.trim() === '') columns = 0;
    else if (named > 0) columns = columns === 0 ? named : Math.min(columns, named);
    lines.push({ text: columns === 0 ? text : wholeRow(text, columns) });
  }
  return lines;
};

/** A whole text, for a view that shows it on one page. */
export const letterForLetter = (markdown: string, live: StaysLive = NOTHING): string =>
  writtenLines(markdown, live)
    .map(line => line.text)
    .join('\n');
