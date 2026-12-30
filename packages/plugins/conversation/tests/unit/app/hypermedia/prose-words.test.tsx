/** The word list of a surface: `app/hypermedia/prose-words.ts`, and what a text read with one is drawn as. */
import { describe, expect, it } from 'bun:test';
import type { ProseTerm } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { proseWords, readWords, WORD_LIMITS } from '../../../../app/hypermedia/prose-words.ts';
import { mustRead } from './must-read.ts';
import { inShell } from './surface-fixture.tsx';

const CACHE: ProseTerm = { term: 'cache', aliases: ['caches'], meaning: 'saved work', from: 'Glossary' };
const marks = (text: string, terms: readonly ProseTerm[]): string[] => {
  const found: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) for (const each of node) walk(each);
    else if (node !== null && typeof node === 'object') {
      const { t, name, text: words } = node as { t?: unknown; name?: unknown; text?: unknown };
      if (t === 'ref') found.push(`${String(name)}:${String(words)}`);
      for (const value of Object.values(node)) walk(value);
    }
  };
  walk(mustRead(text, 'p-', false, undefined, false, readWords(proseWords(terms))).doc.blocks);
  return found;
};

describe('proseWords', () => {
  it('is nothing for no words, and equal for equal words', () => {
    expect(proseWords(undefined)).toBe('');
    expect(proseWords([])).toBe('');
    expect(
      proseWords([
        { term: ' ', meaning: 'x' },
        { term: 'x', meaning: '' },
      ]),
    ).toBe('');
    expect(proseWords([{ ...CACHE }])).toBe(proseWords([CACHE]));
    expect(readWords('')).toEqual([]);
  });

  it('puts where a word comes from on the last line of its card', () => {
    expect(readWords(proseWords([CACHE]))).toEqual([
      { term: 'cache', aliases: ['caches'], def: 'saved work\nGlossary' },
    ]);
  });

  it('draws where a word is from as plain text: what Durian would read in a def (a link, bold, italic, code) is taken out, nothing else is touched', () => {
    const line = (from: string): string | undefined =>
      readWords(proseWords([{ ...CACHE, from }]))[0]
        ?.def.split('\n')
        .at(-1);
    // A part named like a link: the two signs that make a link are parted, so the name stays letters.
    expect(line('From Pay <b>[x](https://evil.test)</b>')).toBe('From Pay <b>[x]\u200B(https://evil.test)</b>');
    expect(line('From **bold** and *it* and `code`')).toBe(
      'From \u2217\u2217bold\u2217\u2217 and \u2217it\u2217 and \u02CBcode\u02CB',
    );
    // Everything else stands as it was written: no backslash, no change of a name with a dash or a bracket.
    for (const same of [
      'From the project',
      'From Check-out & Pay (EU)',
      'From _under_ ~x~ | y # z !',
      'From https://evil.test and a@b.co',
      'From Pay\\',
    ])
      expect(line(same)).toBe(same);
  });

  it('is cut as written, and each changed sign is one letter, so the card keeps its length', () => {
    const [word] = readWords(proseWords([{ ...CACHE, meaning: 'm'.repeat(2_000), from: '*'.repeat(500) }]));
    expect(word?.def.length).toBeLessThanOrEqual(WORD_LIMITS.glossaryDef);
    expect(word?.def.split('\n').at(-1)).toBe(`${'\u2217'.repeat(119)}…`);
  });

  it("is drawn by Durian's own parse as plain text: no link, no bold, no italic, no code comes out of a part's name", () => {
    const drawn = (from: string): string =>
      JSON.stringify(
        mustRead('the cache is warm', 'p-', false, undefined, false, readWords(proseWords([{ ...CACHE, from }]))).doc,
      );
    const hostile = drawn('From Pay <b>[x](https://evil.test)</b> **bold** *it* `code`');
    // The name reaches the card (its letters are there) ...
    expect(hostile).toContain('evil.test');
    expect(hostile).toContain('Pay');
    // ... and nothing of it is a form: no address standing by itself, no segment of bold, italic or code.
    expect(hostile).not.toContain('"href"');
    expect(hostile).not.toContain('"https://evil.test"');
    // Durian writes a form of a def as a flag on its segment: b, i, code, href.
    for (const flag of ['"b":true', '"i":true', '"code":true']) expect(hostile).not.toContain(flag);
    // The same line written with those signs left in, as the card got it before, IS read as forms: the row can see them.
    const before = JSON.stringify(
      mustRead(
        'the cache is warm',
        'p-',
        false,
        undefined,
        false,
        readWords(
          JSON.stringify([{ term: 'cache', def: 'saved work\nFrom [x](https://evil.test) **bold** *it* `code`' }]),
        ),
      ).doc,
    );
    for (const flag of ['"b":true', '"i":true', '"code":true', '"href"']) expect(before).toContain(flag);
    expect(before).toContain('"https://evil.test"');
  });

  it('cuts a long meaning instead of losing the word, and keeps where it is from', () => {
    const [word] = readWords(proseWords([{ ...CACHE, meaning: 'm'.repeat(2_000) }]));
    expect(word?.def.length).toBeLessThanOrEqual(WORD_LIMITS.glossaryDef);
    expect(word?.def.endsWith('…\nGlossary')).toBe(true);
  });

  it('leaves out only a name no card can hold, and more words than a text can', () => {
    const many = Array.from({ length: 300 }, (_, at) => ({ term: `word ${String(at)}`, meaning: 'm' }));
    expect(readWords(proseWords(many))).toHaveLength(WORD_LIMITS.glossaryTerms);
    expect(proseWords([{ term: 'x'.repeat(101), meaning: 'm' }])).toBe('');
  });
});

describe('a text read with words', () => {
  it('marks the first use in every section, whole words and other spellings, not in code, a link or a heading', () => {
    expect(marks('The caches and the cache.', [CACHE])).toEqual(['glossary:caches']);
    expect(marks('A cache.\n\n## Cache rules\n\nThe cache again, and a cached one.', [CACHE])).toEqual([
      'glossary:cache',
      'glossary:cache',
    ]);
    expect(marks('`cache` and [cache](https://example.com) and cached.', [CACHE])).toEqual([]);
  });

  it('lets a reference that holds a word be the reference', () => {
    expect(marks('See @src/cache.ts for it.', [CACHE])).toEqual(['fy-ref:@src/cache.ts']);
    expect(marks('The cache is in @src/api.ts.', [CACHE])).toEqual(['glossary:cache', 'fy-ref:@src/api.ts']);
  });

  it('reads an escaped sigil beside a word as prose, and a plain one as a reference', () => {
    expect(marks('Write \\:cache here.', [CACHE])).not.toContain('fy-ref::cache');
    expect(marks('Ask :cache here.', [CACHE])).toContain('fy-ref::cache');
  });

  it('reads the same document as before when no words are handed in', () => {
    const text = 'A cache, :zelda and &F12.';
    expect(mustRead(text, 'p-', false, undefined, false, [])).toEqual(mustRead(text, 'p-'));
  });

  it('draws the word, opens its card with the meaning and where it is from, and shows new words without a new text', async () => {
    const mounted = await mount(
      inShell(<HypermediaProse terms={[CACHE]} text="Use the cache." />) as ReactNode as never,
    );
    await interact(() => Promise.resolve());
    const word = mounted.container.querySelector<HTMLElement>('.glossary-term');
    expect(word?.textContent).toBe('cache');
    await interact(() => word?.click());
    const card = document.querySelector('.glossary-card');
    expect(card?.textContent).toContain('saved work');
    expect(card?.querySelector('.glossary-def')?.textContent).toContain('Glossary');
    await mounted.unmount();
  });
});
