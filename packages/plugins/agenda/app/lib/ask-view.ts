/**
 * WHAT AN OPEN ASK SAYS, PART BY PART, as pure decisions over what the machine answered: which words are drawn, under which
 * label, and which answer the writer recommends. The page (`features/agenda/ask-page.tsx`) only draws them, always in one order:
 * what it is about, the background, where we are, what I need from you, the options below, then the rest.
 */

import { DEFAULT_HOW_TO_RESOLVE, LINKS_TAB_NAME } from '@ferretry/core-asks/contract/v2';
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

export const squash = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim().toLowerCase();

/** What it is about, or `undefined` when the words only repeat the title above them or open the ask below them (`fy agenda add`'s default). */
export const aboutOf = (ask: Pick<AskFull, 'title' | 'why' | 'howToResolve'>): string | undefined => {
  const about = squash(ask.why);
  const said = about === '' || about === squash(ask.title) || squash(ask.howToResolve ?? '').startsWith(about);
  return said ? undefined : ask.why;
};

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

/** What the owner is asked to do, in the raiser's words; the stock sentence says nothing about THIS ask, so it is not drawn, and a
 * notice asks nothing. */
export const needOf = (ask: Pick<AskFull, 'type' | 'howToResolve'>): string | undefined => {
  const text = ask.howToResolve?.trim() ?? '';
  return ask.type === 'notice' || text === '' || text === DEFAULT_HOW_TO_RESOLVE ? undefined : text;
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

/** Longer than this, the background starts closed: the question and its options stay near. */
const LONG_TEXT = 240;
const LONG_LINES = 5;
export const isLong = (text: string): boolean => text.length > LONG_TEXT || text.split('\n').length > LONG_LINES;

/**
 * A result card writes what the ferret said as "<name> says: <words>". That part is the point of the card: it holds what the owner must know before
 * pressing, so it stands OPEN and is named after the ferret, never shut behind "Background".
 */
export const ferretSaysOf = (context: string): { readonly name: string; readonly words: string } | undefined => {
  const match = /^([^\s:]+(?: [^\s:]+){0,2}) says:(?:\s+([\s\S]*))?$/u.exec(context.trim());
  const words = match?.[2]?.trim() ?? '';
  return match === null || words === '' ? undefined : { name: (match[1] ?? '').trim(), words };
};

/** How much of a part is quoted into the composer: one line, enough to know which part is meant, and room left to write. */
const QUOTE_AT = 90;

/** Whether the words quote a part ("> Background: …", as Ask writes it): then they are a question to the ferret, never the answer. */
export const quotesPart = (words: string): boolean => /^> \S/mu.test(words);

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
