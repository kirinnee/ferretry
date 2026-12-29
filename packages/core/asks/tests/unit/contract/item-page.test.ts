import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { describe, expect, test } from 'bun:test';
import {
  ItemCreateSchema,
  ITEM_WORK_SHOWN,
  ItemDocumentSchema,
  ItemPageBodySchema,
  ItemReplaceSchema,
  NOT_NEEDED,
  eitherBody,
  itemOfRead,
  mergeTicks,
  optionIds,
  pageOf,
  projectItem,
  AgendaCreateSchema,
} from '../../../contract/v2/index.ts';
import { FrozenAgendaBodySchema } from '../../support/frozen/agenda-body-0cea98bb65.ts';

/** A small seeded generator: no property-test library is installed, and a failing case must be replayable from its seed. */
const generator = (seed: number) => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (low: number, high: number): number => low + Math.floor(next() * (high - low + 1));
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)] as T;
  return { next, int, pick };
};

const WORDS = [
  'shed',
  'roof',
  'plan',
  'tick',
  'paint',
  'grey',
  'brace',
  'level',
  'saw',
  'blue',
  'box',
  'door',
  'latch',
  'ünï',
  '漢字',
  '"quoted"',
  '\\back',
  '`code`',
  '# not a heading',
  '---',
];

const words = (g: ReturnType<typeof generator>, count: number): string =>
  Array.from({ length: count }, () => g.pick(WORDS)).join(' ');

/** A legal item of a random type: parts present or left out, tabs of the three kinds, every size well inside its limit. */
function itemFor(seed: number): Record<string, unknown> {
  const g = generator(seed);
  const type = g.pick(['todo', 'choice', 'form', 'long-form', 'got-it'] as const);
  // An item that asks says what it is about first; its last paragraph is a plain sentence. A Got it may be one paragraph.
  const told = Array.from({ length: type === 'got-it' ? g.int(0, 2) : g.int(1, 3) }, () => words(g, g.int(1, 20)));
  const now =
    g.next() < 0.1 ? `${'x'.repeat(2_390)}\n\nPick` : [...told, `Pick ${words(g, g.int(1, 20))}`].join('\n\n');
  const overview = ['You wanted', 'Now', 'What it is'].slice(0, g.int(1, 3)).map(label => ({
    label,
    text: g.next() < 0.1 ? 'x'.repeat(240) : words(g, g.int(1, 6)).slice(0, 240).trim() || 'x',
    ...(g.next() < 0.2 ? { more: words(g, g.int(1, 30)) } : {}),
  }));
  const tabs =
    g.next() < 0.3
      ? NOT_NEEDED
      : Array.from({ length: g.int(1, 4) }, (_, index) => {
          const kind = g.int(0, 2);
          const id = `tab-${index}`;
          return kind === 0
            ? { id, title: words(g, 2).slice(0, 70), body: words(g, g.int(1, 200)) }
            : kind === 1
              ? { id, 'from-topic': 'plan' }
              : { id, 'from-work': g.pick(ITEM_WORK_SHOWN), task: `F${g.int(1, 999)}` };
        });
  const base: Record<string, unknown> = {
    topic: 'A1',
    title: words(g, g.int(1, 8)).slice(0, 200) || 'a title',
    type,
    overview,
    now,
    tabs,
    after: words(g, g.int(1, 30)),
    links: { tasks: g.next() < 0.5 ? [] : [`F${g.int(1, 99)}`], artifacts: [] },
  };
  if (type === 'todo') {
    const count = g.int(1, 12);
    base.steps = Array.from({ length: count }, (_, index) => ({
      id: `step-${index}`,
      text: `${index}. ${words(g, g.int(1, 6))}`.slice(0, 120),
      ...(g.next() < 0.5 ? { detail: words(g, g.int(1, 40)) } : {}),
    }));
  } else if (type === 'choice') {
    const count = g.int(2, 3);
    const labels = ['Green', 'Grey', 'Red'].slice(0, count);
    base.options = labels.map(label => ({ label, ...(g.next() < 0.5 ? { detail: words(g, 4) } : {}) }));
    base.recommended = g.pick(labels);
    base.why = words(g, g.int(1, 20));
  } else if (type === 'form') {
    base.fields = [
      { id: 'width', type: 'text', label: words(g, 4) },
      { id: 'style', type: 'one', label: words(g, 3), options: [{ label: 'Round' }, { label: 'Square' }] },
      {
        id: 'extras',
        type: 'many',
        label: words(g, 3),
        options: [{ label: 'Sink' }, { label: 'Shelf' }, { label: 'Hook' }],
        recommended: ['Sink', 'Hook'],
      },
      { id: 'sure', type: 'yesno', label: words(g, 2), recommended: ['Yes'] },
    ].slice(0, g.int(1, 4));
  } else if (type === 'long-form') {
    base.sections = [
      { id: 'tools', title: 'Tools', body: words(g, g.int(1, 80)), field: { type: 'text', label: words(g, 3) } },
      { id: 'locks', title: 'Locks', body: words(g, g.int(0, 30)) },
      {
        id: 'sizes',
        title: 'Sizes',
        body: words(g, 5),
        field: { type: 'one', options: [{ label: 'Small' }, { label: 'Large' }] },
      },
    ].slice(0, g.int(1, 3));
    if (!(base.sections as { field?: unknown }[]).some(section => section.field !== undefined))
      (base.sections as Record<string, unknown>[])[0] = {
        id: 'tools',
        title: 'Tools',
        body: 'x',
        field: { type: 'text' },
      };
  }
  if (g.next() < 0.3) base.urgency = g.int(0, 3);
  return base;
}

const CONTEXT = { topic: 'A1', tabTitles: { plan: 'Plan' } } as const;

describe('an item projects to the plain version of the build before it', () => {
  test('3,000 seeded items: each projects, the frozen 0cea98bb65 schema accepts it, and the read gives the item back', () => {
    const types = new Set<string>();
    for (let seed = 1; seed <= 3_000; seed += 1) {
      const raw = itemFor(seed);
      const parsed = ItemDocumentSchema.safeParse(raw);
      if (!parsed.success)
        throw new Error(`seed ${seed}: the generator made an illegal item: ${JSON.stringify(parsed.error.issues[0])}`);
      const item = parsed.data;
      types.add(item.type);
      const projection = projectItem(item, CONTEXT);
      const body = {
        title: item.title,
        topic: 'A1',
        premise: projection.premise,
        context: projection.context,
        whereWeAre: projection.whereWeAre,
        rounds: projection.rounds,
        links: projection.links,
      };
      const frozen = FrozenAgendaBodySchema.safeParse(body);
      if (!frozen.success)
        throw new Error(`seed ${seed}: the old build would refuse it: ${JSON.stringify(frozen.error.issues[0])}`);
      // the old build gives back EXACTLY the plain version it was handed: same words, same options, same keys
      expect(frozen.data).toEqual(JSON.parse(JSON.stringify(body)));
      expect(projection.context.length).toBeLessThanOrEqual(64_000);
      // every nested form field is optional to him, written out, because the old build reads a missing key as required
      for (const round of projection.rounds)
        if (round.action.type === 'form') for (const field of round.action.fields) expect(field.required).toBe(false);
      const page = pageOf(projection, { round: 1, done: {} });
      const { urgency: _urgency, newTopic: _newTopic, ...expected } = item;
      const back = itemOfRead({
        topic: 'A1',
        agenda: {
          title: item.title,
          premise: projection.premise,
          whereWeAre: projection.whereWeAre,
          rounds: projection.rounds,
          links: projection.links,
        },
        page,
      });
      if (JSON.stringify(back) !== JSON.stringify(expected)) {
        expect(back).toEqual(expected as never);
      }
      // the same item, the same words, every time
      expect(JSON.stringify(projectItem(item, CONTEXT))).toBe(JSON.stringify(projection));
    }
    expect([...types].sort()).toEqual(['choice', 'form', 'got-it', 'long-form', 'todo']);
  });

  test('its first line is the premise a list shows and `now` stands whole where it stood; an older build needs no more', () => {
    const base = { topic: 'A1', title: 'The gate', type: 'got-it', tabs: NOT_NEEDED, after: 'Nothing more.' };
    const overview = [
      { label: 'You wanted', text: 'A gate that shuts' },
      { label: 'Now', text: 'It shuts' },
    ];
    const { premise, whereWeAre, context, page } = projectItem(
      ItemDocumentSchema.parse({ ...base, overview, now: 'The fence is new.\n\nThe gate shuts.' }),
      CONTEXT,
    );
    expect(premise).toBe('A gate that shuts');
    expect(whereWeAre).toBe('The fence is new.\n\nThe gate shuts.');
    expect(context).toBe('');
    expect(page).toEqual({ v: 1, type: 'got-it', overview, leftOut: ['tabs'], tabs: [] });
    expect(ItemPageBodySchema.parse(page)).toEqual(page);
  });

  test('an item with no lines, and one whose line holds the words of a person, are stored and read back; so is one of before', () => {
    const base = {
      topic: 'A1',
      title: 'The gate',
      type: 'got-it',
      tabs: NOT_NEEDED,
      after: 'Nothing more.',
      now: 'It shuts.',
    };
    const bare = projectItem(ItemDocumentSchema.parse(base), CONTEXT);
    expect({ premise: bare.premise, overview: bare.page.overview }).toEqual({ premise: 'The gate', overview: [] });
    const before = { label: 'Where we are', text: 'The fence is new.' };
    const line = {
      label: 'What I need from you',
      text: `${'The gate shuts. '.repeat(14)}Look.`,
      more: 'shut the gate\nplease',
    };
    const page = projectItem(ItemDocumentSchema.parse({ ...base, overview: [before, line] }), CONTEXT).page;
    expect(page.overview).toEqual([before, line]);
    for (const each of [bare.page, page]) expect(ItemPageBodySchema.parse(each)).toEqual(each);
  });

  test('an item stored before is printed in the two parts of today, whole and ready to be written back', () => {
    const agenda = {
      title: 'The gate',
      premise: 'A gate that shuts.',
      whereWeAre: 'It shuts.',
      rounds: [{ action: { type: 'got-it' }, after: 'Nothing more.' }],
      links: { tasks: [], artifacts: [] },
    };
    const page = {
      ...{ v: 1, type: 'got-it', need: 'Press Got it.', leftOut: ['tabs'], tabs: [] },
      ...{ basis: 'The old gate was measured.', around: 'The fence is new.', idea: true },
    };
    expect(ItemPageBodySchema.parse(page)).toEqual(page as never);
    const item = itemOfRead({ topic: 'A1', agenda, page } as never);
    expect(item.overview).toEqual([
      { label: 'My idea', text: 'A gate that shuts.' },
      { label: 'Where we are', text: 'It shuts.' },
    ]);
    expect(item.now).toBe('The fence is new.\n\nBased on: The old gate was measured.\n\nPress Got it.');
    expect(ItemDocumentSchema.parse(item)).toMatchObject({ overview: item.overview, now: item.now });
  });

  test('one step is a Got it; two or more are one pick-many field', () => {
    const base = itemFile({
      topic: 'A1',
      title: 'Jobs',
      type: 'todo',
      about: 'a',
      where: 'b',
      need: 'c',
      tabs: NOT_NEEDED,
      after: 'd',
    });
    const one = projectItem(
      ItemDocumentSchema.parse({ ...base, steps: [{ id: 'restart', text: 'Restart the laptop' }] }),
      CONTEXT,
    );
    expect(one.rounds[0].action).toEqual({ type: 'got-it' });
    expect(one.page.steps?.length).toBe(1);
    const two = projectItem(
      ItemDocumentSchema.parse({
        ...base,
        steps: [
          { id: 'a', text: 'First' },
          { id: 'b', text: 'Second', detail: 'more' },
        ],
      }),
      CONTEXT,
    );
    const action = two.rounds[0].action;
    expect(action.type).toBe('form');
    if (action.type === 'form') {
      expect(action.fields).toHaveLength(1);
      expect(action.fields[0]).toMatchObject({ id: 'steps', type: 'many', required: false });
      expect(action.fields[0]?.options?.map(option => option.label)).toEqual(['First', 'Second']);
    }
    expect(two.context).toContain('more');
  });

  test.each(ITEM_WORK_SHOWN)('the %s of a task is named, never copied, and is read back as it was written', shown => {
    const tabs = [{ id: 'one', 'from-work': shown, task: 'F12' }];
    const words = itemFile({
      topic: 'A1',
      title: 'T',
      type: 'got-it',
      about: 'a',
      where: 'b',
      after: 'd',
    });
    const { page, ...plain } = projectItem(ItemDocumentSchema.parse({ ...words, tabs }), CONTEXT);
    expect(plain.context).toBe(`See the ${shown} of &F12`);
    expect(page.tabs).toEqual([{ id: 'one', fromWork: shown, task: 'F12' }]);
    const refused = ItemDocumentSchema.safeParse({ ...words, tabs: [{ ...tabs[0], 'from-work': 'notes' }] });
    expect(refused.success).toBe(false);
  });

  test('a page of the topic and the spec of a task are one line each in the plain version, never a copy', () => {
    const item = ItemDocumentSchema.parse(
      itemFile({
        topic: 'A1',
        title: 'T',
        type: 'got-it',
        about: 'a',
        where: 'b',
        tabs: [
          { id: 'one', 'from-topic': 'plan' },
          { id: 'two', 'from-work': 'spec', task: 'F12' },
        ],
        after: 'd',
      }),
    );
    const projection = projectItem(item, CONTEXT);
    expect(projection.context).toBe('See the topic #T1, page Plan\n\nSee the spec of &F12');
    expect(projection.page.tabs).toEqual([
      { id: 'one', fromTopic: 'plan' },
      { id: 'two', fromWork: 'spec', task: 'F12' },
    ]);
  });
});

describe('what a ferret is refused for, in a sentence that names the field and the word', () => {
  const whole = itemFile({
    topic: 'A1',
    title: 'T',
    type: 'got-it',
    about: 'a',
    where: 'b',
    need: 'c',
    tabs: NOT_NEEDED,
    after: 'd',
  });
  const problem = (over: Record<string, unknown>): string => {
    const parsed = ItemDocumentSchema.safeParse({ ...whole, ...over });
    return parsed.success ? 'ACCEPTED' : parsed.error.issues.map(issue => issue.message).join(' | ');
  };
  test('a missing, empty or over-long part', () => {
    expect(problem({ overview: undefined })).toBe('ACCEPTED');
    expect(problem({ overview: 'a gate' })).toContain('overview is 1 to 3 cards of {label, text}');
    expect(problem({ overview: [] })).toContain('overview is empty: write 1 to 3 cards');
    const line = (label: string, text = 'x') => ({ label, text });
    expect(problem({ overview: [line('A'), line('B'), line('C'), line('D')] })).toContain('at most 3 cards');
    expect(problem({ overview: [line('Now'), line('now')] })).toContain('its own label');
    expect(problem({ overview: ['You wanted: a gate'] })).toContain('a card of overview is {label, text}');
    expect(problem({ overview: [line('Context', '> make it nice')] })).toContain('stand in its `more`');
    expect(problem({ overview: [{ ...line('Context'), more: 'make it nice' }] })).toBe('ACCEPTED');
    expect(problem({ overview: [line('A'.repeat(24), 'x'.repeat(240))] })).toBe('ACCEPTED');
    expect(problem({ overview: [line('A'.repeat(25))] })).not.toBe('ACCEPTED');
    expect(problem({ overview: [line('A', 'x'.repeat(241))] })).not.toBe('ACCEPTED');
    expect(problem({ overview: [{ ...line('A'), more: 'x'.repeat(1_001) }] })).not.toBe('ACCEPTED');
    expect(problem({ now: undefined })).toContain('now is missing: write what it is');
    expect(problem({ now: ' ' })).toContain('now is empty: write what it is');
    expect(problem({ now: 'x'.repeat(2_401) })).toContain('now is over 2400 characters: put the rest in a tab');
  });
  test('the parts of before are named with the place their words go to, each file once', () => {
    for (const [name, word] of Object.entries({
      about: 'a',
      where: 'b',
      need: 'c',
      context: 'd',
      basis: 'e',
      idea: true,
    })) {
      expect(problem({ [name]: word })).toContain(`${name} is gone: an item has \`overview\` and \`now\` instead`);
    }
    expect(problem({ about: 'a', need: 'c' })).toContain('about, need are gone');
  });
  test('tabs are said or left out in a word', () => {
    expect(problem({ tabs: undefined })).toContain('tabs is missing');
    expect(problem({ tabs: [] })).toContain('tabs is empty');
  });
  test('the topic is named at most once; whether one must be named is the daemon\u2019s to say, and a page of a topic needs one', () => {
    expect(problem({ topic: undefined })).toBe('ACCEPTED');
    expect(problem({ topic: undefined, tabs: [{ id: 'plan', 'from-topic': 'plan' }] })).toContain(
      'it needs `topic: T12`',
    );
    expect(problem({ newTopic: 'Another' })).toContain('not both');
  });
  test('a file never carries ticks', () => {
    expect(problem({ ticks: { done: {} } })).toContain('ticks are his');
  });
  test('the parts a type owns, and only those', () => {
    expect(problem({ type: 'choice' })).toContain('options');
    expect(
      problem({
        steps: [
          { id: 'a', text: 'A' },
          { id: 'b', text: 'B' },
        ],
      }),
    ).toContain('belong to a todo');
    expect(
      problem({
        type: 'todo',
        steps: [
          { id: 'a', text: 'Same' },
          { id: 'b', text: 'Same' },
        ],
      }),
    ).toContain('step texts must be unique');
    expect(problem({ type: 'long-form', sections: [{ id: 'a', title: 'A', body: 'x' }] })).toContain(
      'at least one section with a field',
    );
  });
  test('a field is never "required": the daemon writes that', () => {
    expect(problem({ type: 'form', fields: [{ id: 'a', type: 'text', label: 'A', required: true }] })).toContain(
      'required is not yours',
    );
  });
  test('a plain version too long for the build before this one', () => {
    expect(
      problem({
        type: 'long-form',
        sections: [
          { id: 'a', title: 'A', body: 'y'.repeat(8_000), field: { type: 'text' } },
          { id: 'b', title: 'B', body: 'y'.repeat(8_000) },
          { id: 'c', title: 'C', body: 'y'.repeat(8_000) },
          { id: 'd', title: 'D', body: 'y'.repeat(8_000) },
          { id: 'e', title: 'E', body: 'y'.repeat(8_000) },
          { id: 'f', title: 'F', body: 'y'.repeat(8_000) },
          { id: 'g', title: 'G', body: 'y'.repeat(8_000) },
          { id: 'h', title: 'H', body: 'y'.repeat(8_000) },
        ],
      }),
    ).toContain('plain version holds at most 64000');
  });
});

describe('the two bodies of one route', () => {
  const item = itemFile({
    topic: 'A1',
    title: 'T',
    type: 'got-it',
    about: 'a',
    where: 'b',
    need: 'c',
    tabs: NOT_NEEDED,
    after: 'd',
  });
  const old = {
    agenda: {
      title: 'T',
      topic: 'A1',
      premise: 'p',
      whereWeAre: 'w',
      rounds: [{ action: { type: 'got-it' }, after: 'x' }],
    },
  };
  const create = eitherBody(AgendaCreateSchema, ItemCreateSchema);
  test("today's body or an item, never both", () => {
    expect((create.parse(old) as { door: string }).door).toBe('old');
    expect((create.parse({ item }) as { door: string }).door).toBe('item');
    expect(create.safeParse({ item, agenda: old.agenda }).success).toBe(false);
    expect(create.safeParse({ item, request: {} }).success).toBe(false);
  });
  test('a put needs the etag a read printed', () => {
    expect(ItemReplaceSchema.safeParse({ item }).success).toBe(false);
    expect(ItemReplaceSchema.safeParse({ etag: 'A2.v1', item }).success).toBe(true);
  });
});

describe('ticks across a rewrite: a tick never moves and is never lost without a word', () => {
  const AT = '2026-12-23T00:00:00.000Z';
  const was = [
    { id: 'a', text: 'Restart the laptop' },
    { id: 'b', text: 'Update the app' },
  ];
  const stored = { round: 2, at: AT, done: { a: AT } } as never;
  const merge = (
    steps: readonly { id: string; text: string; detail?: string }[] | undefined,
    round = 2,
    sameJob: string[] = [],
  ) => mergeTicks(stored, was, round, steps, new Set(sameJob));

  test('kept for the same round, the same id and the same words', () => {
    const merged = merge(was);
    expect(merged.ticks.done).toEqual({ a: AT } as never);
    expect(merged.problems).toEqual([]);
    expect(merged.hadTicked).toEqual([]);
  });
  test('a new round carries a tick for the same id and words; every other tick is named', () => {
    const carried = merge(was, 3);
    expect(carried.ticks).toEqual({ round: 3, at: AT, done: { a: AT } } as never);
    expect(carried.problems).toEqual([]);
    expect(carried.hadTicked).toEqual([]);
    const reworded = merge([{ id: 'a', text: 'Reboot the laptop' }, was[1] as never], 3);
    expect(reworded.problems).toEqual([]);
    expect(reworded.ticks.done).toEqual({});
    expect(reworded.hadTicked).toEqual(['Restart the laptop']);
    expect(mergeTicks(undefined, undefined, 1, was).ticks).toEqual({ round: 1, done: {} });
  });
  test('a ticked step whose detail changed keeps its tick and is named', () => {
    const merged = merge([{ id: 'a', text: 'Restart the laptop', detail: 'hold the key' }, was[1] as never]);
    expect(merged.ticks.done).toEqual({ a: AT } as never);
    expect(merged.detailChanged).toEqual(['Restart the laptop']);
  });
  test('the words of a step under another id are refused, both ids named (renumbering)', () => {
    const merged = merge([
      { id: 'a', text: 'Back up the photos' },
      { id: 'b', text: 'Restart the laptop' },
    ]);
    expect(merged.problems.join(' ')).toContain('keep the id a');
    expect(merged.problems.join(' ')).toContain('under b');
  });
  test('the words of a TICKED step changed: refused with both ways out; the same job is said with its id', () => {
    const reworded = [{ id: 'a', text: 'Reboot the laptop' }, was[1] as never];
    const refused = merge(reworded);
    expect(refused.problems.join(' ')).toContain('--still-true step:a');
    expect(refused.problems.join(' ')).toContain('new id');
    const said = merge(reworded, 2, ['a']);
    expect(said.problems).toEqual([]);
    expect(said.ticks.done).toEqual({ a: AT } as never);
  });
  test('an UNTICKED step may change freely', () => {
    expect(merge([was[0] as never, { id: 'b', text: 'Update the app now' }]).problems).toEqual([]);
  });
  test('a ticked step taken out is allowed and its words are returned for the answer', () => {
    const merged = merge([was[1] as never]);
    expect(merged.problems).toEqual([]);
    expect(merged.hadTicked).toEqual(['Restart the laptop']);
    expect(merged.ticks.done).toEqual({});
    expect(merge(undefined).hadTicked).toEqual(['Restart the laptop']);
  });
  test('a step id that is a name every object has is not a tick', () => {
    expect(
      mergeTicks({ round: 1, done: {} } as never, [{ id: 'constructor', text: 'X' }], 1, [
        { id: 'constructor', text: 'X' },
      ]).hadTicked,
    ).toEqual([]);
  });
});

describe('option ids', () => {
  test('a slug of the label, -2 after a collision, option-N with no letters', () => {
    expect(optionIds(['Green', 'Grey', 'green'])).toEqual(['green', 'grey', 'green-2']);
    expect(optionIds(['漢字', '1st'])).toEqual(['option-1', 'option-2']);
  });
});

describe('the first line of a step detail is cut on whole characters (read 3)', () => {
  const strings = (value: unknown, into: string[] = []): string[] => {
    if (typeof value === 'string') into.push(value);
    else if (Array.isArray(value)) for (const each of value) strings(each, into);
    else if (value !== null && typeof value === 'object') for (const each of Object.values(value)) strings(each, into);
    return into;
  };
  test('an emoji at the cut never leaves half of one, for every length around the limit', () => {
    for (let letters = 225; letters <= 245; letters += 1) {
      const item = ItemDocumentSchema.parse(
        itemFile({
          type: 'todo',
          topic: 'A1',
          title: 'Three jobs',
          about: 'The frame needs jobs.',
          where: 'Nothing is done.',
          need: 'Tick them.',
          tabs: 'not-needed',
          steps: [
            { id: 'one', text: 'First job', detail: 'a'.repeat(letters) + '😀'.repeat(30) },
            { id: 'two', text: 'Second job' },
          ],
          after: 'Then the roof.',
        }),
      );
      const projection = projectItem(item, CONTEXT);
      for (const text of strings(projection.rounds)) expect(text.toWellFormed()).toBe(text);
      expect(
        FrozenAgendaBodySchema.safeParse({
          title: item.title,
          topic: 'A1',
          premise: projection.premise,
          context: projection.context,
          whereWeAre: projection.whereWeAre,
          rounds: projection.rounds,
          links: projection.links,
        }).success,
      ).toBe(true);
    }
  });
});
