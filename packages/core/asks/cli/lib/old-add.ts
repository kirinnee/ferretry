import {
  clipText,
  type ItemType,
  MAX_ITEM_OPTION_LABEL,
  MAX_ITEM_OPTIONS,
  MAX_ITEM_STEPS,
  MAX_ITEM_TAB_BODY,
  MAX_OPTION,
  MAX_OPTION_DETAIL,
  MAX_OVERVIEW_TEXT,
  MAX_PART,
  MAX_TITLE,
  NOT_NEEDED,
  topicReference,
} from '@ferretry/core-asks/contract/v2';
import { MAX_AGENDA_FIELDS, MAX_AGENDA_QUESTION_LENGTH } from '@ferretry/core-asks/contract';

/**
 * WHAT `fy agenda add` SAYS TO THE FLAGS IT HAD BEFORE (`--kind`, `--title`, `--premise`, `--option` …). They are gone: an item is one file. A
 * ferret that was started before the update still knows them, so the refusal holds the WHOLE new command with the words that were typed already in
 * it: it runs that and goes on without asking anybody. Nothing is written for the old words, and nothing of them is dropped unsaid: a typed text that found
 * no place whole stands whole in the tab "More" ({@link leftOver} looks at every one), and a flag an item has no field for is named with its
 * value. Pure: words in, one text out.
 */

/** The flags that took a value, by every spelling they had: without them a value would be read as a word of the ask. */
const VALUED: Readonly<Record<string, string>> = {
  t: 'title',
  k: 'kind',
  c: 'context',
  o: 'option',
  q: 'question',
  w: 'why',
  r: 'resolve',
  l: 'link',
  s: 'session',
  f: 'file',
};
const SWITCHES: ReadonlySet<string> = new Set(['json', 'todo', 'blocking', 'offer-close', 'new']);

/** What has a place in the file; every other flag is named under the command. */
const PLACED: ReadonlySet<string> = new Set([
  'title',
  'ask',
  'summary',
  'kind',
  'todo',
  'premise',
  'context',
  'option',
  'field',
  'question',
  'step',
  'recommend',
  'recommend-why',
  'task',
  'file',
  'new',
  'reason',
  'json',
]);

const KINDS: ReadonlySet<string> = new Set([
  'choice',
  'yesno',
  'permission',
  'review',
  'todo',
  'task',
  'info',
  'reply',
  'form',
]);

/** A part nobody typed. `add` refuses a file that still holds one, so the command is never run with a gap in it. */
export const FILL_IN = 'FILL IN: ';
const fill = (what: string): string => `${FILL_IN}${what}`;

interface Typed {
  readonly words: readonly string[];
  readonly flags: ReadonlyMap<string, readonly string[]>;
}

function typedOf(raw: readonly string[]): Typed {
  const words: string[] = [];
  const flags = new Map<string, readonly string[]>();
  for (let at = 0; at < raw.length; at += 1) {
    const token = raw[at] as string;
    if (token === '--') {
      words.push(...raw.slice(at + 1));
      break;
    }
    if (!token.startsWith('-') || token === '-') {
      words.push(token);
      continue;
    }
    const body = token.replace(/^-{1,2}/u, '');
    const equals = body.indexOf('=');
    const spelled = equals < 0 ? body : body.slice(0, equals);
    const name = VALUED[spelled] ?? spelled;
    let value = equals < 0 ? '' : body.slice(equals + 1);
    if (equals < 0 && !SWITCHES.has(name)) {
      value = raw[at + 1] ?? '';
      at += 1;
    }
    flags.set(name, [...(flags.get(name) ?? []), value.trim()]);
  }
  return { words, flags };
}

/** Whether the item was given as a file, the one way there is. */
export const namesFile = (raw: readonly string[]): boolean => (typedOf(raw).flags.get('file')?.at(-1) ?? '') !== '';

const oneLine = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();
/** Cut to fit its field; the whole of it then stands in the tab "More". */
const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${clipText(text, max - 1).trimEnd()}…`;
const valuesOf = (typed: Typed, name: string): readonly string[] =>
  (typed.flags.get(name) ?? []).filter(value => value !== '');

/** `Label: why` as the old `--option` read it. */
const optionOf = (raw: string): { label: string; detail?: string } => {
  const line = oneLine(raw);
  const at = line.indexOf(': ');
  return at <= 0 ? { label: line } : { label: line.slice(0, at), detail: line.slice(at + 2) };
};

/** A label longer than a button stands in the detail, under `Option 1`: no word of it is lost. */
const buttonOf = (option: { label: string; detail?: string }, index: number) =>
  option.label.length <= MAX_ITEM_OPTION_LABEL
    ? option
    : { label: `Option ${index + 1}`, detail: [option.label, option.detail].filter(Boolean).join(': ') };

const FIXED_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  yesno: ['Yes', 'No'],
  permission: ['Approve', 'Deny'],
  review: ['Approve', 'Change it'],
};

/** The parts of `id|type|Name~Question|option|option…`, as the old `--field` was written; a `*` marks the recommended option. */
function fieldParts(raw: string) {
  const [id = '', type = '', asked = '', ...rest] = raw.split('|').map(oneLine);
  const named = /^([^~]{1,40})~(.+)$/u.exec(asked);
  return {
    id,
    type,
    name: named?.[1]?.trim(),
    question: named?.[2]?.trim() ?? asked,
    options: rest.filter(part => part !== '' && part.toLowerCase() !== 'optional'),
  };
}

const unstarred = (part: string): string => part.replace(/^\*\s*/u, '');

function fieldOf(raw: string, index: number): Record<string, unknown> {
  const { id, type, name, question, options } = fieldParts(raw);
  const picks = type === 'one' || type === 'many';
  const known = (picks && options.length >= 2) || type === 'yesno' ? type : 'text';
  const recommended = options
    .filter(part => part.startsWith('*'))
    .map(part => clip(optionOf(unstarred(part)).label, MAX_OPTION));
  return {
    id: /^[a-z][a-z0-9_]{0,23}$/u.test(id) ? id : `q${index + 1}`,
    type: known,
    ...(name === undefined ? {} : { name }),
    label: question === '' ? fill('what you ask') : clip(question, MAX_AGENDA_QUESTION_LENGTH),
    ...(known === 'one' || known === 'many'
      ? { options: options.map(part => choiceOf(optionOf(unstarred(part)))) }
      : {}),
    ...(known === 'text' || recommended.length === 0 ? {} : { recommended }),
  };
}

/** One option of a form's pick: its words stand under the label. */
const choiceOf = ({ label, detail }: { label: string; detail?: string }) => ({
  label: clip(label, MAX_OPTION),
  ...(detail === undefined ? {} : { description: clip(detail, MAX_OPTION_DETAIL) }),
});

type Item = Readonly<Record<string, unknown>>;

/** What the old kind asked, in the shape an item has for it. */
function shapeOf(typed: Typed, ask: string): Item & { readonly type: ItemType } {
  const kind = typed.flags.has('todo') ? 'todo' : (valuesOf(typed, 'kind').at(-1) ?? '');
  const given = valuesOf(typed, 'option').map(optionOf);
  const steps = valuesOf(typed, 'step');
  const fields = valuesOf(typed, 'field');
  if (fields.length > 0) return { type: 'form', fields: fields.slice(0, MAX_AGENDA_FIELDS).map(fieldOf) };
  if (kind === 'todo' || kind === 'task' || steps.length > 0)
    return {
      type: 'todo',
      steps: (steps.length === 0 ? [ask] : steps.slice(0, MAX_ITEM_STEPS)).map((step, index) => ({
        id: `s${index + 1}`,
        text: clip(oneLine(step), MAX_OPTION),
      })),
    };
  if (kind === 'info') return { type: 'got-it' };
  const options = given.length > 0 ? given : (FIXED_OPTIONS[kind] ?? []).map(label => ({ label }));
  if (options.length > MAX_ITEM_OPTIONS)
    return {
      type: 'form',
      fields: [
        { id: 'pick', type: 'one', label: clip(ask, MAX_AGENDA_QUESTION_LENGTH), options: options.map(choiceOf) },
      ],
    };
  if (kind === 'choice' || options.length > 0) {
    const buttons = options.map(buttonOf);
    while (buttons.length < 2) buttons.push({ label: `Option ${buttons.length + 1}`, detail: fill('what it means') });
    const wanted = oneLine(valuesOf(typed, 'recommend').at(-1) ?? '');
    const at = options.findIndex(option => option.label === wanted);
    return {
      type: 'choice',
      options: buttons.map(({ label, detail }) => ({
        label,
        ...(detail === undefined ? {} : { detail: clip(detail, MAX_OPTION_DETAIL) }),
      })),
      recommended: at < 0 ? fill('the label of the option you recommend') : (buttons[at] as { label: string }).label,
      why: valuesOf(typed, 'recommend-why').at(-1) ?? fill('why you recommend it'),
    };
  }
  const asked = valuesOf(typed, 'question');
  return {
    type: 'form',
    fields: (asked.length === 0 ? [ask] : asked.slice(0, MAX_AGENDA_FIELDS)).map((label, index) => ({
      id: `q${index + 1}`,
      type: 'text',
      label: clip(oneLine(label), MAX_AGENDA_QUESTION_LENGTH),
    })),
  };
}

/** Every text that was typed for the item, by the flag it stood behind, in the pieces an item can hold it in. */
function textsOf(typed: Typed): readonly (readonly [name: string, text: string, pieces: readonly string[]])[] {
  const words = typed.words.join(' ').trim();
  const whole = ['title', 'ask', 'summary', 'premise', 'context', 'question', 'step', 'recommend', 'recommend-why'];
  const labelled = (part: string): readonly string[] => {
    const { label, detail } = optionOf(part);
    return detail === undefined ? [label] : [label, detail];
  };
  return [
    ...(words === '' ? [] : [['the words', words, [words]] as const]),
    ...whole.flatMap(name => valuesOf(typed, name).map(text => [`--${name}`, text, [text]] as const)),
    ...valuesOf(typed, 'option').map(text => ['--option', text, labelled(text)] as const),
    ...valuesOf(typed, 'field').map(text => {
      const { name, question, options } = fieldParts(text);
      const pieces = [name ?? '', question, ...options.flatMap(part => labelled(unstarred(part)))];
      return ['--field', text, pieces.filter(piece => piece !== '')] as const;
    }),
  ];
}

/** Every string in a value, on one line each. */
const stringsIn = (value: unknown): readonly string[] =>
  typeof value === 'string' ? [oneLine(value)] : Object.values(value ?? {}).flatMap(stringsIn);

const escaped = (text: string): string => text.replaceAll(/[\\^$.*+?()[\]{}|/]/gu, '\\$&');

/** The typed texts the item does not hold WHOLE, as words of their own (not as letters inside another word). */
function leftOver(typed: Typed, item: Item): readonly (readonly [name: string, text: string])[] {
  const held = stringsIn(item);
  const placed = (piece: string): boolean => {
    const text = oneLine(piece);
    const inside = new RegExp(`(?<![\\p{L}\\p{N}])${escaped(text)}(?![\\p{L}\\p{N}])`, 'u');
    return held.some(each => each === text || inside.test(each));
  };
  return textsOf(typed).flatMap(([name, text, pieces]) => (pieces.every(placed) ? [] : [[name, text] as const]));
}

const wordsIn = (text: string): number => (text === '' ? 0 : text.split(/\s+/u).length);

/** An open topic of the ferret that typed. */
export interface OpenTopic {
  readonly id: string;
  readonly title: string;
}

/** The old words as the item a ferret writes now; a part nobody typed says {@link FILL_IN}. */
function itemOf(typed: Typed, topics: readonly OpenTopic[]): Item {
  const words = typed.words.join(' ').trim();
  const asks = [...valuesOf(typed, 'summary').slice(-1), ...valuesOf(typed, 'ask').slice(-1)];
  const said = asks.at(-1) ?? words;
  const title = oneLine(valuesOf(typed, 'title').at(-1) ?? (words === '' ? said : words));
  const ask = said === '' ? title : said;
  const shape = shapeOf(typed, ask === '' ? fill('what the owner does') : oneLine(ask));
  const tells = shape.type === 'got-it';
  // Free words beside a title and an ask, and a summary beside an ask, are facts too.
  const beside = [words, ...asks].filter(text => text !== '' && text !== said && oneLine(text) !== title);
  const told = [...valuesOf(typed, 'premise'), ...valuesOf(typed, 'context'), ...beside];
  const facts = told.map(point => (/[.!?:]$/u.test(point) ? point : `${point}.`)).join(' ');
  // The first tab is short (about 80 words together): what is longer stands whole in a tab, and the ferret writes the short one.
  const short = facts !== '' && facts.length <= MAX_PART && wordsIn(facts) + wordsIn(ask) <= 80;
  const task = taskOf(typed);
  const asked = ask === '' || ask.length > MAX_PART;
  const named = title === '' ? fill('what this is about') : clip(title, MAX_TITLE);
  const open = topics.find(topic => oneLine(topic.title).toLowerCase() === named.toLowerCase());
  const item = {
    type: shape.type,
    // While topics are on an item names one (while they are off this is taken and left out): under its own title, as before, and never a
    // second topic of a title the ferret has open already.
    ...(open === undefined ? { newTopic: named } : { topic: topicReference(open.id).slice(1) }),
    title: named,
    overview: [{ label: 'Context', text: title === '' ? fill('what this is about') : clip(title, MAX_OVERVIEW_TEXT) }],
    // The last paragraph says what they do; a Got it only tells.
    now: [
      short
        ? facts
        : tells && facts === ''
          ? ''
          : fill('what this is and how it stands, for somebody who knows nothing of it'),
      tells ? (asked ? fill('what they should know, short') : ask) : asked ? fill('the one thing they do now') : ask,
    ]
      .filter(part => part !== '')
      .join('\n\n'),
    ...Object.fromEntries(Object.entries(shape).filter(([key]) => key !== 'type')),
    ...(task === undefined ? {} : { links: { tasks: [task] } }),
    after: tells ? 'Nothing more.' : 'I go on with your answer.',
  };
  const more = leftOver(typed, item)
    .map(([name, text]) => `${MORE_NAMES[name] ?? name}: ${text}`)
    .join('\n\n');
  const pages = Array.from({ length: Math.ceil(more.length / MAX_ITEM_TAB_BODY) }, (_, at) =>
    more.slice(at * MAX_ITEM_TAB_BODY, (at + 1) * MAX_ITEM_TAB_BODY),
  );
  return {
    ...item,
    tabs:
      pages.length === 0
        ? NOT_NEEDED
        : pages.map((body, at) => ({
            id: at === 0 ? 'more' : `more-${at + 1}`,
            title: at === 0 ? 'More' : `More ${at + 1}`,
            body,
          })),
  };
}

/** How a text that stands in the tab "More" is headed there. */
const MORE_NAMES: Readonly<Record<string, string>> = {
  'the words': 'Also',
  '--title': 'Title',
  '--ask': 'Asked',
  '--summary': 'Summary',
  '--premise': 'What is so',
  '--context': 'Context',
  '--question': 'Question',
  '--step': 'Step',
  '--recommend': 'Recommended',
  '--recommend-why': 'Why',
  '--option': 'Option',
  '--field': 'Field',
};

const taskOf = (typed: Typed): string | undefined =>
  /^[&#]?([BFIC][1-9][0-9]{0,8})$/u.exec(valuesOf(typed, 'task').at(-1) ?? '')?.[1];

/** The flags an item has no field for, each with the value that was typed. */
function homelessOf(typed: Typed): readonly string[] {
  const kind = valuesOf(typed, 'kind').at(-1);
  const lost = (name: string): boolean =>
    !PLACED.has(name) ||
    (name === 'task' && taskOf(typed) === undefined) ||
    (name === 'reason' && !typed.flags.has('new')) ||
    (name === 'kind' && kind !== undefined && !KINDS.has(kind));
  return [...typed.flags].flatMap(([name, values]) =>
    lost(name) ? values.map(value => (value === '' ? `--${name}` : `--${name} ${JSON.stringify(value)}`)) : [],
  );
}

/** The refusal of `fy agenda add` without the file: the whole new command, with what was typed already in it. */
export function oldAddRefusal(raw: readonly string[], topics: readonly OpenTopic[] = []): string {
  const typed = typedOf(raw);
  const reason = typed.flags.get('reason')?.at(-1);
  const distinct = typed.flags.has('new') ? ` --new --reason ${shellWord(reason ?? fill('why it is different'))}` : '';
  const item = itemOf(typed, topics);
  const lines = Object.entries(item).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  const homeless = homelessOf(typed);
  return [
    '`fy agenda add` takes the whole item as one file now, its old flags are gone and nothing was written: run this instead (`fy agenda guide` shows a good one; a helper raises no item, it tells its lead).',
    `fy agenda add${distinct} --file - <<'E'`,
    ...lines,
    'E',
    ...(Array.isArray(item.tabs)
      ? ['The tab "More" holds whole what had no short place: put what they must see further up.']
      : []),
    ...(homeless.length === 0
      ? []
      : [`Not in it, an item has no such field: ${homeless.join(', ')}. Say in the item what they still need of it.`]),
  ].join('\n');
}

/** One word for a POSIX shell. */
const shellWord = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
