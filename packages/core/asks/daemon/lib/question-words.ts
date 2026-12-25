/**
 * THE WHOLE QUESTION, in plain lines, for what Ferretry puts on the owner's agenda for a ferret that works by itself.
 *
 * A refused agenda add, topic, item or whole agenda carries more than a title and a reason: the choices, the form's fields, the steps, the
 * sections, the recommendation and the tabs ARE the question. Ferretry's item is plain words (one box to answer in), so every part becomes a
 * line and nothing the ferret wrote is left out.
 *
 * HOW IT CANNOT FORGET A PART: the parts are walked by the object's OWN keys, whatever they are, so a part a schema gains tomorrow reaches the
 * owner today. What is not words (an id, a flag, a reference, a derived kind) is named in a SKIP table with its reason, one per shape, and the
 * tests hold a full example of each shape typed `Required<…>`, so a new key fails the type check until somebody says what to do with it.
 *
 * A tab or section longer than {@link LONG} is NAMED, not copied (the ferret keeps it); every other word is copied whole. Whether the lines fit
 * is the caller's to say, loudly (`passWords`): this never cuts.
 */

import { NOT_NEEDED } from '../../contract/v2/item-page.ts';

/** A tab or section body longer than this many characters is named, not copied. */
export const LONG = 600;

/** Why a key is not words: it is said in the table, so a part nobody listed is said by default, never lost. */
type Skip = Readonly<Record<string, string>>;

/** Not words, for an `agenda add`: the verb, where it came from, what only the machine reads. */
export const SKIP_ADD = {
  action: 'the verb',
  source: 'who raised it, always the ferret',
  sourceRef: 'a reference the machine keeps',
  surface: 'an old flag',
  notice: 'a notice is refused before this',
  ping: 'a notice is refused before this',
  confirms: 'a held configuration change, 4.x only',
  task: 'a board task reference',
  offerClose: 'a flag',
  newItem: 'the reason for a second item; the question is what is asked',
  stage: 'what the item needs, read from its kind',
  kind: 'derived from the ask',
} as const satisfies Skip;

/** Not words, for an item. */
export const SKIP_ITEM = {
  topic: 'a topic id',
  type: 'derived: the parts that follow say it',
  urgency: 'a number',
} as const satisfies Skip;

/** Not words, for a topic. */
export const SKIP_TOPIC = {
  autonomy: 'a setting, never words',
  pinned: 'pins of notes, kept on the topic and not part of what is asked',
} as const satisfies Skip;

/** Not words, for a whole agenda. */
export const SKIP_AGENDA = {
  topic: 'a topic id',
} as const satisfies Skip;

/** Keys that are never words wherever they sit: ids and the machine's own tags. */
const NEVER = new Set(['id', 'kind', 'direction', 'does', 'required', 'task']);

const HEADINGS: Readonly<Record<string, string>> = {
  howToResolve: 'What to do',
  whereWeAre: 'Where we are',
  stillOpen: 'Still open',
  questionAnswer: 'Answer to a question',
  optionDetails: 'Option details',
  willBlock: 'Will block',
  neededBy: 'Needed by',
  blockingNow: 'Blocking now',
  newTopic: 'New topic',
  options: 'Choices',
};

/** What one entry of a list is called. */
const SINGULAR: Readonly<Record<string, string>> = {
  tabs: 'Tab',
  options: 'Choice',
  steps: 'Step',
  fields: 'Field',
  sections: 'Section',
  rounds: 'Round',
  questions: 'Question',
  terms: 'Term',
  optionDetails: 'Option detail',
  links: 'Link',
  answers: 'Answer',
  artifacts: 'Artifact',
};

/** The keys whose text names the entry it is in, in the order the first one present wins. */
const NAMING = ['title', 'label', 'question', 'term', 'text', 'name', 'decision', 'target', 'ref'] as const;

export type Bag = Readonly<Record<string, unknown>>;
const isBag = (value: unknown): value is Bag => typeof value === 'object' && value !== null && !Array.isArray(value);

const words = (key: string): string => {
  const known = HEADINGS[key];
  if (known !== undefined) return known;
  const spaced = key.replace(/([a-z])([A-Z])/gu, '$1 $2').replace(/[-_]/gu, ' ');
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
};
const entryName = (key: string): string => SINGULAR[key] ?? words(key.replace(/s$/u, ''));
const indent = (lines: readonly string[]): readonly string[] => lines.map(line => `  ${line}`);
const plain = (value: string): string | undefined => {
  const text = value.trim();
  return text === '' || text === NOT_NEEDED ? undefined : text;
};

/** The key that names an entry (its title, label, question …) and the name, when it has one. */
const namingOf = (entry: Bag): { readonly key: string; readonly name: string } | undefined => {
  for (const key of NAMING) {
    const value = entry[key];
    if (typeof value === 'string' && plain(value) !== undefined) return { key, name: value.trim() };
  }
  return undefined;
};

/** A list of bare choices (`{label, detail?}`): one inline line, "Choices: A (why) / B". */
const choiceList = (list: readonly unknown[]): string | undefined => {
  const items: string[] = [];
  for (const entry of list) {
    if (!isBag(entry) || typeof entry.label !== 'string') return undefined;
    if (Object.keys(entry).some(key => !NEVER.has(key) && !['label', 'detail', 'description'].includes(key)))
      return undefined;
    const why = entry.detail ?? entry.description;
    items.push(`${entry.label.trim()}${typeof why === 'string' && why.trim() !== '' ? ` (${why.trim()})` : ''}`);
  }
  return items.length === 0 ? undefined : items.join(' / ');
};

/** A tab that only points at words kept elsewhere (a topic's page, a task's spec): said as the pointer it is. */
const pointerLine = (entry: Bag): string | undefined => {
  const page = entry['from-topic'];
  const work = entry['from-work'];
  if (typeof page === 'string') return `Tab ${String(entry.id)}: the topic's page ${page}`;
  if (typeof work === 'string') return `Tab ${String(entry.id)}: the ${work} of &${String(entry.task)}`;
  return undefined;
};

/** One entry of a list: a head naming it, then every part of it, indented. A tab or section with a long body is NAMED, not copied. */
const entryLines = (key: string, entry: Bag, index: number): readonly string[] => {
  const pointer = pointerLine(entry);
  if (pointer !== undefined) return [pointer];
  const named = namingOf(entry);
  const body = entry.body;
  const longBody = (key === 'tabs' || key === 'sections') && typeof body === 'string' && body.length > LONG;
  const inner = Object.entries(entry).flatMap(([innerKey, innerValue]) =>
    innerKey === named?.key || (longBody && innerKey === 'body') ? [] : linesOf(innerKey, innerValue),
  );
  if (longBody) {
    // The long body is named, not copied; the rest of the entry (a section's FIELD, with its question and choices) is still said.
    const label = named?.name ?? String(index + 1);
    const noun = key === 'tabs' ? 'tab' : 'section';
    return [
      `${entryName(key)} "${label}": ${String(body.length)} characters, too long to copy here; more in the ferret's ${noun} ${label}`,
      ...indent(inner),
    ];
  }
  const head = `${entryName(key)} ${String(index + 1)}${named === undefined ? '' : `: ${named.name}`}`;
  return [head, ...indent(inner)];
};

/** One value under a key, as lines. */
const linesOf = (key: string, value: unknown): readonly string[] => {
  if (NEVER.has(key)) return [];
  if (typeof value === 'string') {
    const text = plain(value);
    if (text === undefined) return [];
    const [first, ...rest] = text.split('\n');
    return [`${key === 'title' || key === 'subject' ? '' : `${words(key)}: `}${first ?? ''}`, ...rest];
  }
  if (typeof value === 'number') return [`${words(key)}: ${String(value)}`];
  if (value === true) return [words(key)];
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    if (items.length === 0) return [];
    if (items.every(entry => typeof entry === 'string')) {
      const each = items.map(entry => String(entry).trim()).filter(entry => entry !== '');
      if (each.length === 0) return [];
      if (key === 'tasks') return [`${words(key)}: ${each.map(task => `&${task}`).join(' ')}`];
      // Short words read as one line; a list of sentences (steps) reads one to a line.
      if (each.every(entry => entry.length <= 40 && !entry.includes('\n')))
        return [`${words(key)}: ${each.join(' / ')}`];
      return each.map((entry, index) => `${entryName(key)} ${String(index + 1)}: ${entry}`);
    }
    const inline = choiceList(items);
    if (inline !== undefined) return [`${words(key)}: ${inline}`];
    return items.flatMap((entry, index) => (isBag(entry) ? entryLines(key, entry, index) : []));
  }
  if (isBag(value)) {
    const inner = Object.entries(value).flatMap(([innerKey, innerValue]) => linesOf(innerKey, innerValue));
    return inner.length === 0 ? [] : [`${words(key)}:`, ...indent(inner)];
  }
  return [];
};

/** Every part of `value` the shape does not skip, in the ferret's own order, as plain lines. */
const wholeOf = (value: Bag, skip: Readonly<Record<string, string>>): string =>
  Object.entries(value)
    .filter(([key]) => skip[key] === undefined)
    .flatMap(([key, part]) => linesOf(key, part))
    .join('\n');

/** The words of a refused `agenda add`: the subject and reason, what to do, the premise and recommendation, every choice, field, step and tab. */
export const wordsOfAdd = (request: Bag): string => wholeOf(request, SKIP_ADD);

/** The words of a refused item (`POST /v1/agendas {item}`): everything it says, by type: options, steps, fields, sections, tabs. */
export const wordsOfItem = (item: Bag): string => wholeOf(item, SKIP_ITEM);

/** The words of a refused topic: its title, premise, context and every tab. */
export const wordsOfTopic = (topic: Bag): string => wholeOf(topic, SKIP_TOPIC);

/** The words of a refused whole agenda: its title, premise, context, where things stand, every round, and its links. */
export const wordsOfAgenda = (agenda: Bag): string => wholeOf(agenda, SKIP_AGENDA);
