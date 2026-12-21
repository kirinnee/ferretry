import { describe, expect, test } from 'bun:test';
import { nextPage, nextPagePath } from '../../daemon/adapters/github/link.ts';
import { COLLIN, GENEVA, OTHER_BAD, REAL_HEADERS, REFUSED } from '../fixtures/link-headers.ts';

const BAD = { kind: 'bad' } as const;

describe('nextPage: only the Link header GitHub sends', () => {
  test('reads the next link of every shape GitHub sends', () => {
    const paths = REAL_HEADERS.map(link => nextPage(link));
    expect(paths).toEqual([
      { kind: 'next', path: '/x?page=2' },
      { kind: 'next', path: '/x?page=2' },
      { kind: 'next', path: '/x?page=3' },
      { kind: 'next', path: '/x?page=2&per_page=100' },
      { kind: 'next', path: '/repositories/123/pulls?state=all&head=octo%3Ab&page=2' },
      { kind: 'next', path: '/x?head=octo:b&page=2' },
    ]);
  });

  test('says none for no header, or for elements with no next relation (the last page)', () => {
    expect(nextPage(undefined)).toEqual({ kind: 'none' });
    expect(
      nextPage('<https://api.github.com/x?page=1>; rel="prev", <https://api.github.com/x?page=1>; rel="first"'),
    ).toEqual({
      kind: 'none',
    });
    expect(nextPage('<https://api.github.com/x>; rel="last"')).toEqual({ kind: 'none' });
  });

  test("is bad for collin's three, geneva's three and every other deviation, whatever else the header says", () => {
    for (const link of REFUSED) expect({ link, page: nextPage(link) }).toEqual({ link, page: BAD });
    expect(COLLIN).toHaveLength(3);
    expect(GENEVA).toHaveLength(3);
    expect(OTHER_BAD.length).toBeGreaterThan(40);
  });

  test('one refused element refuses the whole header, even beside a good next link', () => {
    const good = '<https://api.github.com/x?page=2>; rel="next"';
    for (const bad of REFUSED.filter(each => each !== '')) {
      expect({ bad, page: nextPage(`${good}, ${bad}`) }).toEqual({ bad, page: BAD });
      expect({ bad, page: nextPage(`${bad}, ${good}`) }).toEqual({ bad, page: BAD });
    }
  });

  test('a relation named twice is refused, even with the same target', () => {
    const link = '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=2>; rel="next"';
    expect(nextPage(link)).toEqual(BAD);
  });

  test('nextPagePath is the path to follow, or nothing', () => {
    expect(nextPagePath('<https://api.github.com/x?page=2>; rel="next"')).toBe('/x?page=2');
    expect(nextPagePath('<https://api.github.com/x?page=1>; rel="prev"')).toBeUndefined();
    expect(nextPagePath('garbage')).toBeUndefined();
    expect(nextPagePath(undefined)).toBeUndefined();
  });
});
