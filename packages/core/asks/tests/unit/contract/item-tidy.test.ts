import { describe, expect, test } from 'bun:test';
import { ItemCreateSchema, tidyBody, tidyItem } from '../../../contract/v2/index.ts';

/** What a ferret writes a little out of shape is put in shape, and no word of it is lost. */
const GOOD = {
  topic: 'A1',
  title: 'Colour of the gate',
  type: 'got-it',
  overview: [{ label: 'You wanted', text: 'A gate in a calm colour.' }],
  now: 'The gate stands.\n\nPress Got it.',
  tabs: 'not-needed',
  after: 'Nothing more.',
};
const box = (label: string, text: string, more?: string) => ({ label, text, ...(more === undefined ? {} : { more }) });
const steps = (...texts: string[]) => texts.map((text, at) => ({ id: `s${String(at)}`, text }));
/** The item in shape; it is one the daemon takes. */
const tidied = (over: Record<string, unknown>) => {
  const { item, said } = tidyItem({ ...GOOD, ...over });
  const parsed = ItemCreateSchema.safeParse({ item });
  expect(parsed.success ? [] : parsed.error.issues.map(issue => issue.message)).toEqual([]);
  return { item: item as Record<string, unknown>, said };
};

describe('a file of an item is put in shape', () => {
  test('one in shape comes back as it is, with nothing said, and the file itself is never changed', () => {
    expect(tidyItem(GOOD)).toEqual({ item: GOOD, said: [] });
    const odd = Object.freeze({ ...GOOD, need: 'Look at it.', overview: Object.freeze([]) });
    tidyItem(odd);
    expect(odd).toMatchObject({ need: 'Look at it.', overview: [] });
  });

  test('the parts of before stand in the text, in their order, before what the person does', () => {
    const { item, said } = tidied({ need: 'Say yes.', about: 'The old one fell.', where: 'It is bare wood.' });
    expect(item.now).toBe('The gate stands.\n\nThe old one fell.\n\nIt is bare wood.\n\nSay yes.\n\nPress Got it.');
    expect(said).toEqual([expect.stringContaining('about, where, need: these words stand in `now`')]);
    expect(tidied({ now: undefined, about: 'The old one fell.', need: 'Say yes.' }).item.now).toBe(
      'The old one fell.\n\nSay yes.',
    );
    expect(tidied({ about: null, idea: 'not-needed' }).item.now).toBe(GOOD.now);
  });

  test.each([
    ['a fourth one', [box('A', '1'), box('B', '2'), box('C', '3'), box('D', 'The fourth.')], 3, '**D:** The fourth.'],
    ['a second of one name', [box('Now', '1'), box('now', 'The second.')], 1, '**now:** The second.'],
    ['a long name', [box('n'.repeat(25), 'Short.')], 0, `**${'n'.repeat(25)}:** Short.`],
    ['a long line', [box('Now', 'x'.repeat(241))], 0, `**Now:** ${'x'.repeat(241)}`],
    ['two lines', [box('Now', 'One.\nTwo.', 'And more.')], 0, '**Now:**\n\nOne.\nTwo.\n\nAnd more.'],
    ['the words of a person', [box('You said', '> make it nice')], 0, '**You said:**\n\n> make it nice'],
  ])('a box that does not fit over the tabs stands in the text: %s', (_name, overview, kept, words) => {
    const { item, said } = tidied({ overview });
    expect((item.overview as unknown[] | undefined)?.length ?? 0).toBe(kept);
    expect(item.now).toBe(`The gate stands.\n\n${words}\n\nPress Got it.`);
    expect(said).toEqual([expect.stringContaining('of overview stands in `now`')]);
  });

  test.each([
    ['a part of before as a list', { context: ['The first.', 'The second.'] }, '- The first.\n- The second.'],
    ['a part of before as a number', { where: 42 }, '42'],
    [
      'a box with a list in `more`',
      { overview: [{ label: 'Said', text: '> Fine', more: ['One.', 'Two.'] }] },
      '**Said:**\n\n> Fine\n\n- One.\n- Two.',
    ],
    [
      'a pick whose reason is a list',
      { recommended: 'Green', why: ['It is calm.', 'It is cheap.'] },
      'My pick: Green. - It is calm.\n- It is cheap.',
    ],
  ])('a list or a number is written out as text: %s', (_name, over, words) => {
    const { item, said } = tidied(over);
    expect(item.now).toBe(`The gate stands.\n\n${words}\n\nPress Got it.`);
    expect(said).toHaveLength(1);
  });

  test('a box with a number, or a list in `more`, that fits stays over the tabs as text', () => {
    const { item, said } = tidied({
      overview: [
        { label: 2027, text: 4711 },
        { label: 'Said', text: 'Fine.', more: ['One.'] },
      ],
    });
    expect(item.overview).toEqual([
      { label: '2027', text: '4711' },
      { label: 'Said', text: 'Fine.', more: 'One.' },
    ]);
    expect([item.now, said]).toEqual([GOOD.now, []]);
  });

  test.each([
    ['a part of before that is a map', { need: { text: 'Say yes.' } }, 'need'],
    ['a list that holds a map', { context: ['One.', { a: 'Two.' }] }, 'context'],
    [
      'a box that would move and has a part nobody knows',
      { overview: [{ label: 'n'.repeat(25), text: 'Fine.', detail: 'Kept.' }] },
      'overview',
    ],
    ['a pick that is a map, on a Got it', { why: { a: 'It is calm.' } }, 'why'],
    [
      'words to move while the first text is a map',
      { now: { a: 'The gate stands.' }, about: 'The old one fell.' },
      'about',
    ],
  ])('what is no text stays where it was, nothing is said of it, and the check names it: %s', (_name, over, part) => {
    const { item, said } = tidyItem({ ...GOOD, ...over });
    expect([item[part], said]).toEqual([(over as Record<string, unknown>)[part], []]);
    const parsed = ItemCreateSchema.safeParse({ item });
    expect(JSON.stringify(parsed.success ? 'taken' : parsed.error.issues)).toContain(part);
  });

  test('nothing over the tabs, no tabs and nothing after are said in the words the page reads', () => {
    for (const none of [null, [], 'not-needed']) {
      const { item, said } = tidied({ overview: none, tabs: none, after: none === null ? null : 'not-needed' });
      expect(item).toMatchObject({ tabs: 'not-needed', after: 'Nothing follows.' });
      expect(['overview' in item, said]).toEqual([false, []]);
    }
  });

  test('two equal steps are told apart by a number, also where a number stands already', () => {
    const { item, said } = tidied({ type: 'todo', steps: steps('Paint', 'Paint', 'Paint (2)', 'Dry') });
    const texts = (item.steps as { text: string }[]).map(step => step.text);
    expect(new Set(texts).size).toBe(4);
    expect([texts[0], texts[1], texts[3]]).toEqual(['Paint', 'Paint (2)', 'Dry']);
    expect(said).toHaveLength(1);
    const long = 'p'.repeat(120);
    const cut = tidied({ type: 'todo', steps: steps(long, long) }).item.steps as { text: string }[];
    expect(cut.map(step => step.text.length)).toEqual([120, 120]);
    const ids = tidied({
      type: 'todo',
      steps: [
        { id: 'a', text: 'One' },
        { id: 'a', text: 'Two' },
      ],
    }).item.steps;
    expect(ids).toEqual([
      { id: 'a', text: 'One' },
      { id: 'a-2', text: 'Two' },
    ]);
  });

  test('a long form with nothing to fill in is a Got it with its sections as tabs', () => {
    const { item, said } = tidied({
      type: 'long-form',
      tabs: [{ id: 'plan', title: 'Plan', body: 'Sow.' }],
      sections: [{ id: 'the_beds', title: 'The beds', body: 'Two of them.' }],
    });
    expect(item).toMatchObject({
      type: 'got-it',
      tabs: [
        { id: 'plan', title: 'Plan', body: 'Sow.' },
        { id: 'the-beds', title: 'The beds', body: 'Two of them.' },
      ],
    });
    expect(['sections' in item, said.length]).toEqual([false, 1]);
  });

  test.each([
    ['fields', { id: 'f', type: 'text', label: 'How many?' }],
    ['question', 'How many?'],
    ['field', null],
  ])(
    'a long form with a section that holds more than a page is left as it is, and the check names it: %s',
    (key, value) => {
      const written = {
        ...GOOD,
        type: 'long-form',
        sections: [{ id: 'beds', title: 'The beds', body: 'Two of them.', [key]: value }],
      };
      const { item, said } = tidyItem(written);
      expect([item.type, item.sections, said]).toEqual(['long-form', written.sections, []]);
      expect(ItemCreateSchema.safeParse({ item }).success).toBe(false);
    },
  );

  test('a pick on what is no choice stands in the text; on a choice it stays, and an empty one is left out', () => {
    const { item, said } = tidied({ recommended: 'Green', why: 'It is calm.' });
    expect(item.now).toBe('The gate stands.\n\nMy pick: Green. It is calm.\n\nPress Got it.');
    expect(['recommended' in item, 'why' in item, said.length]).toEqual([false, false, 1]);
    const choice = { type: 'choice', options: [{ label: 'Green' }, { label: 'Grey' }] };
    expect(tidied({ ...choice, recommended: 'Green', why: 'It is calm.' })).toMatchObject({
      item: { recommended: 'Green', why: 'It is calm.' },
      said: [],
    });
    const bare = tidied({ ...choice, recommended: null, why: '' });
    expect(['recommended' in bare.item, 'why' in bare.item, bare.said]).toEqual([false, false, []]);
  });

  test('what is no item, and an item that is wrong in earnest, go on as they are to the check that names the fault', () => {
    for (const body of [undefined, 'x', [], { agenda: {} }, { item: 'x' }])
      expect(tidyBody(body)).toEqual({ body, said: [] });
    for (const over of [{ now: '' }, { title: '' }, { overview: 'a gate' }, { type: 'todo' }, { now: 3 }])
      expect(ItemCreateSchema.safeParse(tidyBody({ item: { ...GOOD, ...over } }).body).success).toBe(false);
  });
});
