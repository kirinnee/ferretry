/**
 * A TASK'S GLOSSARY AS DURIAN HOST INLINES. Every assertion draws the REAL `HypermediaProse` (the real parser, read through
 * an in-process Durian reader) with the task's terms, so a term is a React node Durian drew, never a mark put into the page
 * afterwards. What the review found while marks were made on the DOM — a deleted word coming back, focus lost on a task
 * refresh, a mark in an old copy — is asserted here as the behaviour of React-owned nodes.
 */
import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { GlossaryTerm, glossaryInline, TERM_INLINE_NAME } from '../../../../app/hypermedia/glossary-term.tsx';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { fixture, inShell } from './surface-fixture.tsx';
import { ReferenceSurfaceProvider } from '@ferretry/app';

const FENCE = '`'.repeat(3);
const TERMS = [{ term: 'cache', meaning: 'saved work' }];

const prose = (text: string, terms: readonly { term: string; meaning: string }[] | undefined = TERMS): ReactElement =>
  inShell(
    <ReferenceSurfaceProvider surface={fixture().surface}>
      <HypermediaProse className="fy-work-prose" text={text} {...(terms === undefined ? {} : { terms })} />
    </ReferenceSurfaceProvider>,
  ) as ReactElement;

const words = (root: ParentNode): string[] =>
  [...root.querySelectorAll('.fy-term__word')].map(word => word.textContent ?? '');

/** Draws `text` and waits until Durian has read it. */
const draw = async (text: string, terms?: readonly { term: string; meaning: string }[]): Promise<Mounted> => {
  const mounted = await mount(prose(text, terms));
  await settleUntil(() => mounted.container.querySelector('.dh-doc') !== null, 'the document', interact);
  return mounted;
};

/** Re-draws with another text and waits until the new text is on screen. */
const redraw = async (
  mounted: Mounted,
  text: string,
  shown: (root: HTMLElement) => boolean,
  terms?: readonly { term: string; meaning: string }[],
): Promise<void> => {
  await mounted.render(prose(text, terms));
  await settleUntil(() => shown(mounted.container), 'the new text', interact);
};

const click = (target: Element): Promise<void> =>
  interact(() => target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
const key = (target: Element, name: string): Promise<void> =>
  interact(() => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: name })));
const tip = (root: ParentNode): Element | null => root.querySelector('[data-card-term-tip]');

describe('which words are a term', () => {
  it('marks every use in prose, in any case, with the plural, as whole words only', async () => {
    const m = await draw('The cache, a Cache, two caches. Not cached, precache or cache_key.');
    expect(words(m.container)).toEqual(['cache', 'Cache', 'caches']);
    await m.unmount();
  });

  it('marks the longest term where two share words', async () => {
    const m = await draw('A cache miss is not a cache hit.', [
      { term: 'cache', meaning: 'saved work' },
      { term: 'cache miss', meaning: 'not saved' },
    ]);
    expect(words(m.container)).toEqual(['cache miss', 'cache']);
    await m.unmount();
  });

  it('escapes what a term spells (regex characters are words)', async () => {
    const m = await draw('Use a.b and a+b but not axb.', [{ term: 'a.b', meaning: 'dotted' }]);
    expect(words(m.container)).toEqual(['a.b']);
    await m.unmount();
  });

  it('leaves code spans, fences, headings and links as written', async () => {
    const text = [
      '# The cache heading',
      '',
      'Use the cache with `cache` and [the cache](https://example.com).',
      '',
      `${FENCE}terminal`,
      '$ echo cache',
      FENCE,
      '',
      `${FENCE}ts`,
      'const cache = 1;',
      FENCE,
      '',
      '- a cache in a list',
      '',
      '| a |',
      '| - |',
      '| cache cell |',
    ].join('\n');
    const m = await draw(text);
    // Prose, a list item and a table cell are marked; a heading, a code span, a fence (both kinds) and a link are not.
    expect(words(m.container)).toEqual(['cache', 'cache', 'cache']);
    expect(m.container.querySelector('h1')?.textContent).toContain('The cache heading');
    expect(m.container.querySelector('h1 .fy-term')).toBeNull();
    expect(m.container.querySelector('code .fy-term, pre .fy-term, a .fy-term')).toBeNull();
    expect(m.container.textContent).toContain('const cache = 1;');
    await m.unmount();
  });

  it('draws plain text, and no button, when the task has no usable term', async () => {
    const m = await draw('The cache.', [
      { term: '   ', meaning: 'blank' },
      { term: 'cache', meaning: 'saved' },
      { term: 'CACHE', meaning: 'the same term again' },
    ]);
    expect(words(m.container)).toEqual(['cache']);
    await m.render(prose('The cache.', []));
    await interact(() => Promise.resolve());
    expect(words(m.container)).toEqual([]);
    expect(m.container.textContent).toContain('The cache.');
    await m.unmount();
  });
});

describe('a term the reader asks about', () => {
  it('opens its meaning under the words on a tap, and the same word closes it', async () => {
    const m = await draw('Warm the cache first.');
    const word = must(m.container.querySelector('.fy-term__word'), 'the term');
    expect(word.getAttribute('aria-expanded')).toBe('false');
    await click(word);
    expect(word.getAttribute('aria-expanded')).toBe('true');
    expect(tip(m.container)?.textContent).toBe('cache saved work');
    expect(tip(m.container)?.querySelector('strong')?.textContent).toBe('cache');
    expect(word.getAttribute('aria-controls')).toBe(tip(m.container)?.id ?? 'x');
    // The tip's own words are never a term.
    expect(words(m.container)).toEqual(['cache']);
    await click(word);
    expect(tip(m.container)).toBeNull();
    await m.unmount();
  });

  it('closes on Escape and leaves the reader on the word; another key leaves it open', async () => {
    const m = await draw('Warm the cache first.');
    const word = must(m.container.querySelector('.fy-term__word'), 'the term') as HTMLElement;
    word.focus();
    await click(word);
    await key(word, 'a');
    expect(tip(m.container)).not.toBeNull();
    await key(word, 'Escape');
    expect(tip(m.container)).toBeNull();
    expect(document.activeElement).toBe(word);
    // Escape with nothing open is not taken by the term.
    await key(word, 'Escape');
    expect(document.activeElement).toBe(word);
    await m.unmount();
  });

  it('closes on Escape from anywhere on the page, and on a tap elsewhere', async () => {
    const m = await draw('Warm the cache first, then the cache again.');
    const [first, second] = [...m.container.querySelectorAll('.fy-term__word')] as HTMLElement[];
    await click(must(first, 'first'));
    await interact(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    });
    expect(tip(m.container)).toBeNull();
    await click(must(first, 'first'));
    await interact(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
    });
    expect(tip(m.container)).not.toBeNull();
    // Another term: this one closes (one tip at a time), the other opens.
    await click(must(second, 'second'));
    expect(m.container.querySelectorAll('[data-card-term-tip]').length).toBe(1);
    await click(must(m.container.querySelector('p'), 'the paragraph'));
    expect(tip(m.container)).toBeNull();
    await m.unmount();
  });

  it('keeps a tip near the right edge inside the prose it sits in', async () => {
    const m = await draw('Warm the cache first.');
    const box = must(m.container.querySelector('.fy-work-prose'), 'the prose box');
    box.getBoundingClientRect = () => ({ right: 300 }) as DOMRect;
    const word = must(m.container.querySelector('.fy-term__word'), 'the term');
    const proto = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return this.classList.contains('fy-term__tip') ? ({ right: 340 } as DOMRect) : proto.call(this);
    };
    try {
      await click(word);
    } finally {
      Element.prototype.getBoundingClientRect = proto;
    }
    expect((tip(m.container) as HTMLElement).style.transform).toBe('translateX(-40px)');
    await m.unmount();
  });

  it('draws the words as they are when what it was given is not a term', async () => {
    const m = await mount(<GlossaryTerm data={undefined} text="cache" />);
    expect(m.container.textContent).toBe('cache');
    expect(m.container.querySelector('button')).toBeNull();
    await m.unmount();
  });
});

describe('a live rewrite of the text (review: marks made on the DOM failed here three rounds)', () => {
  const NO_CACHE = (root: HTMLElement): boolean => !(root.textContent ?? '').includes('cache');

  it('does not bring a deleted word back: `Use cache *today.*` rewritten to `Use *today.*`', async () => {
    const m = await draw('Use cache *today.*');
    expect(words(m.container)).toEqual(['cache']);
    await redraw(m, 'Use *today.*', NO_CACHE);
    expect(m.container.querySelector('.dh-doc')?.textContent).toBe('Use today.');
    expect(words(m.container)).toEqual([]);
    await m.unmount();
  });

  it('does not bring it back either when the rewrite is exactly the old prefix', async () => {
    const m = await draw('Use cache today.');
    await redraw(m, 'Use ', NO_CACHE);
    expect(m.container.querySelector('.dh-doc')?.textContent?.trim()).toBe('Use');
    expect(words(m.container)).toEqual([]);
    await m.unmount();
  });

  it('keeps the focused term, its tip and Escape across a task refresh that hands the same terms in a new array', async () => {
    const m = await draw('# Title\n\nUse the cache today.');
    const word = must(m.container.querySelector('.fy-term__word'), 'the term') as HTMLElement;
    word.focus();
    await click(word);
    expect(tip(m.container)).not.toBeNull();
    await redraw(
      m,
      '# A new title\n\nUse the cache today.',
      root => (root.querySelector('h1')?.textContent ?? '').includes('A new title'),
      TERMS.map(entry => ({ ...entry })),
    );
    const after = must(m.container.querySelector('.fy-term__word'), 'the term after') as HTMLElement;
    // The very node: React updated it in place, so focus never left and the tip is still open.
    expect(after).toBe(word);
    expect(document.activeElement).toBe(word);
    expect(tip(m.container)).not.toBeNull();
    await key(document.activeElement as Element, 'Escape');
    expect(tip(m.container)).toBeNull();
    expect(document.activeElement).toBe(word);
    await m.unmount();
  });

  it('keeps the focused term when the words around it are rewritten', async () => {
    const m = await draw('Use the cache today.');
    const word = must(m.container.querySelector('.fy-term__word'), 'the term') as HTMLElement;
    word.focus();
    await redraw(m, 'Please use the cache tomorrow.', root => (root.textContent ?? '').includes('tomorrow'));
    expect(must(m.container.querySelector('.fy-term__word'), 'the term after')).toBe(word);
    expect(document.activeElement).toBe(word);
    await m.unmount();
  });

  it('leaves another pane’s focus alone when this one is rewritten', async () => {
    const a = await draw('Use the cache today.');
    const b = await draw('Use the cache today.');
    const inB = must(b.container.querySelector('.fy-term__word'), 'the term in B') as HTMLElement;
    inB.focus();
    await redraw(a, 'Use the cache now.', root => (root.textContent ?? '').includes('now'));
    expect(document.activeElement).toBe(inB);
    await a.unmount();
    await b.unmount();
  });

  it('keeps an open tip on its own term when another term is added ahead of it', async () => {
    const m = await draw('Warm the cache and the disk.', [
      { term: 'cache', meaning: 'saved work' },
      { term: 'disk', meaning: 'slow storage' },
    ]);
    const cache = must(m.container.querySelector('[data-fy-term="cache"] button'), 'cache');
    await click(cache);
    await redraw(m, 'Warm the cache and the disk.', () => true, [
      { term: 'database', meaning: 'stored records' },
      { term: 'cache', meaning: 'saved work' },
      { term: 'disk', meaning: 'slow storage' },
    ]);
    expect(tip(m.container)?.getAttribute('data-card-term-tip')).toBe('cache');
    await m.unmount();
  });
});

describe('the glossary as a host inline', () => {
  it('is one definition: a name, a pattern with no g or y flag, what a match means, and the component', () => {
    const inline = must(glossaryInline(TERMS), 'the inline');
    expect(inline.name).toBe(TERM_INLINE_NAME);
    expect(inline.match.flags).not.toMatch(/[gy]/u);
    expect(inline.Component).toBe(GlossaryTerm);
    const found = must(inline.match.exec('the Caches'), 'a match');
    expect(inline.parse(found)).toEqual({ term: 'cache', meaning: 'saved work' });
    expect(glossaryInline([])).toBeNull();
  });
});
