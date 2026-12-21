import { describe, expect, test } from 'bun:test';
import { nextPage, nextPagePath } from '../../daemon/adapters/github/link.ts';

const P2 = 'https://api.github.com/repos/o/r/items?page=2';
const NEXT = { kind: 'next', path: '/repos/o/r/items?page=2' } as const;
const BAD = { kind: 'bad' } as const;
const NONE = { kind: 'none' } as const;

describe('nextPage: a Link header read per RFC 8288', () => {
  test('finds the next link however the relation is spelled', () => {
    for (const link of [
      `<${P2}>; rel="next"`,
      `<${P2}>; rel=next`,
      `<${P2}>; rel = "next"`,
      `<${P2}>; rel =next`,
      `<${P2}>;rel="next"`,
      `<${P2}> ;\trel\t=\t"next"`,
      `<${P2}>; REL="NEXT"`,
      `<${P2}>; rel="prev next"`,
      `<${P2}>; rel="last   next"`,
      `<${P2}>; title="x, y"; rel="next"`,
      `<${P2}>; title="a \\"quoted\\" word"; rel="next"`,
      `<${P2}>; hreflang; rel="next"`,
      `<${P2}>; rel="next"; rel="prev"`,
      `<https://api.github.com/x?page=1>; rel="prev", <${P2}>; rel="next", <https://api.github.com/x?page=9>; rel="last"`,
      `, <${P2}>; rel="next",,`,
    ])
      expect({ link, page: nextPage(link) }).toEqual({ link, page: NEXT });
  });

  test('a comma inside the target does not split the link', () => {
    expect(nextPage('<https://api.github.com/x,y?page=2>; rel="next"')).toEqual({ kind: 'next', path: '/x,y?page=2' });
  });

  test('says none for no header, an empty one, or links with no next relation', () => {
    for (const link of [
      undefined,
      '',
      '   ',
      ',',
      `<${P2}>; rel="prev"`,
      `<${P2}>; rel="nextish"`,
      `<${P2}>; rel="prev"; rel="next"`,
    ])
      expect({ link, page: nextPage(link) }).toEqual({ link, page: NONE });
  });

  test('is bad for a header it cannot fully parse, whatever else it says', () => {
    for (const link of [
      'garbage',
      `${P2}; rel="next"`,
      `<${P2}; rel="next"`,
      `<${P2}> rel="next"`,
      `<${P2}>; rel="next`,
      `<${P2}>; rel="next\\`,
      `<${P2}>; rel=`,
      `<${P2}>; rel = `,
      `<${P2}>; ; rel="next"`,
      `<${P2}>; =next`,
      `<${P2}>; rel="next" junk`,
      `<${P2}>; rel="next", nonsense`,
      `<${P2}>; rel="prev", <${P2}`,
      `<${P2}>; rel="next",<`,
      `<${P2}>; title=(x); rel="next"`,
    ])
      expect({ link, page: nextPage(link) }).toEqual({ link, page: BAD });
  });

  test('is bad for a link-value that is not whole: no rel (or an empty one) or an invalid URI reference, even beside a good next link', () => {
    for (const link of [
      `<${P2}>`,
      `<${P2}>; title="next"`,
      `<${P2}>; rel=""`,
      `<${P2}>; rel`,
      `<${P2}>; rel=" "`,
      `<${P2}>; rel="next", <https://api.github.com/x?page=1>`,
      `<https://api.github.com/x?page=1>; title="a", <${P2}>; rel="next"`,
      `<${P2}>; rel="next", <https://api.github.com/x?page=1>; rel`,
      '<https://api.github.com/a b>; rel="prev"',
      '<https://api.github.com/a b>; rel="next"',
      '<https://api.github.com/{x}>; rel="prev"',
      '<https://api.github.com/a|b>; rel="prev"',
      '<https://api.github.com/a\\b>; rel="prev"',
      '<https://api.github.com/a"b>; rel="prev"',
      '<https://api.github.com/a\u0001b>; rel="prev"',
      '<https://api.github.com/é>; rel="prev"',
      '<https://api.github.com/a%zz>; rel="prev"',
      '<https://api.github.com/a%2>; rel="prev"',
      '<https://api.github.com/a#b#c>; rel="prev"',
      `<${P2}>; rel="next", <https://api.github.com/a b>; rel="prev"`,
    ])
      expect({ link, page: nextPage(link) }).toEqual({ link, page: BAD });
  });

  test('a valid URI reference of any other relation is fine: relative, with a fragment, escapes or sub-delims', () => {
    for (const target of [
      '/relative?page=2',
      '//api.github.com/x?page=2',
      'x',
      '',
      '?q=1',
      '#frag',
      'https://api.github.com/a%20b?x=(1)&y=2#f',
      'https://api.github.com/a,b;c=d@e:f',
    ])
      expect({ target, page: nextPage(`<${target}>; rel="prev"`) }).toEqual({ target, page: NONE });
  });

  test('is bad for a target the WHATWG URL parser, the request origin or a lossless round trip rejects (RFC 3986 §3.2.2), beside any relation', () => {
    for (const target of [
      'https://api.github.com/x[bad]?page=2',
      'https://[invalid]/x?page=2',
      'https://api.github.com/x?y=[2]',
      'https://api.github.com/x#[f]',
      'https://[::1]/x?page=2',
      '//[invalid]/x',
      'https://evil.example/x?page=2',
      'http://api.github.com/x?page=2',
      '//evil.example/x',
      'https://user:pw@api.github.com/x',
      'https://api.github.com:8443/x',
      'https://api.github.com:443/x',
      'https://api.github.com:99999/x',
      'https://API.GITHUB.COM/x',
      'https://api.github.com/a/../b',
      'https://api.github.com',
      'mailto:a@b.example',
      'a:b',
    ])
      for (const rel of ['prev', 'next'])
        expect({ target, rel, page: nextPage(`<${target}>; rel="${rel}"`) }).toEqual({ target, rel, page: BAD });
  });

  test('is bad for a rel that is no relation type: RFC 8288 §3.3 reg-rel-type or an absolute URI', () => {
    for (const rel of ['?', '1next', '-next', 'ne xt?', 'next!', '.', 'ne_xt', 'https://[bad]/rel', '/relative'])
      expect({ rel, page: nextPage(`<${P2}>; rel="${rel}"`) }).toEqual({ rel, page: BAD });
    expect(nextPage(`<${P2}>; rel=?`)).toEqual(BAD);
    expect(nextPage(`<${P2}>; rel="next ?"`)).toEqual(BAD);
    expect(nextPage(`<${P2}>; rel="?"; rel="next"`)).toEqual(BAD);
  });

  test('a registered relation type, an extension one and an absolute URI relation are fine', () => {
    for (const rel of ['prev', 'first', 'last', 'ne.x-t2', 'https://example.com/rels/x', 'urn:x:y'])
      expect({ rel, page: nextPage(`<${P2}>; rel="${rel}"`) }).toEqual({ rel, page: NONE });
  });

  test('is bad for two next links, and for a next link it cannot follow', () => {
    expect(nextPage(`<${P2}>; rel="next", <${P2}&x=1>; rel="next"`)).toEqual(BAD);
    for (const target of [
      '/relative?page=2',
      'https://evil.example/x?page=2',
      'http://api.github.com/x?page=2',
      'https://user:pw@api.github.com/x',
      'https://api.github.com:8443/x',
      'not a url',
      '',
    ])
      expect({ target, page: nextPage(`<${target}>; rel="next"`) }).toEqual({ target, page: BAD });
    // The same targets under another relation are not followed and not feared
    expect(nextPage('</relative?page=2>; rel="prev"')).toEqual(NONE);
  });

  test('nextPagePath is the path to follow, or nothing', () => {
    expect(nextPagePath(`<${P2}>; rel = "next"`)).toBe('/repos/o/r/items?page=2');
    expect(nextPagePath(`<${P2}>; rel="prev"`)).toBeUndefined();
    expect(nextPagePath('garbage')).toBeUndefined();
    expect(nextPagePath(undefined)).toBeUndefined();
  });
});
