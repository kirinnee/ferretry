import {
  type ItemType,
  MAX_ITEM_OPTION_LABEL,
  MAX_ITEM_OPTIONS,
  MAX_ITEM_STEPS,
  MAX_OPTION,
  MAX_OPTION_DETAIL,
  MAX_PART,
  NOT_NEEDED,
} from '@ferretry/core-asks/contract/v2';

/**
 * WHAT `fy agenda add` SAYS TO THE FLAGS IT HAD BEFORE (`--kind`, `--title`, `--premise`, `--option` …). They are gone: an item is one file. A
 * ferret that was started before the update still knows them, so the refusal holds the WHOLE new command with the words that were typed already in
 * it: it runs that and goes on without asking anybody. Nothing is written for the old words, and nothing of them is dropped unsaid: what an item
 * has no field for is named. Pure: words in, one text out.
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

/** `id|type|Question|option|option…`, as the old `--field` was written. */
function fieldOf(raw: string, index: number): Record<string, unknown> {
  const [id = '', type = '', label = '', ...rest] = raw.split('|').map(oneLine);
  const options = rest
    .filter(part => part !== '' && part.toLowerCase() !== 'optional')
    .map(part => optionOf(part.replace(/^\*\s*/u, '')))
    .map(({ label: named, detail }) => ({ label: named, ...(detail === undefined ? {} : { description: detail }) }));
  const known = /^(?:one|many|yesno|text)$/u.test(type) ? type : 'text';
  const picks = known === 'one' || known === 'many';
  return {
    id: /^[a-z][a-z0-9_]{0,23}$/u.test(id) ? id : `q${index + 1}`,
    type: picks && options.length < 2 ? 'text' : known,
    label: label === '' ? fill('what you ask') : label.replace(/^[^~]{1,40}~/u, ''),
    ...(picks && options.length >= 2 ? { options } : {}),
  };
}

type Item = Readonly<Record<string, unknown>>;

/** What the old kind asked, in the shape an item has for it. */
function shapeOf(typed: Typed, ask: string): Item & { readonly type: ItemType } {
  const all = (name: string): readonly string[] => (typed.flags.get(name) ?? []).filter(value => value !== '');
  const kind = typed.flags.has('todo') ? 'todo' : (all('kind').at(-1) ?? '');
  const given = all('option').map(optionOf);
  const steps = all('step');
  const fields = all('field');
  if (fields.length > 0) return { type: 'form', fields: fields.map(fieldOf) };
  if (kind === 'todo' || kind === 'task' || steps.length > 0)
    return {
      type: 'todo',
      steps: (steps.length === 0 ? [ask] : steps.slice(0, MAX_ITEM_STEPS)).map((step, index) => ({
        id: `s${index + 1}`,
        ...(oneLine(step).length <= MAX_OPTION
          ? { text: oneLine(step) }
          : { text: `${oneLine(step).slice(0, MAX_OPTION - 1)}…`, detail: step }),
      })),
    };
  if (kind === 'info') return { type: 'got-it' };
  const fixed = FIXED_OPTIONS[kind];
  const options = given.length > 0 ? given : (fixed ?? []).map(label => ({ label }));
  if (options.length > MAX_ITEM_OPTIONS)
    return {
      type: 'form',
      fields: [
        {
          id: 'pick',
          type: 'one',
          label: ask,
          options: options.map(({ label, ...rest }) => ({
            label,
            ...('detail' in rest ? { description: rest.detail } : {}),
          })),
        },
      ],
    };
  if (kind === 'choice' || options.length > 0) {
    const buttons = options.map(buttonOf);
    while (buttons.length < 2) buttons.push({ label: `Option ${buttons.length + 1}`, detail: fill('what it means') });
    const wanted = oneLine(all('recommend').at(-1) ?? '');
    const at = options.findIndex(option => option.label === wanted);
    return {
      type: 'choice',
      options: buttons.map(({ label, detail }) => ({
        label,
        ...(detail === undefined ? {} : { detail: detail.slice(0, MAX_OPTION_DETAIL) }),
      })),
      recommended: at < 0 ? fill('the label of the option you recommend') : (buttons[at] as { label: string }).label,
      why: all('recommend-why').at(-1) ?? fill('why you recommend it'),
    };
  }
  const asked = all('question');
  return {
    type: 'form',
    fields: (asked.length === 0 ? [ask] : asked).map((label, index) => ({
      id: `q${index + 1}`,
      type: 'text',
      label: oneLine(label),
    })),
  };
}

/** The old words as the item a ferret writes now; a part nobody typed says {@link FILL_IN}. */
function itemOf(typed: Typed): Item {
  const all = (name: string): readonly string[] => (typed.flags.get(name) ?? []).filter(value => value !== '');
  const said = all('ask').at(-1) ?? all('summary').at(-1) ?? typed.words.join(' ').trim();
  const title = oneLine(all('title').at(-1) ?? said);
  const ask = said === '' ? title : said;
  const shape = shapeOf(typed, ask === '' ? fill('what the owner does') : oneLine(ask));
  const told = [...all('premise'), ...all('context')];
  const facts = told.map(point => (/[.!?:]$/u.test(point) ? point : `${point}.`)).join(' ');
  // The first tab is short (about 80 words): what is longer stands whole in a tab, and the ferret writes the short one.
  const short = facts !== '' && facts.split(/\s+/u).length <= 50 && facts.length <= MAX_PART;
  const task = /^[&#]?([BFIC][1-9][0-9]{0,8})$/u.exec(all('task').at(-1) ?? '')?.[1];
  const tells = shape.type === 'got-it';
  return {
    type: shape.type,
    // While topics are on an item names one; while they are off this is taken and left out.
    newTopic: 'Small questions',
    title: title === '' ? fill('what this is about') : title.slice(0, 240),
    about: NOT_NEEDED,
    where: tells && ask !== '' && ask.length <= MAX_PART ? ask : NOT_NEEDED,
    need: tells ? 'Press Got it.' : ask === '' || ask.length > MAX_PART ? fill('the one thing they do now') : ask,
    context: short ? facts : fill('2 to 3 short sentences for somebody who knows nothing of it'),
    ...Object.fromEntries(Object.entries(shape).filter(([key]) => key !== 'type')),
    ...(facts !== '' && !short
      ? { tabs: [{ id: 'more', title: 'More', body: told.join('\n\n') }] }
      : { tabs: NOT_NEEDED }),
    ...(task === undefined ? {} : { links: { tasks: [task] } }),
    after: tells ? 'Nothing more.' : 'I go on with your answer.',
  };
}

/** The refusal of `fy agenda add` without the file: the whole new command, with what was typed already in it. */
export function oldAddRefusal(raw: readonly string[]): string {
  const typed = typedOf(raw);
  const reason = typed.flags.get('reason')?.at(-1);
  const distinct = typed.flags.has('new') ? ` --new --reason ${shellWord(reason ?? fill('why it is different'))}` : '';
  const lines = Object.entries(itemOf(typed)).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  const homeless = [...typed.flags.keys()].filter(name => !PLACED.has(name)).map(name => `--${name}`);
  return [
    '`fy agenda add` takes the whole item as one file now, its old flags are gone and nothing was written: run this instead (`fy agenda guide` shows a good one).',
    `fy agenda add${distinct} --file - <<'E'`,
    ...lines,
    'E',
    ...(homeless.length === 0
      ? []
      : [`Not in it, an item has no such field: ${homeless.join(', ')}. Say in the item what they still need of it.`]),
  ].join('\n');
}

/** One word for a POSIX shell. */
const shellWord = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
