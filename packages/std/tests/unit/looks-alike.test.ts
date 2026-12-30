import { describe, expect, test } from 'bun:test';
import { ALIKE_SCORE, type AlikeText, aboutOf, alikeTo, namesOf, stemOf, wordsOf } from '../../src/looks-alike.ts';

type Pair = readonly [title: string, ask: string, otherTitle: string, otherAsk: string];

/** The same thing in other words. The score was chosen on these and on {@link DIFFERENT}; the ones it misses are named. */
const SAME: readonly Pair[] = [
  [
    'New wood for the garden fence',
    'The old boards are rotten, so we need new ones.',
    'Garden fence posts',
    'Which wood do we buy for the posts?',
  ],
  [
    'Paint colour for the shed',
    'The shed needs a coat before winter.',
    'Which colour should the shed get?',
    'Green or brown, both are in the shop.',
  ],
  ['Kitchen tap is leaking', 'It drips all night.', 'Fix the leaking tap in the kitchen', 'A new washer costs little.'],
  [
    'Choose tomato seeds',
    'The seeds must be ordered this week.',
    'Order seeds for the tomato bed',
    'Three kinds are on offer.',
  ],
  [
    'Roof gutters blocked with leaves',
    'Water runs down the wall.',
    'Cleaning the gutters',
    'Leaves sit in the roof gutters.',
  ],
  [
    'Watering plan for the summer',
    'Nobody is home in July to water the beds.',
    'Who waters the garden beds in July?',
    'We are away for three weeks.',
  ],
  [
    'Broken window in the cellar',
    'The glass has a crack.',
    'Replace the cracked cellar window',
    'A glazier can come on Friday.',
  ],
  ['Pruning the apple trees', 'They grew too tall.', 'When do we prune the apple tree?', 'Winter is best.'],
  ['Heating makes noise at night', 'The radiators knock.', 'Noisy radiators', 'The heating knocks at night.'],
  [
    'Lights for the front path',
    'It is dark by the path.',
    'Path lighting',
    'Solar lamps or a cable for the front path?',
  ],
  [
    'Compost heap smells',
    'Neighbours complained.',
    'The compost is too wet',
    'The heap smells, so I want to add straw.',
  ],
  ['Sell the old mower', 'It stands unused.', 'What to do with the lawn mower nobody uses', 'Sell it or give it away?'],
  [
    'Mould in the bathroom',
    'Black spots on the wall by the shower.',
    'Bathroom fan',
    'The fan is weak and mould grows on the wall.',
  ],
  [
    'Slugs eat the lettuce',
    'Half of it is gone.',
    'Protecting the lettuces from slugs',
    'A copper band or beer traps?',
  ],
  ['Loft insulation', 'The loft loses heat.', 'Warmer attic', 'Wool under the roof would cut the bill.'],
];

/** Two things that share a subject and are not one. */
const DIFFERENT: readonly Pair[] = [
  ['Paint the front door', 'The paint peels.', 'Paint the back door', 'It was never painted.'],
  ['Water the tomato beds', 'They are dry by noon.', 'Build raised beds for the tomatoes', 'The soil is poor.'],
  [
    'New wood for the garden fence',
    'The old boards are rotten.',
    'Wood for the stove',
    'Two cubic metres for the winter.',
  ],
  ['Kitchen tap is leaking', 'It drips all night.', 'Kitchen floor tiles', 'Two tiles are loose.'],
  [
    'Choose tomato seeds',
    'The seeds must be ordered this week.',
    'Where do the tomato plants go?',
    'The south wall is warmest.',
  ],
  ['Clean the gutters', 'Leaves sit in them.', 'Clean the windows', 'Rain left marks on them.'],
  ['Repair the greenhouse roof', 'One pane fell out.', 'Heating for the greenhouse', 'Frost comes in November.'],
  ['Gravel for the front path', 'The path is muddy.', 'Lights for the front path', 'It is dark by the path.'],
  ['Sell the old mower', 'It stands unused.', 'Buy a snow blower', 'The drive is long.'],
  [
    'Cut the hedge on the street side',
    'It hangs over the pavement.',
    'Plant a new hedge by the pond',
    'The pond is in full view.',
  ],
  ['Broken window in the cellar', 'The glass has a crack.', 'Damp in the cellar', 'The wall is wet after rain.'],
  ['Move the rain barrel', 'It blocks the gate.', 'Empty the pond', 'The pump needs a repair.'],
  ['Prune the apple trees', 'They grew too tall.', 'Who takes the apples?', 'We have forty kilos of them.'],
  [
    'Electric cable for the shed',
    'There is no light in it.',
    'Paint colour for the shed',
    'It needs a coat before winter.',
  ],
  ['Curtains for the bedroom', 'The sun wakes us at five.', 'A lamp for the bedroom', 'The old one flickers.'],
];

/** Written after the score was chosen, and never used to choose it. */
const FRESH_SAME: readonly Pair[] = [
  ['Garage door sticks', 'It stops half way.', 'Oil the garage door', 'It sticks when it is cold.'],
  ['Bird box on the oak', 'The tits need a home by March.', 'Hanging a bird box', 'The oak faces east.'],
  ['Wasps under the roof tiles', 'There is a nest.', 'Remove the wasp nest', 'It hangs under the tiles.'],
  ['Which carpet for the stairs?', 'The old one is worn.', 'New stair carpet', 'Wool or sisal?'],
  ['Chimney sweep appointment', 'It is due before October.', 'Sweeping the chimney', 'He can come in September.'],
];
const FRESH_DIFFERENT: readonly Pair[] = [
  ['Garage door sticks', 'It stops half way.', 'Shelves for the garage', 'The boxes stand on the floor.'],
  ['Bird box on the oak', 'The tits need a home.', 'Saw off the dead branch of the oak', 'It hangs over the bench.'],
  ['Which carpet for the stairs?', 'The old one is worn.', 'Stair rail is loose', 'Two screws are gone.'],
  ['Order firewood', 'The pile is low.', 'Order a new doormat', 'The old one is torn.'],
  ['Sand for the sandpit', 'The children want to play.', 'A cover for the sandpit', 'Cats use it at night.'],
];

/** Two notes and two questions that share nothing but how a title says that it is one. */
const ONLY_WORDS_OF_FORM: readonly Pair[] = [
  ['Plain note about the hat colour', 'It is green.', 'Plain note about the ladder height', 'It is three metres.'],
  ['Question about the hedge', 'How tall may it be?', 'Question about the pond', 'How deep may it be?'],
];

const alikeScore = (one: AlikeText, other: AlikeText): number => alikeTo(one)(other);
const looksAlike = (one: AlikeText, other: AlikeText): boolean => alikeScore(one, other) >= ALIKE_SCORE;
const scored = ([title, ask, otherTitle, otherAsk]: Pair): number =>
  alikeScore({ title, ask }, { title: otherTitle, ask: otherAsk });
const told = (pairs: readonly Pair[]): readonly string[] =>
  pairs.filter(pair => scored(pair) >= ALIKE_SCORE).map(pair => pair[0]);

describe('looks alike: the table the score rests on', () => {
  test('thirteen of fifteen same things are told; the two missed share no two words', () => {
    const missed = SAME.map(pair => pair[0]).filter(title => !told(SAME).includes(title));
    expect(missed).toEqual(['Heating makes noise at night', 'Loft insulation']);
  });

  test('at most one of five different things is told for nothing: two of fifteen, one word of three apart', () => {
    expect(told(DIFFERENT)).toEqual(['Paint the front door', 'Gravel for the front path']);
    expect(told(DIFFERENT).length / DIFFERENT.length).toBeLessThanOrEqual(1 / 5);
  });

  test('ten pairs the score was not chosen on', () => {
    expect(told(FRESH_SAME)).toEqual(FRESH_SAME.map(pair => pair[0]));
    expect(told(FRESH_DIFFERENT)).toEqual([]);
  });

  test('a note about one thing and a note about another are two things', () => {
    expect(told(ONLY_WORDS_OF_FORM)).toEqual([]);
    expect(aboutOf('A note about the ladder')).toEqual(['ladder']);
  });

  test('it does not matter which of the two is the new one', () => {
    for (const [title, ask, otherTitle, otherAsk] of [...SAME, ...DIFFERENT])
      expect(scored([otherTitle, otherAsk, title, ask])).toBe(scored([title, ask, otherTitle, otherAsk]));
  });
});

describe('looks alike: what is compared', () => {
  test('every form of a word is one word', () => {
    for (const forms of [
      ['fence', 'fences', 'fencing', 'fenced'],
      ['cut', 'cuts', 'cutting'],
      ['berry', 'berries'],
      ['tidy', 'tidied', 'tidies'],
      ['fill', 'fills', 'filling', 'filled'],
      ['brush', 'brushes', 'brushing'],
      ['paint', 'paints', 'painting', 'painted'],
    ])
      expect([...new Set(forms.map(stemOf))]).toHaveLength(1);
  });

  test('a word that only ends like one of those stays whole', () => {
    expect(['seed', 'shed', 'bring', 'glass', 'gas', 'red', 'bus'].map(stemOf)).toEqual([
      'seed',
      'shed',
      'bring',
      'glass',
      'gas',
      'red',
      'bus',
    ]);
  });

  test('what somebody does with a thing is not what it is about', () => {
    expect(aboutOf('Please approve the new plan for the old sheds')).toEqual(['shed']);
    expect(looksAlike({ title: 'Approve it?', ask: 'x' }, { title: 'Approve it?', ask: 'x' })).toBe(false);
    expect(looksAlike({ title: 'The shed', ask: '' }, { title: 'Approve it?', ask: 'the shed' })).toBe(false);
  });

  test('one word in common is a subject; the very same one word is the same thing', () => {
    expect(looksAlike({ title: 'The hedge', ask: '' }, { title: 'Hedge height', ask: '' })).toBe(false);
    expect(looksAlike({ title: 'The hedge', ask: '' }, { title: 'Check the hedges', ask: '' })).toBe(true);
    expect(looksAlike({ title: 'Big hedge', ask: '' }, { title: 'Small hedge', ask: '' })).toBe(false);
    expect(looksAlike({ title: 'Approve the hedge', ask: '' }, { title: 'Review the hedge', ask: '' })).toBe(false);
  });

  test('two that name other numbers are two things, whatever words they share', () => {
    const row = (title: string) => ({ title, ask: '' });
    expect(looksAlike(row('Merge pull request 51'), row('Merge pull request 52'))).toBe(false);
    expect(looksAlike(row('Merge pull request 51'), row('Merging pull request 51'))).toBe(true);
    expect(looksAlike(row('Water bed 3 again'), row('Watering the bed'))).toBe(true);
  });

  test('the same way of speaking in two asks says nothing', () => {
    const ask = 'I found three ways and the first one is the cheapest, shall I go on with it?';
    expect(alikeScore({ title: 'Garden gate', ask }, { title: 'Cellar lamp', ask })).toBe(0);
  });

  test('only the start of an ask is read', () => {
    const far = `${'a word '.repeat(50)} gate hinge`;
    expect(alikeScore({ title: 'Gate hinge', ask: '' }, { title: 'Oil can', ask: far })).toBe(0);
  });

  test('ids, numbers and quoted code are no words, and are what a title names', () => {
    expect(wordsOf('Look at `fence.ts` for ^A12 and &F3 in 2026')).toEqual(['look']);
    expect(namesOf('Release `gate` 4.1.2')).toEqual(['`gate`', '4.1.2']);
  });
});
