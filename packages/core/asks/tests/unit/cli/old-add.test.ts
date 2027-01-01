import { describe, expect, test } from 'bun:test';
import { readConfigText } from '@ferretry/std/yaml';
import { FILL_IN, namesFile, oldAddRefusal } from '../../../cli/lib/old-add.ts';
import { ItemCreateSchema, MAX_OPTIONS, needOf, paragraphs } from '../../../contract/v2/index.ts';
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

/** A label longer than a button takes, and as many options as a choice may have. */
const LONG_LABEL = `The light blue one ${'of them '.repeat(20)}`.trim();
const MANY = Array.from({ length: MAX_OPTIONS }, (_, at) => `B${String(at)}`);

const BRIEF = ['--premise', 'The badge is plain', '--context', 'It ships Friday, with the new sign.'];

/** Every way an item was raised, as a ferret typed it, and what of it must stand in the new file. */
const TYPED: readonly (readonly [name: string, raw: readonly string[], item: Record<string, unknown>])[] = [
  [
    'a plain ask',
    ['Which', 'colour?', '--title', 'Colour of the badge', ...BRIEF],
    {
      type: 'form',
      title: 'Colour of the badge',
      overview: [{ label: 'Context', text: 'Colour of the badge' }],
      now: 'The badge is plain. It ships Friday, with the new sign.\n\nWhich colour?',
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
      ...['Which one?', '-t', 'Badge', '-o', `${LONG_LABEL}: calm`, '-o', 'The light blue one'],
      ...['--recommend', LONG_LABEL, '--recommend-why', 'It fits.', ...BRIEF],
    ],
    {
      type: 'choice',
      options: [{ label: 'Option 1', detail: `${LONG_LABEL}: calm` }, { label: 'The light blue one' }],
      recommended: 'Option 1',
    },
  ],
  [
    'as many options as were typed are a choice',
    [
      ...['Which one?', '-t', 'Badge', '-o', 'A: first', ...MANY.slice(1).flatMap(label => ['-o', label])],
      ...['--recommend', 'A', '--recommend-why', 'It fits.', ...BRIEF],
    ],
    {
      type: 'choice',
      options: [{ label: 'A', detail: 'first' }, ...MANY.slice(1).map(label => ({ label }))],
      recommended: 'A',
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
          name: 'Region',
          label: 'Which region?',
          options: [{ label: 'EU', description: 'stays here' }, { label: 'US' }],
          recommended: ['EU'],
        },
        { id: 'restart', type: 'yesno', label: 'OK to restart?', recommended: ['Yes'] },
        { id: 'more', type: 'text', label: 'Anything else?' },
      ],
    },
  ],
  [
    'a word that only tells',
    ['The badge is blue now', '-k', 'info', '-t', 'Badge'],
    { type: 'got-it', now: 'The badge is blue now', after: 'Nothing more.' },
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
      expect(JSON.stringify(said.item)).not.toContain(FILL_IN);
      expect(said.item.tabs).toBe('not-needed');
      // What the daemon asks of an item: its schema, and a short first tab.
      const parsed = ItemCreateSchema.parse({ item: said.item });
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
      const [what, doing] = paragraphs(item.now as string);
      expect(what).toStartWith(FILL_IN);
      expect(doing).toBe(`${FILL_IN}the one thing they do now`);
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
    expect(item.now).toStartWith(FILL_IN);
    expect(needOf(item.now as string)).toBe('Which colour?');
    expect(item.tabs).toEqual([
      { id: 'more', title: 'More', body: `What is so: The badge is plain\n\nContext: ${long}` },
    ]);
    const step = 'Turn the key slowly to the left. '.repeat(6).trim();
    const todo = answered('Open it', '--step', step).item;
    expect(todo.steps).toEqual([{ id: 's1', text: `${step.slice(0, 119).trimEnd()}…` }]);
    expect(todo.tabs).toEqual([{ id: 'more', title: 'More', body: `Step: ${step}` }]);
  });

  test('what an item has no field for is named, never dropped in silence', () => {
    const said = answered('Which?', '--blocking', '--by', 'in 3h', '--body-file', 'b.md', '-s', 'f2', ...BRIEF);
    expect(said.after).toBe(
      'Not in it, an item has no such field: --blocking, --by "in 3h", --body-file "b.md", --session "f2". Say in the item what they still need of it.',
    );
    expect(needOf(said.item.now as string)).toBe('Which?');
    expect(answered('Which?', '-k', 'legal', '--task', 'later', '--reason', 'new one', ...BRIEF).after).toContain(
      '--kind "legal", --task "later", --reason "new one"',
    );
  });

  /** Every way words were lost unsaid in the first version: each typed word is read back out of the printed item. */
  const long = (words: string): string => `${words} ${'and so on, for the shop by the river '.repeat(12)}the end`;
  const LOST: readonly (readonly [name: string, raw: readonly string[], texts: readonly string[]])[] = [
    [
      'free words beside --ask',
      ['Release of Friday', '--ask', 'Say if it goes out'],
      ['Release of Friday', 'Say if it goes out'],
    ],
    [
      'free words beside --title and --ask',
      ['It is the second try', '-t', 'Release', '--ask', 'Say if it goes out'],
      ['It is the second try', 'Release', 'Say if it goes out'],
    ],
    [
      'a summary beside an ask',
      ['--summary', 'The old lamp is broken', '--ask', 'Say if I buy one'],
      ['The old lamp is broken', 'Say if I buy one'],
    ],
    ['a long ask', [long('Which colour'), '-t', 'Badge', ...BRIEF], [long('Which colour')]],
    [
      'a long word that only tells',
      [long('The badge is blue'), '-k', 'info', '-t', 'Badge'],
      [long('The badge is blue')],
    ],
    ['a long title', ['Which?', '-t', long('Badge')], [long('Badge')]],
    [
      'more than twelve steps',
      ['Move house', ...Array.from({ length: 15 }, (_, at) => ['--step', `Carry box number ${at + 1} up`]).flat()],
      Array.from({ length: 15 }, (_, at) => `Carry box number ${at + 1} up`),
    ],
    [
      'a long reason of an option',
      ['Which?', '-o', `Blue: ${long('calm')}`, '-o', 'Red'],
      [long('calm'), 'Blue', 'Red'],
    ],
    [
      'a long reason under a long label',
      ['Which?', '-o', `The light blue one: ${'calm sea '.repeat(26).trim()}`, '-o', 'Red'],
      ['The light blue one', 'calm sea '.repeat(26).trim()],
    ],
    ['questions beside options', ['Which?', '-o', 'Blue', '-o', 'Red', '-q', 'How wide is it?'], ['How wide is it?']],
    ['questions beside steps', ['Do it', '--step', 'Open it', '-q', 'How wide is it?'], ['How wide is it?']],
    [
      'more questions than a form holds',
      ['Tell', ...Array.from({ length: 13 }, (_, at) => ['-q', `Is box ${at + 1} up?`]).flat()],
      ['Is box 13 up?'],
    ],
    [
      'more options than a choice holds',
      ['Which?', ...Array.from({ length: 13 }, (_, at) => ['-o', `Box ${at + 1}: by wall ${at + 1}`]).flat()],
      ['Box 13', 'by wall 13'],
    ],
    [
      'a pick that is no option',
      ['Which?', '-o', 'Blue', '-o', 'Red', '--recommend', 'Green', '--recommend-why', 'It fits'],
      ['Green', 'It fits'],
    ],
    [
      'a pick among four options',
      ['Which?', '-o', 'A', '-o', 'B', '-o', 'C', '-o', 'D', '--recommend', 'B', '--recommend-why', 'B is near'],
      ['B is near'],
    ],
    ['a field with one option', ['Tell', '--field', 'x|one|Which region?|EU: stays here'], ['EU', 'stays here']],
    [
      'the same flag twice',
      ['--ask', 'The first ask', '--ask', 'The second ask', '-t', 'One', '-t', 'Two'],
      ['The first ask', 'One'],
    ],
  ];
  for (const [name, raw, texts] of LOST)
    test(`no word is lost unsaid: ${name}`, () => {
      const said = answered(...raw);
      const all: string[] = [];
      JSON.stringify(said.item, (_, value: unknown) => {
        if (typeof value === 'string') all.push(value.replaceAll(/\s+/gu, ' '));
        return value;
      });
      for (const text of texts) expect(all.join('\n')).toContain(text.replaceAll(/\s+/gu, ' '));
      if (said.item.tabs !== 'not-needed')
        expect(said.after).toStartWith('The tab "More" holds whole what had no short place');
      // It is still an item once the pick is named ("FILL IN" is no option, and `add` refuses that file before anything is sent).
      const picked = String(said.item.recommended ?? '').startsWith(FILL_IN)
        ? { recommended: (said.item.options as { label: string }[])[0]?.label }
        : {};
      expect(ItemCreateSchema.safeParse({ item: { ...said.item, ...picked } }).error).toBeUndefined();
    });

  test('a word that only stands as letters inside another one is not there; free words beside a title and an ask are facts; --json takes no word', () => {
    expect(JSON.stringify(answered('Bring the party in', '--step', 'Open it', '-q', 'art').item.tabs)).toContain(
      'Question: art',
    );
    expect(answered('It is the second try', '-t', 'Release', '--ask', 'Say if it goes out').item.now).toBe(
      'It is the second try.\n\nSay if it goes out',
    );
    expect(needOf(answered('--json', 'Which?', '-t', 'Badge').item.now as string)).toBe('Which?');
  });

  test('a long ask is never sent cut: the item waits for a short one, also one that only tells', () => {
    for (const kind of ['reply', 'info'])
      expect(needOf(answered(long('The badge is blue'), '-k', kind, '-t', 'Badge').item.now as string)).toStartWith(
        FILL_IN,
      );
  });

  test('words longer than one tab go on in the next', () => {
    const { item } = answered('Which?', '-c', 'word '.repeat(9_000).trim());
    expect((item.tabs as { id: string }[]).map(tab => tab.id)).toEqual(['more', 'more-2', 'more-3']);
  });

  test('--new keeps its reason, safe in a shell; words that look like flags stand behind --', () => {
    expect(answered('Which?', '--new', '--reason', "it's another one").command).toBe(
      `fy agenda add --new --reason 'it'\\''s another one' --file - <<'E'`,
    );
    expect(answered('Which?', '--new').command).toBe(`fy agenda add --new --file - <<'E'`);
    expect(needOf(answered('--', '--json', 'is', 'what?').item.now as string)).toBe('--json is what?');
  });

  test('it goes on a topic of its own title; one of that title that is open already is named instead of a second', () => {
    const typed = ['Which colour?', '-t', 'Colour of the badge', '--new', '--reason', 'another one', ...BRIEF];
    expect(answered(...typed).item).toMatchObject({ newTopic: 'Colour of the badge', title: 'Colour of the badge' });
    const open = [
      { id: 'A7', title: 'Colour of the badges' },
      { id: 'A9', title: 'Colour of  the Badge' },
    ];
    const lines = oldAddRefusal(typed, open).split('\n');
    expect(lines).toContain('topic: "T9"');
    expect(lines.filter(line => line.startsWith('newTopic:'))).toEqual([]);
    expect(oldAddRefusal(typed, open.slice(0, 1))).toContain('newTopic: "Colour of the badge"');
  });

  test('a file named in any spelling is the new form', () => {
    for (const raw of [['--file', 'f'], ['-f', 'f'], ['--file=f'], ['--new', '--file', '-']])
      expect(namesFile(raw)).toBe(true);
    for (const raw of [[], ['--file'], ['--file='], ['--body-file', 'f'], ['file']]) expect(namesFile(raw)).toBe(false);
  });
});
