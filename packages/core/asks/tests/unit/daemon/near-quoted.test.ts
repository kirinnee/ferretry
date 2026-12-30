/**
 * THE OWNER'S OWN WORDS, quoted in two items, as a sign that both are about one thing: good enough to put a list in order, and not good enough
 * to refuse a new item. The pairs are made-up shop work and were written before anything was counted.
 */
import { describe, expect, it } from 'bun:test';
import { likenessTo, type NearText, nearItems, type Quoting } from '../../../daemon/lib/near.ts';

const text = (title: string, ask: string, said = ''): Quoting => ({ title, ask, said });
const told = (one: NearText, other: NearText): boolean =>
  nearItems({ ...one, from: 'birch', card: undefined }, [{ ...other, id: 'A8', from: 'amber', card: undefined }])
    .length > 0;
const near = (one: Quoting, other: Quoting): number => Number(likenessTo(one)(other).toFixed(2));

type Words = readonly [title: string, ask: string, said: string];
/** One thing, asked in two messages. Written before anything was counted. */
const SAME: readonly (readonly [Words, Words])[] = [
  [
    [
      'Fruit delivery driver cost',
      'The shop has no delivery now.',
      'Home delivery of fruit: what would a driver cost us?',
    ],
    [
      'Driver pay for deliveries',
      'What a driver earns is open.',
      'What should we pay a driver to bring fruit to customers? Look into it.',
    ],
  ],
  [
    ['Till for shop two', 'Nothing is bought.', 'We need a card reader and a drawer in the second shop.'],
    ['Card reader and drawer', 'The second shop opens in May.', 'Find a till for shop two, with a card reader.'],
  ],
  [
    ['Opening hours in winter', 'Summer hours still hang there.', 'When do we open in winter? Seven is too early.'],
    ['Winter times on the door', 'The door shows May.', 'Change the opening times on the door for winter.'],
  ],
  [
    ['Orders by phone', 'People call and nobody writes it down.', 'What do we do with people who call to order?'],
    ['Taking calls from customers', 'The phone rings at noon.', 'Customers call to order fruit, who takes the calls?'],
  ],
  [
    ['Sour oranges', 'Three boxes came back.', 'The oranges were sour again, talk to the farm.'],
    ['Complaint to the orange farm', 'No word from them yet.', 'Tell the farm that their oranges are sour.'],
  ],
  [
    ['New sign over the door', 'The paint came off.', 'The sign looks old, get a new one made.'],
    ['Painter for the shop sign', 'Two painters are near.', 'Who can paint our sign over the door again?'],
  ],
  [
    ['Price of apples', 'They cost more since March.', 'Are our apples too expensive?'],
    [
      'Apples cheaper next door',
      'The market sells them for two.',
      'Next door sells apples cheaper, do we lower the price?',
    ],
  ],
  [
    ['Fridge that is too loud', 'It hums all day.', 'The fridge is loud, customers ask about it.'],
    ['Quiet fridge', 'The old one is eleven years old.', 'Look for a fridge that is not so loud.'],
  ],
  [
    ['Holiday plan for August', 'Two want the same week.', 'Who works in August? Make a plan.'],
    ['Who works in August', 'Nobody signed up yet.', 'I need the August plan before June.'],
  ],
  [
    ['Bags without plastic', 'We hand out 200 a day.', 'No more plastic bags from summer.'],
    ['Paper bags', 'A box costs forty.', 'Order paper bags, plastic has to go.'],
  ],
];
/** Two things of one shop, in its everyday words. Written before anything was counted. */
const OTHER: readonly (readonly [Words, Words])[] = [
  [
    [
      'Fruit list for summer',
      'The list is from winter.',
      'Put the summer fruit on the list and send me the page when it is done.',
    ],
    [
      'Photos on the fruit page',
      'The page has old photos.',
      'The fruit page looks sad. Better photos, please, and a list of who took them.',
    ],
  ],
  [
    ['Driver cost', 'The shop has no delivery now.', 'What would a driver cost us?'],
    ['Van for the driver', 'There is no van.', 'Can we rent a van, or does the driver bring one?'],
  ],
  [
    ['Price list on the door', 'It is torn.', 'Print the price list for the door again.'],
    ['Lock of the shop door', 'It sticks.', 'The lock of the door sticks, find a price for a new one.'],
  ],
  [
    ['Phone number on the page', 'The old number is there.', 'Our page shows the old phone number.'],
    ['Orders by phone', 'People call at noon.', 'Can people order by phone from the page?'],
  ],
  [
    ['Apple price', 'It went up in March.', 'What do our apples cost now, and the pears?'],
    ['Apple supplier', 'The farm closes.', 'We need a new farm for apples, ask what they cost.'],
  ],
  [
    ['Winter hours', 'Summer hours still hang there.', 'Shorter hours in winter, from November.'],
    ['Winter fruit', 'We sell summer fruit.', 'Which fruit do we sell in winter, and from what hours do we get it?'],
  ],
  [
    ['Second shop rent', 'The owner wants 900.', 'Is the rent of the second shop too high?'],
    ['Second shop sign', 'No sign yet.', 'The second shop needs a sign before we pay rent.'],
  ],
  [
    ['Bags for customers', 'We hand out 200 a day.', 'Customers want bigger bags for fruit.'],
    ['Card for customers', 'No card yet.', 'A card for customers: ten fruit bags, one free.'],
  ],
  [
    ['Oranges for juice', 'We throw 20 away.', 'Make juice of the old oranges.'],
    ['Juice machine', 'The old one leaks.', 'A juice machine that also takes oranges, what does it cost?'],
  ],
  [
    ['August staff', 'Two are away.', 'Who works in August?'],
    ['August sale', 'Nothing planned.', 'A sale in August, and who works on that day?'],
  ],
];

const REFUSED_FROM = 0.6;

describe('the owner’s words quoted in two items', () => {
  it('find four of ten things asked twice, and call two more different ones alike: too many for a refusal', () => {
    const count = (pairs: readonly (readonly [Words, Words])[], alike: (one: Quoting, other: Quoting) => boolean) =>
      pairs.filter(([one, other]) => alike(text(...one), text(...other))).length;
    const byQuotes = (one: Quoting, other: Quoting) => near(one, other) >= REFUSED_FROM;
    expect([count(SAME, told), count(OTHER, told)]).toEqual([0, 1]);
    expect([count(SAME, byQuotes), count(OTHER, byQuotes)]).toEqual([4, 3]);
  });

  it('put the same thing among the first of twenty open ones, more often than titles and boxes alone', () => {
    const open = [...SAME, ...OTHER].map(([first]) => text(...first));
    const place = (read: (one: Quoting) => Quoting) =>
      SAME.map(([, second], at) => {
        const score = likenessTo(read(text(...second)));
        const all = open
          .map((one, id) => ({ id, near: score(read(one)) }))
          .sort((a, b) => b.near - a.near || b.id - a.id);
        return all.findIndex(({ id }) => id === at) + 1;
      });
    const firstThree = (places: readonly number[]) => places.filter(each => each <= 3).length;
    console.log('PLACES with', place(one => one).join(' '), 'without', place(one => ({ ...one, said: '' })).join(' '));
    expect(firstThree(place(one => one))).toBeGreaterThan(firstThree(place(one => ({ ...one, said: '' }))));
  });

  it('say nothing when both quote one message: its three wishes are three things', () => {
    const message =
      'Look at three things: what a driver costs us, which fridge we buy, and who paints the sign over the door.';
    const three = [
      text('Driver cost', 'The shop has no delivery now.', message),
      text('New fridge', 'The old one is loud.', message),
      text('Sign over the door', 'The paint came off.', message),
      // The same message, cut by its ferret.
      text('Which fridge to buy', 'Two are on sale.', 'which fridge we buy, and what a driver costs us'),
    ] as const;
    const [driver, fridge, sign, cut] = three;
    expect([near(driver, fridge), near(driver, sign), near(fridge, sign), near(driver, cut)]).toEqual([0, 0, 0, 0]);
  });

  it('say nothing for one short question sent to two ferrets word for word: only the list shows it', () => {
    const question = 'What would a driver cost us?';
    expect(
      near(text('Driver cost', 'No delivery now.', question), text('Driver pay', 'Nobody drives yet.', question)),
    ).toBe(0);
  });

  it('never take away what titles and boxes alone say', () => {
    const all = [...SAME, ...OTHER].flat().map(words => text(...words));
    for (const one of all)
      for (const other of all)
        expect(near(one, other)).toBeGreaterThanOrEqual(near({ ...one, said: '' }, { ...other, said: '' }));
  });
});
