/**
 * THE WORDS OF AN ITEM AS EVERY READER GETS THEM (the page, `fy agenda show`, the MCP server): the short lines over its tabs, and "Now", its first
 * tab, whose last paragraph says what is needed. A ferret writes exactly these two (`overview`, `now`). An item stored before has its words in more parts
 * (what the owner wanted, where it stood, the context, what it rested on, the need); {@link itemWords} puts them into the same two, in one order, and loses none.
 */

/** One line over the tabs: a short label and what it says. */
export interface OverviewLine {
  readonly label: string;
  readonly text: string;
  /** A person's own words, for a place that shows them only when asked. */
  readonly more?: string | undefined;
}
export const MAX_OVERVIEW_LINES = 3;
export const MAX_OVERVIEW_LABEL = 24;
export const MAX_OVERVIEW_TEXT = 240;
export const MAX_OVERVIEW_MORE = 1_000;
/** What a line has room for on the pages of today, and the one sentence for a longer one, whichever of the two limits it met. */
export const OVERVIEW_ROOM = { label: 16, text: 90 } as const;
export const OVERVIEW_TOO_LONG = `a line of overview is short: its label up to ${OVERVIEW_ROOM.label} characters, its text up to ${OVERVIEW_ROOM.text}`;
/** The line made of an item stored before is cut here. */
const CUT_AT = 90;

export interface ItemWords {
  readonly overview: readonly OverviewLine[];
  readonly now: string;
  /** The last paragraph of `now`: what is needed, for the places with room for one line. Absent when it ends in a list, a table or a drawing. */
  readonly need?: string;
}

/** The parts of a stored item these words are made of. */
export interface StoredWords {
  readonly premise: string;
  readonly whereWeAre: string;
  /** Its plain context: read only when the item has no page. */
  readonly context?: string | undefined;
  readonly page?:
    | {
        readonly overview?: readonly OverviewLine[] | undefined;
        readonly need?: string | undefined;
        readonly basis?: string | undefined;
        readonly around?: string | undefined;
        readonly idea?: true | undefined;
        readonly leftOut: Iterable<string>;
      }
    | undefined;
}

/** The paragraphs of a text; a fence is one, whatever blank lines are in it. */
export function paragraphs(text: string): readonly string[] {
  const found: string[][] = [];
  let open: string[] | undefined;
  let fence = '';
  for (const line of text.trim().split(/\r?\n/u)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1] ?? '';
    if (fence === '' && mark === '' && line.trim() === '') {
      open = undefined;
      continue;
    }
    if (open === undefined) {
      open = [];
      found.push(open);
    }
    open.push(line);
    if (fence === '') fence = mark;
    else if (mark.startsWith(fence)) fence = '';
  }
  return found.map(lines => lines.join('\n')).filter(each => each.trim() !== '');
}

/** A list, a table, a quote, a heading, a fence: no sentence that says what is needed. */
const NO_SENTENCE = /^ {0,3}(?:[-*+] |\d+[.)] |>|#{1,6} |\||`{3}|~{3})/u;

/** What is needed: the last paragraph, when it is plain words. */
export const needOf = (now: string): string | undefined => {
  const last = paragraphs(now).at(-1);
  return last === undefined || NO_SENTENCE.test(last) ? undefined : last;
};

const WANTED = 'You wanted';
const IDEA = 'My idea';

/** The line for a text of any length: its first line, cut at a word. */
const lineOf = (text: string): string => {
  const line = (text.trim().split(/\r?\n/u)[0] ?? '').replace(/^(?:>|#{1,6}|[-*+])\s+/u, '').trim();
  if (line.length <= CUT_AT) return line;
  const cut = line.slice(0, CUT_AT - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trimEnd()}…`;
};

/** The line for an item that has none of its own: its title. */
export const aboutLine = (title: string): OverviewLine => ({ label: 'About', text: lineOf(title) });

/** `need` is given, never guessed: an item of before that left its need out has none, whatever its last paragraph says. */
const withNeed = (overview: readonly OverviewLine[], now: string, need: string | undefined): ItemWords => {
  // As it stands in `now`: a blank at its end would let a reader miss that it is said there already.
  const asked = need?.trim() ?? '';
  return { overview, now, ...(asked === '' ? {} : { need: asked }) };
};

export function itemWords(stored: StoredWords): ItemWords {
  const { page, premise, whereWeAre } = stored;
  if (page?.overview !== undefined) return withNeed(page.overview, whereWeAre, needOf(whereWeAre));
  const leftOut = new Set(page?.leftOut);
  const about = leftOut.has('about') ? '' : premise.trim();
  const line = lineOf(about);
  // What the line cannot hold whole stands whole in "Now": no word of an item is lost.
  const whole = line === about ? undefined : about;
  const said =
    page === undefined
      ? [whole, whereWeAre, stored.context]
      : [
          page.around,
          whole,
          leftOut.has('where') ? undefined : whereWeAre,
          page.basis === undefined ? undefined : `Based on: ${page.basis}`,
          leftOut.has('need') ? undefined : page.need,
        ];
  const parts: string[] = [];
  for (const part of said) {
    const text = part?.trim() ?? '';
    if (text !== '' && !parts.includes(text)) parts.push(text);
  }
  return withNeed(
    line === '' ? [] : [{ label: page === undefined ? 'About' : page.idea === true ? IDEA : WANTED, text: line }],
    parts.join('\n\n'),
    page === undefined ? undefined : leftOut.has('need') ? undefined : page.need,
  );
}
