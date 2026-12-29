import { describe, expect, test } from 'bun:test';
import {
  fieldPlaces,
  goalWords,
  InputRiskSchema,
  insideWords,
  type PageFacts,
  type PageFieldFacts,
  placeWarnings,
  placeWords,
} from '../../../contract/index.ts';

const field = (fieldId: string, frameOrigin: string): PageFieldFacts => ({
  fieldId,
  frameOrigin,
  frameId: 'f',
  backendNodeId: 1,
  field: { tag: 'input', type: 'password' },
  box: { x: 0, y: 0, w: 1, h: 1 },
  visible: true,
});
const page = (origin: string, frameOrigin = origin, secure = true): PageFacts => ({
  kind: 'page',
  pageId: 'p',
  origin,
  secure,
  navigationId: 'n',
  fields: [field('a', frameOrigin)],
});
const SHOP = 'https://shop.example';
const words = (facts: PageFacts): string => fieldPlaces(facts, ['a']).map(placeWords).join(' + ');
const ways = (facts: PageFacts) => fieldPlaces(facts, ['a']).map(place => place.way);

describe('where a field of a page is', () => {
  test('a field of the page itself is on the page, and nothing is warned of', () => {
    expect(words(page(SHOP))).toBe('shop.example');
    expect(placeWarnings(page(SHOP), ['a'])).toEqual([]);
    expect(insideWords({ site: 'shop.example' })).toBeUndefined();
  });

  test('a frame of another site comes first, the page around it second', () => {
    const facts = page(SHOP, 'https://pay.example:8443');
    expect(words(facts)).toBe('pay.example:8443, in a frame inside the page shop.example');
    expect(placeWarnings(facts, ['a'])).toEqual([
      { level: 'amber', reason: 'This value goes to pay.example:8443, not to the page shop.example around it.' },
    ]);
  });

  test('a frame without an address says so and names nobody', () => {
    const facts = page(SHOP, 'null');
    expect(words(facts)).toBe('a frame that does not say its site, inside the page shop.example');
    expect(goalWords(fieldPlaces(facts, ['a']))).toBe(`a field in ${words(facts)}`);
    expect(ways(facts)).toEqual([undefined]);
    expect(placeWarnings(facts, ['a'])[0]?.reason).toBe(
      'This value goes into a frame that does not say its site, inside the page shop.example. Ferretry cannot say who gets it.',
    );
  });

  test('a page without an address is not called by one either', () => {
    expect(words(page('null'))).toBe('a page that does not say its site');
    expect(words(page('null', 'https://pay.example'))).toBe(
      'pay.example, in a frame inside the page that does not say its site',
    );
  });

  test('the same host over another protocol is another site: both are named whole', () => {
    expect(words(page('http://shop.example', SHOP, false))).toBe(
      'https://shop.example, in a frame inside the page http://shop.example',
    );
  });

  test('https, this very computer without it, and a network without it are three things', () => {
    expect(ways(page(SHOP))).toEqual(['https']);
    for (const own of ['http://127.0.0.1:7571', 'http://localhost:3000', 'http://[::1]:3000'])
      expect(ways(page(own))).toEqual(['here']);
    expect(ways(page('https://localhost:3000'))).toEqual(['https']);
    expect(ways(page('http://shop.example', undefined, false))).toEqual(['open']);
    // Not better than the browser said of the page, and a frame by its own address.
    expect(ways(page(SHOP, SHOP, false))).toEqual(['open']);
    expect(ways(page('http://127.0.0.1:7571', 'http://pay.example'))).toEqual(['open']);
    expect(placeWarnings(page('http://127.0.0.1:7571', 'http://pay.example'), ['a'])[0]?.reason).toEndWith(
      ' It is not https, so the value crosses the network unencrypted.',
    );
  });

  test('each place once; a field the browser did not find counts as the page’s', () => {
    const facts = { ...page(SHOP), fields: [field('a', SHOP), field('b', 'https://pay.example'), field('c', SHOP)] };
    expect(fieldPlaces(facts, ['a', 'b', 'c']).map(placeWords)).toEqual([
      'shop.example',
      'pay.example, in a frame inside the page shop.example',
    ]);
    expect(fieldPlaces(facts, ['z']).map(placeWords)).toEqual(['shop.example']);
    expect(fieldPlaces(facts, []).map(placeWords)).toEqual(['shop.example']);
  });

  test('a warning of the longest hosts still fits what a card can read, and keeps their ends', () => {
    const long = (end: string): string => `${'a-long-name.'.repeat(19)}${end}`;
    for (const frame of [`http://${long('pay.example')}`, 'null']) {
      const [warning] = placeWarnings(page(`https://${long('shop.example')}`, frame), ['a']);
      expect(InputRiskSchema.safeParse(warning).success).toBe(true);
      expect(warning?.reason).toContain('shop.example');
      if (frame !== 'null') expect(warning?.reason).toContain('pay.example, not to');
    }
  });
});
