import { describe, expect, test } from 'bun:test';
import { CONTEXT_WORD_LIMITS, readUlFile } from '../../../../daemon/lib/context-words/index.ts';

/** Invented words only: nothing here is a real project's. */
const GOOD = `
namespace: example.test/garden
premise: Words a garden team uses
language:
  compost heap:
    aliases: [heap, pile]
    desc: Where kitchen scraps rot down into soil food.
    details: |
      **Meaning**

      Kitchen scraps left to rot.
    see: [seedling]
  seedling:
    desc: A young plant not yet moved outside.
`;

describe('reading one word list', () => {
  test('gives each word its term, aliases, short meaning and where it came from', () => {
    const read = readUlFile(GOOD, 'the project');
    expect(read.line).toBeUndefined();
    expect(read.namespace).toBe('example.test/garden');
    expect(read.words).toEqual([
      {
        term: 'compost heap',
        aliases: ['heap', 'pile'],
        meaning: 'Where kitchen scraps rot down into soil food.',
        from: 'the project',
      },
      { term: 'seedling', meaning: 'A young plant not yet moved outside.', from: 'the project' },
    ]);
  });

  test('a namespace line that is missing, not text or too long is no name, and the words still hold', () => {
    for (const line of ['', 'namespace: 12\n', 'namespace: [a]\n', `namespace: ${'n'.repeat(201)}\n`]) {
      const read = readUlFile(`${line}language:\n  w:\n    desc: d\n`, 'p');
      expect(read.namespace).toBeUndefined();
      expect(read.words.map(word => word.term)).toEqual(['w']);
    }
  });

  test('leaves out one entry of a form it does not know and keeps the rest', () => {
    const read = readUlFile(
      `language:\n  fine:\n    desc: Fine.\n  nodesc:\n    details: more\n  listy: [a, b]\n  badalias:\n    desc: x\n    aliases: [ok, 3]\n  retired word:\n    desc: Old.\n    status: retired\n`,
      'p',
    );
    expect(read.words.map(word => word.term)).toEqual(['fine']);
    expect(read.line).toBeUndefined();
  });

  test('shows an entry whose status is active and ignores fields it does not know', () => {
    const read = readUlFile(
      `language:\n  kept:\n    desc: Kept.\n    status: active\n    replacedBy: other\n    avoid: [x]\n`,
      'p',
    );
    expect(read.words.map(word => word.term)).toEqual(['kept']);
  });

  test.each([
    ['not yaml at all', 'language: [unclosed'],
    ['yaml of another shape', '- just\n- a list\n'],
    ['no language', 'namespace: a\npremise: b\n'],
    ['an empty file', ''],
  ])('%s: no words, one plain line, no throw', (_name, text) => {
    const read = readUlFile(text, 'p');
    expect(read.words).toEqual([]);
    expect(read.line).toMatch(/^This project’s word list /);
  });

  test('a file over the size bound is not read at all', () => {
    const big = `language:\n  a:\n    desc: ${'x'.repeat(CONTEXT_WORD_LIMITS.fileBytes)}\n`;
    const read = readUlFile(big, 'p');
    expect(read.words).toEqual([]);
    expect(read.line).toContain('too large');
  });

  test.each([
    ['a private key block', `-----BEGIN ${'RSA'} PRIVATE KEY-----`],
    ['a service key', `${'sk'}-abcdefghijklmnopqrstuvwxyz0123`],
    ['a repository token', `${'ghp'}_abcdefghijklmnopqrstuvwxyz0123456789`],
    ['a cloud key id', `${'AKIA'}ABCDEFGHIJKLMNOP`],
    ['a password line', 'password: hunter2hunter2'],
  ])('%s anywhere in the file: the whole file gives no words', (_name, secret) => {
    const read = readUlFile(`language:\n  fine:\n    desc: Fine.\n    details: ${secret}\n`, 'p');
    expect(read.words).toEqual([]);
    expect(read.line).toContain('secret');
  });

  test('an ordinary sentence about passwords is not a secret', () => {
    const read = readUlFile(
      `language:\n  password reset:\n    desc: The steps a person takes to choose a new password.\n`,
      'p',
    );
    expect(read.words.map(word => word.term)).toEqual(['password reset']);
  });

  test('keeps at most the per-file bound and clips a long meaning', () => {
    const many = Array.from(
      { length: CONTEXT_WORD_LIMITS.perFile + 5 },
      (_, index) => `  w${index}:\n    desc: d\n`,
    ).join('');
    expect(readUlFile(`language:\n${many}`, 'p').words).toHaveLength(CONTEXT_WORD_LIMITS.perFile);
    const long = readUlFile(`language:\n  a:\n    desc: ${'y'.repeat(2000)}\n`, 'p').words[0];
    expect(long?.meaning.length).toBe(CONTEXT_WORD_LIMITS.meaning);
    expect(long?.meaning.endsWith('…')).toBe(true);
  });

  test('a term over the bound, and an alias equal to the term, are dropped', () => {
    const read = readUlFile(
      `language:\n  ${'t'.repeat(61)}:\n    desc: d\n  same:\n    desc: d\n    aliases: [Same, other]\n`,
      'p',
    );
    expect(read.words).toEqual([{ term: 'same', aliases: ['other'], meaning: 'd', from: 'p' }]);
  });

  /** Each of these is a file a person (or an agent) could write; each is set aside whole, with no words and the one plain line (the speed of it is the reader's own, and its rows are in @ferretry/std). */
  describe('a file built to be costly is refused by the bounded reader, fast, with no words', () => {
    const withWord = 'language:\n  w:\n    desc: d\n';
    const bomb = (levels: number): string => {
      const lines = ['l0: &l0 [x, x, x, x, x, x, x, x, x]'];
      for (let level = 1; level < levels; level += 1) {
        lines.push(
          `l${String(level)}: &l${String(level)} [${Array(9)
            .fill(`*l${String(level - 1)}`)
            .join(', ')}]`,
        );
      }
      return `${lines.join('\n')}\n${withWord}`;
    };
    test.each([
      ['aliases that fold out without end', bomb(14)],
      [
        'one long string aliased many times',
        `s: &s ${'z'.repeat(4000)}\nr: [${Array(12).fill('*s').join(', ')}]\n${withWord}`,
      ],
      ['an alias inside the anchor it names', `a: &a [*a]\n${withWord}`],
      ['a flood of directive lines', `${'%\n'.repeat(2000)}---\n${withWord}`],
      ['a key written twice', `language:\n  w:\n    desc: a\n  w:\n    desc: b\n`],
      ['nesting past the bound', `${'['.repeat(400)}${']'.repeat(400)}\n${withWord}`],
    ])('%s', (_name, text) => {
      const read = readUlFile(text, 'p');
      expect(read.words).toEqual([]);
      expect(read.line).toMatch(/^This project’s word list /);
    });

    test('a tag the reader cannot use is read as the plain value it is written as, never resolved: the words hold', () => {
      const read = readUlFile('language: !custom\n  w:\n    desc: d\n', 'p');
      expect(read.words.map(word => word.term)).toEqual(['w']);
    });

    test('a few aliases that reuse a block stay inside the budget and the words hold', () => {
      const read = readUlFile(`shared: &s Kept.\nlanguage:\n  w:\n    desc: *s\n`, 'p');
      expect(read.words.map(word => word.meaning)).toEqual(['Kept.']);
    });
  });
});

describe('the parts of a project: `parts:` beside `language:`', () => {
  const FILE = `
language:
  seedling:
    desc: A young plant not yet in the bed.
parts:
  Orders:
    basket:
      desc: What a customer has picked and not paid for.
      aliases: [cart]
  Stock:
    seedling:
      desc: A tray of young plants on a shelf.
`;

  test('each part has its own words, under the name the file writes, and the whole project keeps its own', () => {
    const read = readUlFile(FILE, 'project');
    expect(read.words.map(word => [word.term, word.meaning])).toEqual([
      ['seedling', 'A young plant not yet in the bed.'],
    ]);
    expect(read.parts.map(part => [part.name, part.key, part.words.map(word => word.term)])).toEqual([
      ['Orders', 'orders', ['basket']],
      ['Stock', 'stock', ['seedling']],
    ]);
    expect(read.parts[0]?.words[0]).toEqual({
      term: 'basket',
      aliases: ['cart'],
      meaning: 'What a customer has picked and not paid for.',
      from: 'project',
      space: 'Orders',
    });
    // The words of the whole project say no part.
    expect(read.words[0]).not.toHaveProperty('space');
  });

  test('a file with `parts` and no `language` holds; a file with neither is "no words"', () => {
    const only = readUlFile('parts:\n  Orders:\n    basket:\n      desc: A basket.\n', 'p');
    expect(only.line).toBeUndefined();
    expect(only.words).toEqual([]);
    expect(only.parts.map(part => part.key)).toEqual(['orders']);
    expect(readUlFile('namespace: a\npremise: b\n', 'p').line).toContain('no words');
  });

  test('a name is compared as ddd compares it: blanks are one space, the ends are trimmed, case is the same; the first of two keys counts', () => {
    const read = readUlFile(
      'parts:\n  "  Order   Intake ":\n    a:\n      desc: First.\n  order intake:\n    b:\n      desc: Second.\n',
      'p',
    );
    expect(read.parts.map(part => [part.name, part.key, part.words.map(word => word.term)])).toEqual([
      ['Order Intake', 'order intake', ['a']],
    ]);
  });

  test('a name that is no name, a part that is no map of words, and the part past the 40th, are left out; the rest hold', () => {
    const many = Array.from({ length: 45 }, (_, at) => `  P${String(at)}:\n    w:\n      desc: d\n`).join('');
    const read = readUlFile(
      `parts:\n  "":\n    w:\n      desc: d\n  ${'N'.repeat(41)}:\n    w:\n      desc: d\n  Listy: [a, b]\n  Fine:\n    w:\n      desc: d\n${many}`,
      'p',
    );
    expect(read.parts).toHaveLength(40);
    expect(read.parts[0]?.key).toBe('fine');
    expect(read.parts.every(part => part.key !== '' && part.key.length <= 40)).toBe(true);
  });

  test('the words of the whole project and of all the parts together have a budget each: a full language leaves the parts theirs', () => {
    const language = Array.from({ length: 250 }, (_, at) => `  w${String(at)}:\n    desc: d\n`).join('');
    const orders = Array.from({ length: 150 }, (_, at) => `    v${String(at)}:\n      desc: d\n`).join('');
    const stock = Array.from({ length: 150 }, (_, at) => `    u${String(at)}:\n      desc: d\n`).join('');
    const read = readUlFile(`language:\n${language}parts:\n  Orders:\n${orders}  Stock:\n${stock}`, 'p');
    expect(read.words).toHaveLength(CONTEXT_WORD_LIMITS.perFile);
    expect(read.parts[0]?.words).toHaveLength(150);
    expect(read.parts[1]?.words).toHaveLength(CONTEXT_WORD_LIMITS.perFile - 150);
  });

  test('200 words in language and one in Orders: the one is there', () => {
    const language = Array.from({ length: 200 }, (_, at) => `  w${String(at)}:\n    desc: d\n`).join('');
    const read = readUlFile(`language:\n${language}parts:\n  Orders:\n    basket:\n      desc: A basket.\n`, 'p');
    expect(read.words).toHaveLength(200);
    expect(read.parts[0]?.words.map(word => word.term)).toEqual(['basket']);
  });

  test('a file with `language` alone (as 47 wrote them) reads as it did, with no parts', () => {
    const read = readUlFile('language:\n  seedling:\n    desc: A young plant.\n', 'p');
    expect(read.words.map(word => word.term)).toEqual(['seedling']);
    expect(read.parts).toEqual([]);
  });

  test('a secret anywhere in a part sets the whole file aside', () => {
    const read = readUlFile(
      `parts:\n  Orders:\n    basket:\n      desc: ${'ghp'}_abcdefghijklmnopqrstuvwxyz0123456789\n`,
      'p',
    );
    expect(read.words).toEqual([]);
    expect(read.parts).toEqual([]);
    expect(read.line).toContain('secret');
  });
});
