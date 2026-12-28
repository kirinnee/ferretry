/**
 * WHAT AN OPEN ASK SAYS, PART BY PART, as pure decisions over what the machine answered: which words are drawn, under which
 * label, and which answer the writer recommends. The page (`features/agenda/ask-page.tsx`) only draws them, always in one order:
 * what it is about, what I need from you with the answers, then what is only looked up: where we are, the background, the rest. Words said once are not said again
 * (`repeats`, the ONE rule for it: the page's parts, an answer's small print and a row of a list all ask it).
 */

import {
  DEFAULT_HOW_TO_RESOLVE,
  LINKS_TAB_NAME,
  NOTICE_OLD_OPEN_CLEARS,
  NOTICE_ONLY_TO_READ,
  NOTICE_READ_THEN_GOT_IT,
} from '@ferretry/core-asks/contract/v2';
import type { AskFull, AskTabsPage } from '../../contract/index.ts';

/** One of the ferret's own tabs, whole (a long body comes in several rows). */
export interface AskTabText {
  readonly name: string;
  readonly body: string;
}

/** A title as a heading draws it: plain words, so the backticks a ferret puts round a name are dropped. */
export const plainTitle = (title: string): string => title.replaceAll('`', '');

/** The rows of the tabs read, joined: the rows of one tab come one after another, in order. */
export const joinTabs = (rows: AskTabsPage['rows']): readonly AskTabText[] => {
  const out: { name: string; body: string }[] = [];
  for (const row of rows) {
    const last = out.at(-1);
    if (row.offset !== undefined && last?.name === row.tab) last.body += row.body;
    else out.push({ name: row.tab, body: row.body });
  }
  return out.filter(tab => tab.body.trim() !== '');
};

/** The one tab that says where things stand ("Where we are", or v4's "Where we are now"): drawn as its own part, above the ask. */
export const isWhereTab = (tab: AskTabText): boolean => /^where we are\b/iu.test(tab.name.trim());

/** The tab of the links the text does not hold: drawn open under where things stand, never among the folded ones. */
export const isLinksTab = (tab: AskTabText): boolean => tab.name.trim().toLowerCase() === LINKS_TAB_NAME.toLowerCase();

const squash = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim().toLowerCase();

/** Words as they are compared: without case, backticks, spaces and the marks at their end. */
const bare = (text: string): string => squash(text.replaceAll('`', '')).replace(/[\s.,;:!?…]+$/u, '');
/** What may stand behind a cut beginning, so that it ends with a whole word ("raise to 1" is no beginning of "raise to 1.5"). */
const WORD_ENDS = /^[.,;:!?…)\]"”]*(?:\s|$)/u;
const CUT = /(?:\.{3}|…)\s*$/u;

/**
 * WHETHER THE WORDS ONLY REPEAT what is said already: the same words as one of `said`, or a cut beginning of it. Never "similar" words, and never the
 * other way round: words that begin like the title and say MORE are no repeat. Words that say nothing repeat too.
 */
export const repeats = (words: string, said: readonly (string | undefined)[]): boolean => {
  const part = bare(words);
  return (
    part === '' ||
    said.some(each => {
      const whole = bare(each ?? '');
      return whole.startsWith(part) && (CUT.test(words) || WORD_ENDS.test(whole.slice(part.length)));
    })
  );
};

export interface PageWords {
  readonly about?: string | undefined;
  /** What this is based on and what lies around it: only an item with a page may say them. */
  readonly basis?: string | undefined;
  readonly around?: string | undefined;
  /** The ferret's own idea: the owner did not ask for it. */
  readonly idea?: true | undefined;
  readonly need?: string | undefined;
  readonly where?: string | undefined;
  readonly background?: string | undefined;
  /** Whether the item still asks something of him (default: it does). A closed item has no "What I need from you" card: its answer stands first. */
  readonly asks?: boolean | undefined;
}

export interface DrawnWords extends PageWords {
  /** Words were left out because the title says them: the title is then shown whole. */
  readonly inTitle: boolean;
  /**
   * What is needed of him stands in words of its own (in the box over the answers, or in the title), so a long about part may be folded to its first
   * lines. Where it does not, the about words may hold the question, and they are never folded: what is needed is always there to read.
   */
  readonly needStands: boolean;
}

/**
 * The parts of an item that are DRAWN, each only when its words are not said above it, in the page's order.
 *
 * WHAT I NEED FROM YOU IS NEVER LEFT OUT while the item is open: where its words say what the title says, the card is there and says them; where they
 * say what the about part says, the ABOUT part goes (the need is the strongest, so it stays and the other line gives way); and an item with no need of its
 * own (the question stands in the about words) takes its title for the need. An item that asks nothing (`asks: false`: a notice, a topic) has none; a CLOSED item keeps its question until "Your answer" says it (a later piece).
 */
export const saidOnce = (title: string, words: PageWords): DrawnWords => {
  const once = (text: string | undefined, said: readonly (string | undefined)[]): string | undefined =>
    text === undefined || repeats(text, said) ? undefined : text;
  // What is asked of him: the ferret's own words, and only when they say more than the title does. NEVER filled from the title: no ask, no card.
  const ownNeed =
    words.need !== undefined && bare(words.need) !== '' && !repeats(words.need, [title]) ? words.need : undefined;
  const need = words.asks === false ? undefined : ownNeed;
  // The ferret's own idea keeps its part even when the words repeat the title: it is the only place that says nobody asked for it.
  const about = words.idea === true && words.about !== undefined ? words.about : once(words.about, [title, need]);
  // Whether the need stands in words of its own that are not the about words (the old rule: a long about part may then be folded to its first lines).
  const needOwn = once(words.need, [title, about]);
  const basis = once(words.basis, [title, about, need]);
  const around = once(words.around, [title, about, basis, need]);
  const where = once(words.where, [title, about, basis, need]);
  const background = once(words.background, [title, about, need, where]);
  const inTitle = [words.about, words.need].some(
    each => each !== undefined && bare(each) !== '' && repeats(each, [title]),
  );
  const needStands =
    needOwn !== undefined || (words.need !== undefined && bare(words.need) !== '' && repeats(words.need, [title]));
  return { about, basis, around, idea: words.idea, need, where, background, inTitle, needStands };
};

/** What it is about, or `undefined` when the words only repeat the title above them or open the ask below them (`fy agenda add`'s default). */
export const aboutOf = (ask: Pick<AskFull, 'title' | 'why' | 'howToResolve'>): string | undefined =>
  repeats(ask.why, [ask.title, ask.howToResolve]) ? undefined : ask.why;

/** The small line of a ROW: its summary, unless the words only repeat the title (the same rule as the opened page's {@link aboutOf}, not a copy of it). */
export const summaryOf = (row: {
  readonly title: string;
  readonly summary?: string | undefined;
}): string | undefined => (row.summary === undefined ? undefined : aboutOf({ title: row.title, why: row.summary }));

/** The background as words. Data another plugin's card reads (a JSON object) is not for a person, so it is never drawn. */
export const backgroundOf = (context: string | undefined): string | undefined => {
  const text = context?.trim() ?? '';
  if (text === '') return undefined;
  if (/^[[{]/u.test(text)) {
    try {
      JSON.parse(text);
      return undefined;
    } catch {
      return text;
    }
  }
  return text;
};

/** What the owner is asked to do, in the raiser's words; the stock sentences (an ask's, a notice's) say nothing about THIS ask, so they are not drawn.
 * A notice that carries words of its own ("Sign in again on Settings, then press Got it.") says what the person has to do, and those are drawn. */
export const needOf = (ask: Pick<AskFull, 'type' | 'howToResolve'>): string | undefined => {
  const text = ask.howToResolve?.trim() ?? '';
  const stock =
    text === DEFAULT_HOW_TO_RESOLVE ||
    text === NOTICE_READ_THEN_GOT_IT ||
    text === NOTICE_ONLY_TO_READ ||
    text === NOTICE_OLD_OPEN_CLEARS;
  return text === '' || stock ? undefined : text;
};

export interface Recommended {
  /** The label of the answer it names, when it names one. */
  readonly label?: string;
  /** The reason (or the whole recommendation, when it names no answer). */
  readonly why?: string;
}

/** What the writer recommends: stored as "<answer> — <reason>", or as plain words. The longest label that fits wins ("Yes, now" over "Yes"). */
export const recommendedOf = (recommendation: string | undefined, labels: readonly string[]): Recommended => {
  const text = recommendation?.trim() ?? '';
  if (text === '') return {};
  const [decision = '', ...rest] = text.split(' — ');
  const label = labels.find(each => squash(each) === squash(decision));
  if (label === undefined) return { why: text };
  const why = rest.join(' — ').trim();
  return why === '' ? { label } : { label, why };
};

/** Words that FOLD behind "More": only what is longer than 16 lines (about 640 characters on a phone); a permission, a merge, a push and a sign-in never fold (`allows`, the page decides). */
const LONG_TEXT = 640;
const LONG_LINES = 16;
export const isLong = (text: string): boolean => text.length > LONG_TEXT || text.split('\n').length > LONG_LINES;

/** How much of a part is quoted into the composer: one line, enough to know which part is meant, and room left to write. */
const QUOTE_AT = 90;

/**
 * Whether the words quote a part ("> Background: …", as Ask writes it) or marked words, which keep the spaces a line of code starts with:
 * then they are a question to the ferret, never the answer.
 */
export const quotesPart = (words: string): boolean => /^>[ \t]+\S/mu.test(words);

/** A part as the quote a question about it starts with: its label, then its first words without their Markdown marks, cut at a word. */
export const sectionQuote = (label: string, text: string): string => {
  const plain = text
    .replaceAll(/^\s*(?:[-*+>]|#{1,6}|\d+\.)\s+/gmu, '')
    .replaceAll(/\*\*|__|`/gu, '')
    .trim()
    .replaceAll(/([^\s.,;:!?])\s*\n\s*/gu, '$1; ')
    .replaceAll(/\s+/gu, ' ');
  if (plain.length <= QUOTE_AT) return `${label}: ${plain}`;
  const cut = plain.slice(0, QUOTE_AT);
  const word = cut.lastIndexOf(' ');
  return `${label}: ${(word > 0 ? cut.slice(0, word) : cut).trimEnd()}…`;
};
