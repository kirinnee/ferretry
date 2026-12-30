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

  it('draws where a word is from as plain text: every sign of punctuation in it is escaped, a part named like a link stays a name', () => {
    const def = (from: string): string | undefined => readWords(proseWords([{ ...CACHE, from }]))[0]?.def;
    // A link, a tag, bold, code and a bare address: nothing of it is Markdown any more.
    expect(def('From Pay <b>[x](https://evil.test)</b>')).toBe(
      'saved work\nFrom Pay \\<b\\>\\[x\\]\\(https\\:\\/\\/evil\\.test\\)\\<\\/b\\>',
    );
    expect(def('From **bold** and `code` and _under_ and ~x~ | y # z !')).toBe(
      'saved work\nFrom \\*\\*bold\\*\\* and \\`code\\` and \\_under\\_ and \\~x\\~ \\| y \\# z \\!',
    );
    expect(def('From https://evil.test and www.evil.test and a@b.co')).toBe(
      'saved work\nFrom https\\:\\/\\/evil\\.test and www\\.evil\\.test and a\\@b\\.co',
    );
    // A backslash is escaped as a backslash, so one at the end stands alone and escapes nothing after it.
    expect(def('From Pay\\')).toBe('saved work\nFrom Pay\\\\');
    // Plain words are left as they are.
    expect(def('From the project')).toBe('saved work\nFrom the project');
  });

  it('cuts the line before it escapes it, and counts the escaped length: a card stays within its cap, and no escape is cut in half', () => {
    const [word] = readWords(proseWords([{ ...CACHE, meaning: 'm'.repeat(2_000), from: '*'.repeat(500) }]));
    expect(word?.def.length).toBeLessThanOrEqual(WORD_LIMITS.glossaryDef);
    const line = word?.def.split('\n').at(-1) ?? '';
    expect(line.endsWith('…')).toBe(true);
    // Every sign before the cut is a whole pair: backslash, star.
    expect(line.slice(0, -1)).toMatch(/^(\\\*)+$/u);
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
