import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import {
  foldPlural,
  EXCERPT_HEAD,
  EXCERPT_HOLDS,
  excerptSql,
  ftsMatch,
  holdsTerms,
  MAX_FTS_TERM_LENGTH,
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
    expect(holdsTerms('Crème brûlée', ['crème', 'brûl'])).toBe(true);
  });

  it('should judge a Hangul syllable whole', () => {
    expect(holdsTerms('배포 완료', ['배포'])).toBe(true);
    expect(holdsTerms('배포 완료', ['배'])).toBe(true);
    expect(holdsTerms('배포 완료', ['완료x'])).toBe(false);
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
  const read = (rows: ReadonlyMap<number, string>, q: string): string[] => {
    const db = new Database(':memory:');
    try {
      db.run("CREATE VIRTUAL TABLE t USING fts5(a, body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')");
      for (const [at, text] of rows) db.run('INSERT INTO t (rowid, a, body) VALUES (?, ?, ?)', [at, 'x', text]);
      const match = ftsMatch(searchTerms(q)) ?? '';
      return db
        .query<{ text: string }, [string, string]>(
          `SELECT ${excerptSql('t', 'body', 1, 'r.rowid')} AS text FROM t r WHERE t MATCH ? ORDER BY r.rowid`,
        )
        .all(match, match)
        .map(row => row.text);
    } finally {
      db.close();
    }
  };

  it('should read a short text whole', () => {
    const short = 'plain text marigold';
    expect(read(new Map([[1, short]]), 'marigold')).toEqual([short]);
  });

  it('should read a long text as its head and the excerpt round a word far past it, so the word is still shown', () => {
    const long = `${'preflight '.repeat(2_000)}marigoldtail ${'cooldown '.repeat(2_000)}`;
    const [text] = read(new Map([[1, long]]), 'marigoldtail');
    expect(long.length).toBeGreaterThan(EXCERPT_HOLDS);
    expect(text).toContain('marigoldtail');
    expect(text?.startsWith(long.slice(0, EXCERPT_HEAD))).toBe(true);
    expect(text?.length).toBeLessThan(EXCERPT_HOLDS);
  });

  it('should read only the head when the match is in another column', () => {
    const db = new Database(':memory:');
    try {
      db.run('CREATE VIRTUAL TABLE t USING fts5(a, body)');
      db.run('INSERT INTO t (rowid, a, body) VALUES (1, ?, ?)', ['marigold', 'word '.repeat(2_000)]);
      const row = db
        .query<{ text: string }, [string, string]>(
          `SELECT ${excerptSql('t', 'body', 1, '1')} AS text FROM t WHERE t MATCH ?`,
        )
        .get('a: marigold', 'a: marigold');
      expect(row?.text.startsWith('word word')).toBe(true);
      expect(row?.text.length).toBeLessThan(EXCERPT_HOLDS);
    } finally {
      db.close();
    }
  });
});
