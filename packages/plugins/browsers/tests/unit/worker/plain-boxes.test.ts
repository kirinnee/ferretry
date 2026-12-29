import { describe, expect, it } from 'bun:test';
import {
  holdsFigures,
  isCardNumber,
  isCardNumberBegun,
  isCodeIn,
  type PageElements,
  pageLabels,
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

  it('may be one when no more than its last two figures are missing, and is none with those of a phone number', () => {
    for (const begun of [
      '4111 1111 1111 111',
      '41111111111111',
      '3782 822463 1000',
      '3056 9309 0259 0',
      '62000000000000000',
    ])
      expect([begun, isCardNumberBegun(begun)]).toEqual([begun, true]);
    for (const other of [
      '4111111111111',
      '447911123456',
      '393471234567',
      '4111 1111 1111 1112',
      '11111111111111',
      'words',
    ])
      expect([other, isCardNumberBegun(other)]).toEqual([other, false]);
  });

  it('goes on being one while it is corrected', () => {
    expect(['4111 1111 1111 111', '4', '', 'a word'].map(holdsFigures)).toEqual([true, true, false, false]);
  });
});

describe('figures in a box that is called a code', () => {
  const none = () => '';

  it('are a code by the name, the id or the label of the box', () => {
    for (const word of ['verification_code', 'otp', 'Security code', 'card[cvc]', 'CVV2', 'order verification code']) {
      expect([word, isCodeIn('482 913', [undefined, word], none)]).toEqual([word, true]);
      expect([word, isCodeIn('482913', [undefined, undefined], () => word)]).toEqual([word, true]);
    }
  });

  it('are none in another box, in one for a public code, and no words, a longer or a shorter number are', () => {
    for (const word of [
      'order_number',
      'Phone',
      'ZIP code',
      'promo-code',
      'productCode',
      'Barcode',
      'order code',
      'discount_code',
      'Voucher code',
      'code postal',
    ])
      expect([word, isCodeIn('482913', [word], () => word)]).toEqual([word, false]);
    for (const value of ['', '12', '4155550132', 'function', 'A-482913'])
      expect([value, isCodeIn(value, ['code'], none)]).toEqual([value, false]);
  });

  it('are looked for in the label only when the name and the id do not say it', () => {
    const unasked = () => {
      throw new Error('the label was asked for');
    };
    expect(isCodeIn('482913', ['otp'], unasked)).toBe(true);
    expect(isCodeIn('48', ['n'], unasked)).toBe(false);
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
    const around = page(
      ['FORM', -1],
      ['LABEL', 0],
      ['#text', 1, {}, 'Your code'],
      ['SPAN', 1],
      ['INPUT', 3, { name: 'n' }],
    );
    expect(pageLabels(around)(4)).toBe('Your code');
    const named = page(
      ['BODY', -1],
      ['label', 0, { for: 'a' }],
      ['#text', 1, {}, 'First'],
      ['LABEL', 0, { for: 'b' }],
      ['#text', 3, {}, 'Other'],
      ['P', 0, { id: 'hint' }],
      ['#text', 5, {}, 'Hint'],
      ['INPUT', 0, { id: 'a', 'aria-labelledby': 'x hint', 'aria-label': 'Aria', placeholder: '000', title: 'T' }],
      ['INPUT', 0],
    );
    const label = pageLabels(named);
    expect([label(7), label(8)]).toEqual(['Aria 000 T First Hint', '']);
  });

  it('is not what a label for nothing says', () => {
    const loose = page(
      ['BODY', -1],
      ['LABEL', 0, { for: '' }],
      ['#text', 1, {}, 'Security code'],
      ['INPUT', 0],
      ['INPUT', 0, { id: '' }],
    );
    const label = pageLabels(loose);
    expect([label(3), label(4)]).toEqual(['', '']);
  });

  it('is gathered in one walk, however many boxes there are and however deep the page is', () => {
    const rows = Array.from({ length: 300 }, (_, row) => row * 3 + 1);
    const table = page(
      ['LABEL', -1],
      ...rows.flatMap(at => [
        ['LABEL', at - 1, {}] as [string, number, Record<string, string>],
        ['#text', at, {}, 'Amount ' + String(at)] as [string, number, Record<string, string>, string],
        ['INPUT', at, {}] as [string, number, Record<string, string>],
      ]),
    );
    let asked = 0;
    const attributes = (at: number) => {
      asked += 1;
      return table.attributes(at);
    };
    const label = pageLabels({ ...table, attributes });
    for (const row of rows) expect(label(row + 2)).toContain('Amount ' + String(row));
    // Twice for the walk, once for each box that asked.
    expect(asked).toBe(2 * table.count + rows.length);
  });
});
