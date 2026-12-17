import { describe, expect, it } from 'bun:test';
import { ftsMatch, holdsTerms, MAX_FTS_TERM_LENGTH, MAX_FTS_TERMS, searchTerms } from '../../src/fts-query.ts';

describe('searchTerms', () => {
  it('should read letters and digits, fold case and accents, and drop the rest', () => {
    expect(searchTerms('  &F303 Café-au-lait, 42! ')).toEqual(['f303', 'cafe', 'au', 'lait', '42']);
  });

  it('should keep at most twelve words of at most sixty-four characters', () => {
    const many = Array.from({ length: 20 }, (_, n) => `w${n}`).join(' ');
    expect(searchTerms(many)).toHaveLength(MAX_FTS_TERMS);
    expect(searchTerms('x'.repeat(100))[0]).toHaveLength(MAX_FTS_TERM_LENGTH);
  });

  it('should find no words in punctuation alone', () => {
    expect(searchTerms('-- ** ""')).toEqual([]);
  });
});

describe('ftsMatch', () => {
  it('should quote every word and make the last a prefix', () => {
    expect(ftsMatch(['fast', 'fil'])).toBe('"fast" "fil"*');
  });

  it('should answer nothing for no words, so the index is never reached', () => {
    expect(ftsMatch([])).toBeUndefined();
  });
});

describe('holdsTerms', () => {
  it('should hold when every word starts some word of the text', () => {
    expect(holdsTerms('Speed up file sync', ['spee', 'sy'])).toBe(true);
  });

  it('should not hold when one word is missing or there are no words', () => {
    expect(holdsTerms('Speed up file sync', ['speed', 'zebra'])).toBe(false);
    expect(holdsTerms('anything', [])).toBe(false);
  });

  it('should judge accents folded, like the index', () => {
    expect(holdsTerms('Crème brûlée', ['creme', 'brul'])).toBe(true);
  });
});
