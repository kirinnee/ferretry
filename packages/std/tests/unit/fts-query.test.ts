import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import {
  EXCERPT_CHARS,
  excerptSql,
  foldPlural,
  ftsMatch,
  MAX_FTS_TERM_LENGTH,
  MIN_FTS_TERM_LENGTH,
  MAX_FTS_TERMS,
  searchTerms,
} from '../../src/fts-query.ts';

describe('searchTerms', () => {
  it('should read letters, digits and marks as typed, and drop the rest: the index folds case and accents, not this', () => {
    expect(searchTerms('  &F303 Café-au-lait, 42! ')).toEqual(['F303', 'Café', 'au', 'lait', '42']);
  });

  it('should leave a Hangul syllable and a decomposed accent whole, as the index holds them', () => {
    expect(searchTerms('배포')).toEqual(['배포']);
    expect(searchTerms('cafe\u0301')).toEqual(['cafe\u0301']);
  });

  it('should fold a plural s off, as the final ranking does', () => {
    expect(searchTerms('Alerts staging access gas')).toEqual(['Alert', 'staging', 'access', 'gas']);
    expect(searchTerms('ALERTS ACCESS')).toEqual(['ALERT', 'ACCESS']);
  });

  it('should keep at most twelve words of at most sixty-four characters', () => {
    const many = Array.from({ length: 20 }, (_, n) => `w${n}`).join(' ');
    expect(searchTerms(many)).toHaveLength(MAX_FTS_TERMS);
    expect(searchTerms('x'.repeat(100))[0]).toHaveLength(MAX_FTS_TERM_LENGTH);
  });

  it('should find no words in punctuation alone', () => {
    expect(searchTerms('-- ** ""')).toEqual([]);
  });

  it('should drop a one-character word, which has no prefix index, so one statement stays bounded', () => {
    expect(searchTerms('t a s k')).toEqual([]);
    expect(searchTerms('x')).toEqual([]);
    expect(searchTerms('a plan b 7 ok')).toEqual(['plan', 'ok']);
    // Two characters are two characters in any script (a pair of code points, not a pair of UTF-16 units).
    expect(searchTerms('猫 猫猫 😀a')).toEqual(['猫猫']);
    expect(MIN_FTS_TERM_LENGTH).toBe(2);
  });

  it('should count the twelve words after the one-character ones were dropped', () => {
    const mixed = Array.from({ length: 20 }, (_, n) => (n % 2 === 0 ? 'a' : `w${n}`)).join(' ');
    expect(searchTerms(mixed)).toHaveLength(10);
  });
});

describe('ftsMatch', () => {
  it('should quote every word and make each a prefix, so a folded plural finds its plural', () => {
    expect(ftsMatch(['fast', 'fil'])).toBe('"fast"* "fil"*');
  });

  it('should limit the words to columns when asked', () => {
    expect(ftsMatch(['art', 'relay'], ['title', 'body'])).toBe('{title body}: ("art"* "relay"*)');
  });

  it('should answer nothing for no words, so the index is never reached', () => {
    expect(ftsMatch([])).toBeUndefined();
  });
});

describe('the index and the query agree on every word (one matcher)', () => {
  const texts = [
    '배포 완료',
    'Café au lait',
    'cafe\u0301 decomposed',
    'Alerts staging',
    'हिन्दी भाषा',
    '漢字検索 テスト',
    'artifact artifact relay',
    'ᎠᎡ cherokee',
    'ᲐᲑ georgian',
  ];
  const find = (q: string): number[] => {
    const db = new Database(':memory:');
    try {
      db.run("CREATE VIRTUAL TABLE t USING fts5(a, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')");
      for (const [at, text] of texts.entries()) db.run('INSERT INTO t (rowid, a) VALUES (?, ?)', [at + 1, text]);
      return db
        .query<{ rowid: number }, [string]>('SELECT rowid FROM t WHERE t MATCH ?')
        .all(ftsMatch(searchTerms(q)) ?? '')
        .map(row => row.rowid);
    } finally {
      db.close();
    }
  };

  it('should find the text the index holds, for every script the tokenizer reads', () => {
    expect(find('배포')).toEqual([1]);
    expect(find('cafe')).toEqual([2, 3]);
    expect(find('café')).toEqual([2, 3]);
    expect(find('alerts stag')).toEqual([4]);
    expect(find('alert')).toEqual([4]);
    expect(find('हिन्दी')).toEqual([5]);
    expect(find('漢字')).toEqual([6]);
  });

  it('should hand SQLite the word as typed, so a script whose case JavaScript folds differently is still found', () => {
    expect(searchTerms('ᎠᎡ')).toEqual(['ᎠᎡ']);
    expect(searchTerms('ᲐᲑ')).toEqual(['ᲐᲑ']);
    expect(find('ᎠᎡ')).toEqual([8]);
    expect(find('ᲐᲑ')).toEqual([9]);
    expect(find('ALERTS')).toEqual([4]);
    expect(find('ᲐᲑs')).toEqual([]);
  });

  it('should treat every word as the start of a word, the first as well as the last', () => {
    expect(find('art relay')).toEqual([7]);
  });
});

describe('foldPlural', () => {
  it('should drop one plural s from a long word, not ss and not a short word', () => {
    expect(foldPlural('alerts')).toBe('alert');
    expect(foldPlural('access')).toBe('access');
    expect(foldPlural('gas')).toBe('gas');
    expect(foldPlural('bus')).toBe('bus');
  });

  it('should fold an ASCII word of any case and leave every other word as it was given', () => {
    expect(foldPlural('ALERTS')).toBe('ALERT');
    expect(foldPlural('ACCESS')).toBe('ACCESS');
    expect(foldPlural('Ünits')).toBe('Ünits');
    expect(foldPlural('ᲐᲑᲒs')).toBe('ᲐᲑᲒs');
  });
});

describe('excerptSql', () => {
  const excerpts = (rows: readonly string[], q: string): string[] => {
    const db = new Database(':memory:');
    try {
      db.run("CREATE VIRTUAL TABLE t USING fts5(a, body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')");
      for (const [at, text] of rows.entries())
        db.run('INSERT INTO t (rowid, a, body) VALUES (?, ?, ?)', [at + 1, 'x', text]);
      return db
        .query<{ cut: string }, [string]>(`SELECT ${excerptSql('t', 1)} AS cut FROM t WHERE t MATCH ? ORDER BY rowid`)
        .all(ftsMatch(searchTerms(q)) ?? '')
        .map(row => row.cut);
    } finally {
      db.close();
    }
  };

  it('should cut a short text around the words and keep it as it is', () => {
    expect(excerpts(['plain text marigold'], 'marigold')).toEqual(['plain text marigold']);
  });

  it('should cut a long text to the stretch around the word, never longer than the excerpt bound', () => {
    const long = `${'preflight '.repeat(2_000)}marigoldtail ${'postscript '.repeat(2_000)}`;
    const [cut] = excerpts([long], 'marigold');
    expect(cut).toContain('marigoldtail');
    expect((cut ?? '').length).toBeLessThanOrEqual(EXCERPT_CHARS);
    expect((cut ?? '').length).toBeLessThan(long.length);
  });

  it('should bound a token that is itself longer than the excerpt (an inline image, a hash)', () => {
    const [cut] = excerpts([`start ${'a'.repeat(5_000)}`], 'start');
    expect((cut ?? '').length).toBeLessThanOrEqual(EXCERPT_CHARS);
    expect(cut).toContain('start');
  });

  it('should never lose the word behind a long token: it is cut around the word, not from the start of the fragment', () => {
    const [cut] = excerpts([`${'界'.repeat(20_000)} visiblejunipertail and more words`], 'visiblejunipertail');
    expect(cut).toContain('visiblejunipertail');
    expect((cut ?? '').length).toBeLessThanOrEqual(EXCERPT_CHARS);
  });

  it('should leave no marker character in what it hands back', () => {
    const cut = excerpts(['a marigold b'], 'marigold')[0] ?? '';
    expect(cut.includes('\u0001') || cut.includes('\u0002')).toBe(false);
  });
});
