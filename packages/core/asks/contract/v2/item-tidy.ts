import { MAX_OPTION } from './input.ts';
import {
  MAX_OVERVIEW_LABEL,
  MAX_OVERVIEW_LINES,
  MAX_OVERVIEW_MORE,
  MAX_OVERVIEW_TEXT,
  paragraphs,
} from './item-words.ts';

/**
 * A FILE PUT IN SHAPE (pure). What a ferret writes a little out of shape is put where it belongs before it is checked, and no word of it is lost: a box that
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
const wordsOf = (value: unknown): string =>
  typeof value === 'string' && value.trim() !== NOT_NEEDED ? value.trim() : '';
const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === NOT_NEEDED;

/** Words put before the last paragraph of the first text, which says what the person does. */
const beforeTheEnd = (now: string, words: readonly string[]): string => {
  if (words.length === 0) return now;
  const parts = [...paragraphs(now)];
  const last = parts.pop();
  return [...parts, ...words, ...(last === undefined ? [] : [last])].join('\n\n');
};

/** Whether a box stands over the tabs as it is written. */
const fitsBox = (box: Loose): boolean => {
  const label = wordsOf(box.label);
  const text = wordsOf(box.text);
  return (
    label !== '' &&
    label.length <= MAX_OVERVIEW_LABEL &&
    text !== '' &&
    text.length <= MAX_OVERVIEW_TEXT &&
    !/[\r\n]/u.test(text) &&
    !text.startsWith('>') &&
    (box.more === undefined || (typeof box.more === 'string' && box.more.trim().length <= MAX_OVERVIEW_MORE))
  );
};

/** A box as a paragraph of the first text; a person's own words stay a quote. */
const asParagraph = (box: Loose): string => {
  const label = wordsOf(box.label);
  const text = wordsOf(box.text);
  const more = wordsOf(box.more);
  const apart = /^>|[\r\n]/u.test(text);
  return [label === '' ? text : `**${label}:**${apart ? '\n\n' : ' '}${text}`, more]
    .filter(each => each !== '')
    .join('\n\n');
};

function boxesOf(value: readonly Loose[]): { readonly kept: readonly Loose[]; readonly moved: readonly Loose[] } {
  const kept: Loose[] = [];
  const moved: Loose[] = [];
  const names = new Set<string>();
  for (const box of value) {
    const name = wordsOf(box.label).toLowerCase();
    if (kept.length < MAX_OVERVIEW_LINES && !names.has(name) && fitsBox(box)) {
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

export function tidyItem(written: Readonly<Record<string, unknown>>): TidyItem {
  const item: Loose = { ...written };
  const said: string[] = [];

  const gone = GONE_PARTS.filter(name => name in item);
  if (gone.length > 0) {
    const words = gone.map(name => wordsOf(item[name])).filter(each => each !== '');
    for (const name of gone) delete item[name];
    const now = wordsOf(item.now);
    item.now = now === '' ? words.join('\n\n') : beforeTheEnd(now, words);
    said.push(
      `${gone.join(', ')}: these words stand in \`now\`. An item has \`overview\` (up to ${MAX_OVERVIEW_LINES} boxes) and \`now\``,
    );
  }

  if (isEmpty(item.overview) || (Array.isArray(item.overview) && item.overview.length === 0)) delete item.overview;
  else if (Array.isArray(item.overview) && item.overview.every(isLoose)) {
    const { kept, moved } = boxesOf(item.overview);
    if (moved.length > 0) {
      item.now = beforeTheEnd(
        wordsOf(item.now),
        moved.map(asParagraph).filter(each => each !== ''),
      );
      if (kept.length === 0) delete item.overview;
      else item.overview = [...kept];
      const names = moved.map(box => `«${wordsOf(box.label) || 'no name'}»`).join(', ');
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

  // Sections with nothing to fill in are pages to read: the item only tells.
  const { sections } = item;
  if (
    item.type === 'long-form' &&
    Array.isArray(sections) &&
    sections.length > 0 &&
    sections.every(isLoose) &&
    sections.every(section => section.field === undefined)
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
    const pick = [wordsOf(item.recommended), wordsOf(item.why)].filter(each => each !== '');
    if (pick.length > 0) {
      item.now = beforeTheEnd(wordsOf(item.now), [`My pick: ${pick.join('. ')}`]);
      said.push(`only a choice has a pick, so \`recommended\` and \`why\` stand in \`now\``);
    }
    delete item.recommended;
    delete item.why;
  } else {
    for (const key of ['recommended', 'why'] as const) if (isEmpty(item[key]) || item[key] === '') delete item[key];
  }
  return { item, said };
}
