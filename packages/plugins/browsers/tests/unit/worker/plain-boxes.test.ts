import { describe, expect, it } from 'bun:test';
import {
  holdsFigures,
  isCardNumber,
  isCodeIn,
  type PageElements,
  plainBoxOf,
} from '../../../daemon/worker/capture/plain-boxes.ts';

describe('a number built like the number of a card', () => {
  it('is known by its first figures, its length and its last figure, however it is grouped', () => {
    // The numbers the card schemes and the payment services print for tests.
    for (const number of [
      '4111111111111111',
      '4111 1111 1111 1111',
      '4242-4242-4242-4242',
      '5555 5555 5555 4444',
      '2223003122003222',
      '3782 822463 10005',
      '6011111111111117',
      '3056 9309 0259 04',
      '36227206271667',
      '3566002020360505',
      '6200000000000005',
    ])
      expect([number, isCardNumber(number)]).toEqual([number, true]);
  });

  it('is not an order number, a phone number or half of one', () => {
    for (const other of [
      '',
      '4111 1111 1111 1112',
      '4111 1111 1111 111',
      '114-3941689-8772232',
      '1111 1111 1111 1117',
      '+49 151 2345 6789',
      '4155550132',
      '447911123456',
      '490154203237518',
      'order 4111111111111111',
      '4111111111111111 and more',
      '2026-12-29',
    ])
      expect([other, isCardNumber(other)]).toEqual([other, false]);
  });

  it('goes on being one while it is corrected', () => {
    expect(['4111 1111 1111 111', '4', '', 'a word'].map(holdsFigures)).toEqual([true, true, false, false]);
  });
});

describe('figures in a box that is called a code', () => {
  it('are a code by the name, the id or the label of the box', () => {
    for (const box of [
      { name: 'verification_code' },
      { id: 'otp' },
      { label: 'Security code' },
      { name: 'card[cvc]' },
      { id: 'CVV2' },
    ])
      expect([box, isCodeIn('482 913', () => box)]).toEqual([box, true]);
  });

  it('are none in another box, and no words, a longer or a shorter number are', () => {
    for (const box of [{}, { name: 'order_number' }, { label: 'Phone' }, { label: 'ZIP code' }, { name: 'promo-code' }])
      expect([box, isCodeIn('482913', () => box)]).toEqual([box, false]);
    for (const value of ['', '12', '4155550132', 'function', 'A-482913'])
      expect([value, isCodeIn(value, () => ({ name: 'code' }))]).toEqual([value, false]);
  });
});

describe('what a page calls a box', () => {
  /** Each element: its tag, the one it stands in, its attributes, and its words. */
  const page = (...all: [tag: string, parent: number, attributes?: Record<string, string>, text?: string][]) =>
    ({
      count: all.length,
      parent: at => all[at]?.[1],
      tag: at => all[at]?.[0] ?? '',
      text: at => all[at]?.[3] ?? '',
      attributes: at => new Map(Object.entries(all[at]?.[2] ?? {})),
    }) satisfies PageElements;

  it('is its own words and those of its labels, and of no other', () => {
    const around = page(['FORM', -1], ['LABEL', 0], ['#text', 1, {}, 'Your code'], ['INPUT', 1, { name: 'n' }]);
    expect(plainBoxOf(around, 3)).toEqual({ name: 'n', id: undefined, label: 'Your code' });
    const named = page(
      ['BODY', -1],
      ['label', 0, { for: 'a' }],
      ['#text', 1, {}, 'First'],
      ['LABEL', 0, { for: 'b' }],
      ['#text', 3, {}, 'Other'],
      ['P', 0, { id: 'hint' }],
      ['#text', 5, {}, 'Hint'],
      ['INPUT', 0, { id: 'a', 'aria-labelledby': 'x hint', 'aria-label': 'Aria', placeholder: '000', title: 'T' }],
    );
    expect(plainBoxOf(named, 7)).toEqual({ name: undefined, id: 'a', label: 'Aria 000 T First Hint' });
  });
});
