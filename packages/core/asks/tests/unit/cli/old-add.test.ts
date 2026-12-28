import { describe, expect, test } from 'bun:test';
import { readConfigText } from '@ferretry/std/yaml';
import { FILL_IN, namesFile, oldAddRefusal } from '../../../cli/lib/old-add.ts';
import { ItemCreateSchema } from '../../../contract/v2/index.ts';
import { contextProblem } from '../../../daemon/lib/topics/context-needed.ts';
import { firstTabProblem } from '../../../daemon/lib/topics/first-tab-words.ts';

/** The refusal in its three parts: the sentence, the command with the item under it, and what has no place in an item. */
function answered(...raw: string[]) {
  const lines = oldAddRefusal(raw).split('\n');
  const end = lines.indexOf('E');
  const parsed = readConfigText(lines.slice(2, end).join('\n'), 1_000_000);
  if (!parsed.ok) throw new Error(lines.join('\n'));
  return {
    sentence: lines[0] as string,
    command: lines[1] as string,
    item: parsed.read.value as Record<string, unknown>,
    after: lines.slice(end + 1).join('\n'),
  };
}

const BRIEF = ['--premise', 'The badge is plain', '--context', 'It ships Friday, with the new sign.'];

/** Every way an item was raised, as a ferret typed it, and what of it must stand in the new file. */
const TYPED: readonly (readonly [name: string, raw: readonly string[], item: Record<string, unknown>])[] = [
  [
    'a plain ask',
    ['Which', 'colour?', '--title', 'Colour of the badge', ...BRIEF],
    {
      type: 'form',
      title: 'Colour of the badge',
      need: 'Which colour?',
      context: 'The badge is plain. It ships Friday, with the new sign.',
      fields: [{ id: 'q1', type: 'text', label: 'Which colour?' }],
    },
  ],
  [
    'several questions',
    ['--ask', 'Two things on the badge', '-t', 'Badge', '-q', 'Which colour?', '-q', 'How wide?', ...BRIEF],
    {
      type: 'form',
      fields: [
        { id: 'q1', type: 'text', label: 'Which colour?' },
        { id: 'q2', type: 'text', label: 'How wide?' },
      ],
    },
  ],
  [
    'a choice with its pick',
    [
      ...['Which colour?', '-t', 'Badge', '-k', 'choice', '-o', 'Blue: calm', '--option', 'Red: loud'],
      ...['--recommend', 'Blue', '--recommend-why', 'It fits the sign.', ...BRIEF],
    ],
    {
      type: 'choice',
      options: [
        { label: 'Blue', detail: 'calm' },
        { label: 'Red', detail: 'loud' },
      ],
      recommended: 'Blue',
      why: 'It fits the sign.',
    },
  ],
  [
    'labels longer than a button: no word of them is lost',
    [
      ...['Which one?', '-t', 'Badge', '-o', 'The light blue one: calm', '-o', 'Red'],
      ...['--recommend', 'The light blue one', '--recommend-why', 'It fits.', ...BRIEF],
    ],
    {
      type: 'choice',
      options: [{ label: 'Option 1', detail: 'The light blue one: calm' }, { label: 'Red' }],
      recommended: 'Option 1',
    },
  ],
  [
    'four options are a form with one pick',
    ['Which one?', '-t', 'Badge', '-o', 'A: first', '-o', 'B', '-o', 'C', '-o', 'D', ...BRIEF],
    {
      type: 'form',
      fields: [
        {
          id: 'pick',
          type: 'one',
          label: 'Which one?',
          options: [{ label: 'A', description: 'first' }, { label: 'B' }, { label: 'C' }, { label: 'D' }],
        },
      ],
    },
  ],
  [
    'a to-do with its steps and its task',
    [
      'Change the lamp',
      '--kind',
      'todo',
      '-t',
      'Lamp',
      '--step',
      'Take the old one out',
      '--step=Put it in',
      '--task',
      '&F12',
      ...BRIEF,
    ],
    {
      type: 'todo',
      steps: [
        { id: 's1', text: 'Take the old one out' },
        { id: 's2', text: 'Put it in' },
      ],
      links: { tasks: ['F12'] },
    },
  ],
  [
    'a to-do with no steps',
    ['Change the lamp', '--todo', '-t', 'Lamp', ...BRIEF],
    { type: 'todo', steps: [{ id: 's1', text: 'Change the lamp' }] },
  ],
  [
    'a form',
    [
      ...[
        'Deploy settings',
        '-t',
        'Deploy',
        '--kind',
        'form',
        '--field',
        '1|one|Region~Which region?|*EU: stays here|US|optional',
      ],
      ...['--field', 'restart|yesno|OK to restart?|*Yes', '--field', 'more|text|Anything else?', ...BRIEF],
    ],
    {
      type: 'form',
      fields: [
        {
          id: 'q1',
          type: 'one',
          label: 'Which region?',
          options: [{ label: 'EU', description: 'stays here' }, { label: 'US' }],
        },
        { id: 'restart', type: 'yesno', label: 'OK to restart?' },
        { id: 'more', type: 'text', label: 'Anything else?' },
      ],
    },
  ],
  [
    'a word that only tells',
    ['The badge is blue now', '-k', 'info', '-t', 'Badge'],
    { type: 'got-it', where: 'The badge is blue now', need: 'Press Got it.', after: 'Nothing more.' },
  ],
];

describe('fy agenda add with the flags it had before', () => {
  for (const [name, raw, item] of TYPED)
    test(`${name}: the answer is the whole new command, and its item may be sent as it stands`, () => {
      const said = answered(...raw);
      expect(said.sentence).toContain(
        'takes the whole item as one file now, its old flags are gone and nothing was written: run this instead',
      );
      expect(said.command).toBe("fy agenda add --file - <<'E'");
      expect(said.item).toMatchObject(item);
      expect(said.after).toBe('');
      const gaps = said.item.type === 'got-it' ? ['context'] : [];
      const open = Object.entries(said.item).filter(([, value]) => JSON.stringify(value).includes(FILL_IN));
      expect(open.map(([key]) => key)).toEqual(gaps);
      // What the daemon asks of an item: its schema, a context, and a short first tab.
      const parsed = ItemCreateSchema.parse({ item: said.item });
      expect(contextProblem(parsed.item as never)).toBeUndefined();
      expect(firstTabProblem(parsed.item as never)).toBeUndefined();
    });

  test.each([
    ['permission', ['Approve', 'Deny']],
    ['yesno', ['Yes', 'No']],
    ['review', ['Approve', 'Change it']],
  ] as const)('a %s is a choice of its two answers; the pick is asked of the ferret, never guessed', (kind, labels) => {
    const said = answered('Deploy it?', '-t', 'Deploy', '--kind', kind, ...BRIEF);
    expect((said.item.options as { label: string }[]).map(option => option.label)).toEqual([...labels]);
    expect(said.item.recommended).toBe(`${FILL_IN}the label of the option you recommend`);
    expect(said.item.why).toBe(`${FILL_IN}why you recommend it`);
  });

  test('nothing typed: every part a ferret has to write says so, and it is the shape of an item', () => {
    for (const raw of [[], ['--json'], ['--file'], ['--file', '--']]) {
      const { item } = answered(...raw);
      expect(item.title).toBe(`${FILL_IN}what this is about`);
      expect(item.need).toBe(`${FILL_IN}the one thing they do now`);
      expect(item.context).toStartWith(FILL_IN);
      expect(ItemCreateSchema.safeParse({ item }).success).toBe(true);
    }
  });

  test('a choice with no option, and a field with none, still print a whole item', () => {
    const choice = answered('Which?', '-k', 'choice').item;
    expect(choice.options).toEqual([
      { label: 'Option 1', detail: `${FILL_IN}what it means` },
      { label: 'Option 2', detail: `${FILL_IN}what it means` },
    ]);
    expect(answered('Which?', '--field', 'x|one').item.fields).toEqual([
      { id: 'x', type: 'text', label: `${FILL_IN}what you ask` },
    ]);
  });

  test('a long background stands whole in a tab, and the short context is asked for', () => {
    const long = 'The badge has a story of its own that goes on. '.repeat(20).trim();
    const { item } = answered('Which colour?', '-t', 'Badge', '--premise', 'The badge is plain', '-c', long);
    expect(item.context).toStartWith(FILL_IN);
    expect(item.tabs).toEqual([{ id: 'more', title: 'More', body: `The badge is plain\n\n${long}` }]);
    const step = 'Turn the key slowly to the left. '.repeat(6).trim();
    expect(answered('Open it', '--step', step).item.steps).toEqual([
      { id: 's1', text: `${step.slice(0, 119)}…`, detail: step },
    ]);
  });

  test('what an item has no field for is named, never dropped in silence', () => {
    const said = answered('Which?', '--blocking', '--by', 'in 3h', '--body-file', 'b.md', '-s', 'f2', ...BRIEF);
    expect(said.after).toBe(
      'Not in it, an item has no such field: --blocking, --by, --body-file, --session. Say in the item what they still need of it.',
    );
    expect(said.item.need).toBe('Which?');
  });

  test('--new keeps its reason, safe in a shell; words that look like flags stand behind --', () => {
    expect(answered('Which?', '--new', '--reason', "it's another one").command).toBe(
      `fy agenda add --new --reason 'it'\\''s another one' --file - <<'E'`,
    );
    expect(answered('Which?', '--new').command).toContain(`--reason '${FILL_IN}why it is different'`);
    expect(answered('--', '--json', 'is', 'what?').item.need).toBe('--json is what?');
  });

  test('a file named in any spelling is the new form', () => {
    for (const raw of [['--file', 'f'], ['-f', 'f'], ['--file=f'], ['--new', '--file', '-']])
      expect(namesFile(raw)).toBe(true);
    for (const raw of [[], ['--file'], ['--file='], ['--body-file', 'f'], ['file']]) expect(namesFile(raw)).toBe(false);
  });
});
