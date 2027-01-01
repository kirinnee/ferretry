import { MAX_OPTION } from './input.ts';
import {
  MAX_OVERVIEW_LABEL,
  MAX_OVERVIEW_LINES,
  MAX_OVERVIEW_MORE,
  MAX_OVERVIEW_TEXT,
  paragraphs,
} from './item-words.ts';

/**
 * A FILE PUT IN SHAPE (pure). What a ferret writes a little out of shape is put where it belongs before it is checked, and no word of it is lost: a part is
 * moved only when all of it is text ({@link textOf}), and what is not stays where it was, so the check names it. So a box that
 * does not fit stands in the first text, the parts an item had before are read into it, two equal steps are told apart. {@link TidyItem.said} holds what was
 * done, one sentence each, for the answer of the write. A file in shape comes back as it is, with nothing said.
 */
export interface TidyItem {
  readonly item: Readonly<Record<string, unknown>>;
  readonly said: readonly string[];
}

/** The parts an item had before `overview` and `now`, in the order they are read. */
export const GONE_PARTS = ['about', 'context', 'around', 'where', 'basis', 'idea', 'need'] as const;

/** The word a ferret writes for a part that is not useful this time. It is never stored as his text and no app prints it. */
export const NOT_NEEDED = 'not-needed';
/** What an `after` with nothing in it is stored as: words the app already reads as "nothing follows" and draws no card for. */
export const NOTHING_FOLLOWS = 'Nothing follows.';

type Loose = Record<string, unknown>;
const isLoose = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** The words of a part: a text, a number, or a list of these, one to a line. Nothing in it is the empty text; `undefined`: it holds something that is no text. */
const textOf = (value: unknown): string | undefined => {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.trim() === NOT_NEEDED ? '' : value.trim();
  if (typeof value === 'number') return String(value);
  if (!Array.isArray(value)) return undefined;
  const lines = value.map(each => (Array.isArray(each) ? undefined : textOf(each)));
  if (lines.includes(undefined)) return undefined;
  const words = lines.filter(line => line !== '');
  return words.length < 2 ? (words[0] ?? '') : words.map(line => `- ${line ?? ''}`).join('\n');
};
const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === NOT_NEEDED;

/** Words put before the last paragraph of the first text, which says what the person does. */
const beforeTheEnd = (now: string, words: readonly string[]): string => {
  if (words.length === 0) return now;
  const parts = [...paragraphs(now)];
  const last = parts.pop();
  return [...parts, ...words, ...(last === undefined ? [] : [last])].join('\n\n');
};

interface Box {
  readonly label: string;
  readonly text: string;
  readonly more?: string;
}
const BOX_PARTS: readonly string[] = ['label', 'text', 'more'];

/** A box as texts, or `undefined`: a part of it is no text, or it has a part nobody knows. */
const boxOf = (box: Loose): Box | undefined => {
  if (Object.keys(box).some(key => !BOX_PARTS.includes(key))) return undefined;
  const [label, text, more] = [textOf(box.label), textOf(box.text), textOf(box.more)];
  return label === undefined || text === undefined || more === undefined
    ? undefined
    : { label, text, ...(more === '' ? {} : { more }) };
};

/** Whether a box stands over the tabs. */
const fitsBox = ({ label, text, more = '' }: Box): boolean =>
  label !== '' &&
  label.length <= MAX_OVERVIEW_LABEL &&
  text !== '' &&
  text.length <= MAX_OVERVIEW_TEXT &&
  !/[\r\n]/u.test(text) &&
  !text.startsWith('>') &&
  more.length <= MAX_OVERVIEW_MORE;

/** A box as a paragraph of the first text; a person's own words stay a quote. */
const asParagraph = ({ label, text, more = '' }: Box): string => {
  const apart = /^>|[\r\n]/u.test(text);
  return [label === '' ? text : `**${label}:**${apart ? '\n\n' : ' '}${text}`, more]
    .filter(each => each !== '')
    .join('\n\n');
};

/** The boxes that stay over the tabs, and those that go into the first text. One that can not be read stays, for the check to name. */
function boxesOf(value: readonly Loose[]): { readonly kept: readonly (Loose | Box)[]; readonly moved: readonly Box[] } {
  const kept: (Loose | Box)[] = [];
  const moved: Box[] = [];
  const names = new Set<string>();
  for (const written of value) {
    const box = boxOf(written);
    const name = box?.label.toLowerCase() ?? '';
    if (box === undefined) kept.push(written);
    else if (kept.length < MAX_OVERVIEW_LINES && !names.has(name) && fitsBox(box)) {
      names.add(name);
      kept.push(box);
    } else moved.push(box);
  }
  return { kept, moved };
}

/** Steps with the same words or the same id, told apart by a number. */
function stepsOf(value: readonly Loose[]): { readonly steps: readonly Loose[]; readonly changed: boolean } {
  let changed = false;
  const ids = new Set<string>();
  const texts = new Set<string>();
  const apart = (given: unknown, taken: Set<string>, most: number, numbered: (n: number) => string): unknown => {
    if (typeof given !== 'string') return given;
    let one = given.trim();
    for (let n = 2; taken.has(one); n += 1) {
      const tail = numbered(n);
      one = `${given.trim().slice(0, most - tail.length)}${tail}`;
      changed = true;
    }
    taken.add(one);
    return one;
  };
  const steps = value.map(step => ({
    ...step,
    ...('id' in step ? { id: apart(step.id, ids, 40, n => `-${n}`) } : {}),
    ...('text' in step ? { text: apart(step.text, texts, MAX_OPTION, n => ` (${n})`) } : {}),
  }));
  return { steps, changed };
}

/** A section of a long form that is only a page to read. */
const isPage = (section: Loose): boolean => Object.keys(section).every(key => ['id', 'title', 'body'].includes(key));

export function tidyItem(written: Readonly<Record<string, unknown>>): TidyItem {
  const item: Loose = { ...written };
  const said: string[] = [];
  /** Puts words into the first text. `false`: it holds something that is no text, so nothing is moved into it. */
  const intoNow = (words: readonly string[]): boolean => {
    const now = textOf(item.now);
    if (now === undefined) return false;
    const more = words.filter(each => each !== '');
    if (more.length > 0) item.now = now === '' ? more.join('\n\n') : beforeTheEnd(now, more);
    return true;
  };

  const gone = GONE_PARTS.filter(name => name in item && textOf(item[name]) !== undefined);
  const spoke = gone.filter(name => textOf(item[name]) !== '');
  if (gone.length > 0 && intoNow(gone.map(name => textOf(item[name]) ?? ''))) {
    for (const name of gone) delete item[name];
    if (spoke.length > 0)
      said.push(
        `${spoke.join(', ')}: these words stand in \`now\`. An item has \`overview\` (up to ${MAX_OVERVIEW_LINES} boxes) and \`now\``,
      );
  }

  if (isEmpty(item.overview) || (Array.isArray(item.overview) && item.overview.length === 0)) delete item.overview;
  else if (Array.isArray(item.overview) && item.overview.every(isLoose)) {
    const { kept, moved } = boxesOf(item.overview);
    if (moved.length === 0) item.overview = [...kept];
    else if (intoNow(moved.map(asParagraph))) {
      if (kept.length === 0) delete item.overview;
      else item.overview = [...kept];
      const names = moved.map(box => `«${box.label || 'no name'}»`).join(', ');
      said.push(
        `${names} of overview ${moved.length === 1 ? 'stands' : 'stand'} in \`now\`: over the tabs there is room for ${MAX_OVERVIEW_LINES} boxes, each with its own name (${MAX_OVERVIEW_LABEL} characters) and one line (${MAX_OVERVIEW_TEXT})`,
      );
    }
  }

  if (isEmpty(item.tabs) || (Array.isArray(item.tabs) && item.tabs.length === 0)) item.tabs = NOT_NEEDED;
  if (isEmpty(item.after) || item.after === '') item.after = NOTHING_FOLLOWS;

  if (Array.isArray(item.steps) && item.steps.every(isLoose)) {
    const { steps, changed } = stepsOf(item.steps);
    if (changed) {
      item.steps = [...steps];
      said.push('two steps were the same, so the second has a number');
    }
  }

  // Sections with nothing to fill in are pages to read: the item only tells. One that holds anything else is left for the check: it may be a question.
  const { sections } = item;
  if (
    item.type === 'long-form' &&
    Array.isArray(sections) &&
    sections.length > 0 &&
    sections.every(isLoose) &&
    sections.every(isPage) &&
    (isEmpty(item.tabs) || Array.isArray(item.tabs))
  ) {
    item.type = 'got-it';
    item.tabs = [
      ...(Array.isArray(item.tabs) ? item.tabs : []),
      ...sections.map(({ id, title, body }) => ({
        id: typeof id === 'string' ? id.replaceAll('_', '-') : id,
        title,
        body,
      })),
    ];
    delete item.sections;
    said.push('a long form with no field to fill in is a got-it: its sections are tabs now');
  }

  if (typeof item.type === 'string' && item.type !== 'choice') {
    const parts = (['recommended', 'why'] as const).filter(key => textOf(item[key]) !== undefined);
    const pick = parts.map(key => textOf(item[key]) ?? '').filter(each => each !== '');
    if (intoNow(pick.length === 0 ? [] : [`My pick: ${pick.join('. ')}`])) {
      if (pick.length > 0) said.push(`only a choice has a pick, so \`recommended\` and \`why\` stand in \`now\``);
      for (const key of parts) delete item[key];
    }
  } else {
    for (const key of ['recommended', 'why'] as const) if (isEmpty(item[key]) || item[key] === '') delete item[key];
  }
  return { item, said };
}
