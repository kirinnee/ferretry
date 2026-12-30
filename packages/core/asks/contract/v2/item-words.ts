/**
 * THE WORDS OF AN ITEM AS EVERY READER GETS THEM (the page, `fy agenda show`, the MCP server): the boxes over its tabs, three at most, and "Now", its first
 * tab, whose last paragraph says what is needed. A ferret writes exactly these two (`overview`, `now`) and may leave the boxes out. An item stored before has
 * its words in more parts (what the owner wanted, where it stood, the context, what it rested on, the need); {@link itemWords} puts them into the same two and
 * loses none. A box is never cut: a part too long for one stands whole in "Now".
 */

/** One box over the tabs: its name, what it says, and (under "More") a person's own words. */
export interface OverviewLine {
  readonly label: string;
  readonly text: string;
  readonly more?: string | undefined;
}
export const MAX_OVERVIEW_LINES = 3;
export const MAX_OVERVIEW_LABEL = 24;
export const MAX_OVERVIEW_TEXT = 240;
export const MAX_OVERVIEW_MORE = 1_000;
/** The one sentence for a box that is too long, whichever of its two limits it met. */
export const OVERVIEW_TOO_LONG = `a box of overview is short: its label up to ${MAX_OVERVIEW_LABEL} characters, its text up to ${MAX_OVERVIEW_TEXT}`;
/** The names of the boxes an item gets when its ferret picks none (the app's `item-cards.ts` draws them). */
export const CONTEXT_CARD = 'Context';
export const WHERE_CARD = 'Where we are';
export const NEED_CARD = 'What I need from you';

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
        /** The item's type, where the caller has it: the line "You asked:" is no need in a Got it only. */
        readonly type?: string | undefined;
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

/**
 * The line a Got it that answers a question ends with, in the ferret's own words: what was asked, in a few words ("You asked ^A3: how fast is A?").
 * It is neither news nor a need, and never a quote: a line with `>` is the person's own words and nothing else. ONLY THIS FORM counts: `You asked:`
 * or `You asked ^A3:` (also `&`, `#`) with the colon right there and nothing before it on the line, because a true wish may begin the same way
 * ("You asked for a faster page. May I merge it?") and must stay one.
 */
const ASKED_LINE = /^You asked(?: [\^&#][A-Za-z]?\d+)?: [^\n]+$/u;
export const isAskedLine = (paragraph: string): boolean => ASKED_LINE.test(paragraph.trim());
/** The same words alone in a paragraph, with or without bold ("**You asked:**"): what follows is a list of the questions, never a need. */
const ASKED_HEAD = /^\*{0,2}You asked(?: [\^&#][A-Za-z]?\d+)?:\*{0,2}$/u;
/** A quote or a line that ends with a question mark (bold or not): what stands after "You asked:" when it is the list of the questions. */
const isQuestion = (paragraph: string): boolean =>
  paragraph.startsWith('>') || paragraph.replace(/\*+$/u, '').endsWith('?');
/** The line is not counted among the words of the first tab only while it is a short one; a longer one would hold what did not fit. */
export const ASKED_LINE_WORDS = 15;

/**
 * What is needed: the last paragraph, when it is plain words and not the line that says what was asked. That line is passed over only in a Got it
 * (or where the type is not known to the caller): in an item that asks, the last line is the wish, whatever it begins with. In a Got it, whatever
 * stands after a paragraph that is only "You asked:" is the list of what was asked, so no need either; where the caller knows no type, only when
 * all that follows it is that list (quotes, or lines that end with a question mark), so an answer and a wish after it keep the wish.
 */
export const needOf = (now: string, type?: string): string | undefined => {
  const parts = paragraphs(now);
  const last = parts.at(-1);
  if (last === undefined || NO_SENTENCE.test(last)) return undefined;
  const answer = type === undefined || type === 'got-it';
  if (answer && isAskedLine(last)) return undefined;
  const head = parts.findIndex(part => ASKED_HEAD.test(part.trim()));
  if (answer && head >= 0 && (type === 'got-it' || parts.slice(head + 1).every(isQuestion))) return undefined;
  return last;
};

const IDEA = 'My idea';

/** Whether a text stands whole on a box: one short paragraph of plain words. */
const fitsCard = (text: string): boolean =>
  text !== '' && text.length <= MAX_OVERVIEW_TEXT && !/[\r\n]/u.test(text) && !NO_SENTENCE.test(text);

/** A text without the lines a person wrote ("> ..."), and those lines by themselves. */
const withoutQuote = (text: string): { readonly said: string; readonly quoted: string } => {
  const lines = text.trim().split(/\r?\n/u);
  const said = lines.filter(line => !/^\s*>/u.test(line));
  const quoted = lines.flatMap(line => (/^\s*>/u.test(line) ? [line.replace(/^\s*>\s?/u, '')] : []));
  return { said: said.join('\n').trim(), quoted: quoted.join('\n').trim() };
};

/** The lines a person wrote in a text ("> ..."), without their marks; empty when there is none. */
export const quotedIn = (text: string): string => withoutQuote(text).quoted;

/** The box for a part, or nothing when it is too long for one: it then stands whole in "Now". A person's words stand under its "More". */
export const cardOf = (label: string, part: string): OverviewLine | undefined => {
  const { said, quoted } = withoutQuote(part);
  if (!fitsCard(said) || quoted.length > MAX_OVERVIEW_MORE) return undefined;
  return { label, text: said, ...(quoted === '' ? {} : { more: quoted }) };
};

/** `need` is given, never guessed: an item of before that left its need out has none, whatever its last paragraph says. */
const withNeed = (overview: readonly OverviewLine[], now: string, need: string | undefined): ItemWords => {
  // As it stands in `now`: a blank at its end would let a reader miss that it is said there already.
  const asked = need?.trim() ?? '';
  return { overview, now, ...(asked === '' ? {} : { need: asked }) };
};

export function itemWords(stored: StoredWords): ItemWords {
  const { page, premise, whereWeAre } = stored;
  if (page?.overview !== undefined) return withNeed(page.overview, whereWeAre, needOf(whereWeAre, page.type));
  const leftOut = new Set(page?.leftOut);
  const about = leftOut.has('about') ? '' : premise.trim();
  const where = leftOut.has('where') ? '' : whereWeAre.trim();
  const context = cardOf(page?.idea === true ? IDEA : CONTEXT_CARD, about);
  // Of a longer "where" its first paragraph is the box and the rest stands in "Now".
  const [first = '', ...rest] = paragraphs(where);
  const stands = first === about ? undefined : cardOf(WHERE_CARD, first);
  const need = leftOut.has('need') ? undefined : page?.need;
  // What a box does not hold stands whole in "Now": no word of an item is lost.
  const said = [
    page?.around,
    context === undefined ? about : undefined,
    stands === undefined ? where : rest.join('\n\n'),
    page === undefined ? stored.context : undefined,
    page?.basis === undefined ? undefined : `Based on: ${page.basis}`,
    need,
  ];
  const parts: string[] = [];
  for (const part of said) {
    const text = part?.trim() ?? '';
    if (text !== '' && !parts.includes(text)) parts.push(text);
  }
  return withNeed(
    [context, stands].filter(box => box !== undefined),
    parts.join('\n\n'),
    need,
  );
}
