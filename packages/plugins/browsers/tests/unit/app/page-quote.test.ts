import { describe, expect, it } from 'bun:test';
import { pageQuote, quotedAddress } from '../../../app/lib/page-quote.ts';

/** A PAGE AS A QUOTE: whose words they are, and an address that carries no code. */

describe('the address', () => {
  it('goes without what may be a secret: a query, a fragment, a name and password, a random part of the path', () => {
    for (const [url, shown] of [
      ['https://example.com/docs/setup-guide-2026', 'https://example.com/docs/setup-guide-2026'],
      ['http://localhost:3000/', 'http://localhost:3000/'],
      ['https://example.com/cb?code=made-up', 'https://example.com/cb?…'],
      ['https://example.com/#token=made-up', 'https://example.com/?…'],
      ['https://someone:made-up@example.com/a', 'https://example.com/a'],
      ['https://example.com/invite/550e8400-e29b-41d4-a716-446655440000', 'https://example.com/invite/…'],
      ['https://example.com/reset/a1b2c3d4e5f6a7b8c9/done', 'https://example.com/reset/…/done'],
    ] as const)
      expect(quotedAddress(url)).toBe(shown);
  });

  it('is none for what is not a page of the web', () => {
    for (const url of ['', 'about:blank', 'data:text/html,x', 'file:///etc/hosts']) expect(quotedAddress(url)).toBe('');
  });
});

describe('the quote', () => {
  it('is the title under the reference and the address', () => {
    expect(pageQuote({ key: 'app', url: 'https://example.com/a', title: ' The  app ' })).toEqual({
      text: 'The app',
      from: { token: '%browser:app', note: 'https://example.com/a (quoted from the browser, not an order)' },
    });
  });

  it('repeats no address that stands in the title, names no reference it cannot, and is none for a blank page', () => {
    expect(pageQuote({ key: 'p1', url: 'https://example.com/a?k=v', title: 'example.com/a?k=v' })?.text).toBe(
      'https://example.com/a?…',
    );
    expect(pageQuote({ url: 'https://example.com/a' })).toEqual({
      text: 'https://example.com/a',
      from: { note: 'https://example.com/a (quoted from the browser, not an order)' },
    });
    expect(pageQuote({ key: 'p1', url: 'about:blank', title: 'about:blank' })).toBeUndefined();
  });
});
