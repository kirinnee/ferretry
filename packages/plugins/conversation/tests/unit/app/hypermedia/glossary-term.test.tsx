/**
 * A TASK'S GLOSSARY AS DURIAN HOST INLINES. Every assertion draws the REAL `HypermediaProse` (the real parser, read through
 * an in-process Durian reader) with the task's terms, so a term is a React node Durian drew, never a mark put into the page
 * afterwards. What the review found while marks were made on the DOM — a deleted word coming back, focus lost on a task
 * refresh, a mark in an old copy — is asserted here as the behaviour of React-owned nodes.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { implementApp, type Manifest } from '@ferretry/kernel/manifest';
import { interact, type Mounted, mount, must, settleUntil, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { GlossaryTerm, glossaryInline, placeTip, TERM_INLINE_NAME } from '../../../../app/hypermedia/glossary-term.tsx';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { fixture, inShell } from './surface-fixture.tsx';
import { deviceHeights, provideToShell, ReferenceSurfaceProvider, type SurfaceEntry, WorkProse } from '@ferretry/app';

// The device's one store of heights is shared by every Work text drawn without its own: each test starts from none.
afterEach(() => deviceHeights.reset());

const FENCE = '`'.repeat(3);
const TERMS = [{ term: 'cache', meaning: 'saved work' }];

/** Conversation as the shell has it: its Durian view is what `WorkProse` draws a Work text with (the real renderer, the real box). */
const conversation = (): SurfaceEntry => {
  const manifest = {
    id: 'conversation',
    title: 'conversation',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['view'],
    ui: { screens: [] },
  } as unknown as Manifest;
  return {
    id: 'conversation',
    title: 'conversation',
    core: false,
    contract: 'h-conversation',
    consumes: [],
    manifest,
    app: provideToShell(implementApp(manifest, { build: () => ({}) }), { prose: HypermediaProse }),
  };
};

const runtime = {
  surfaces: [conversation()],
  standing: () => ({ state: 'allowed' }),
  subscribe: () => () => undefined,
  appHook: () => undefined,
  linkProvision: () => undefined,
};

const prose = (text: string, terms: readonly { term: string; meaning: string }[] | undefined = TERMS): ReactElement =>
  inShell(
    <ShellContext.Provider value={{ runtime } as never}>
      <WithViewPlace place={{ daemon: 'd1', machine: 'Durian' } as never}>
        <ReferenceSurfaceProvider surface={fixture().surface}>
          <WorkProse text={text} {...(terms === undefined ? {} : { terms })} />
        </ReferenceSurfaceProvider>
      </WithViewPlace>
    </ShellContext.Provider>,
  ) as ReactElement;

/** The Work text's own box: where a reader is put when the word they were on is gone. */
const proseBox = (root: ParentNode): Element | null => root.querySelector('.flow-root[tabindex="-1"]');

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
/** The proved reference link inside an open tip, once it has been proved and drawn. */
const settledLink = async (root: ParentNode): Promise<Element | null> => {
  await settleUntil(() => tip(root)?.querySelector('a[data-fy-reference]') !== null, 'the link in the tip', interact);
  return tip(root)?.querySelector('a[data-fy-reference]') ?? null;
};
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
    expect(tip(m.container)?.textContent).toBe('cachesaved work');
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

  it('places a tip under its words, inside the prose box, from measurements (no transform)', async () => {
    const m = await draw('Warm the cache first.');
    const box = must(m.container.querySelector('.fy-hm'), 'the prose box') as HTMLElement;
    box.getBoundingClientRect = () => ({ left: 10, right: 310, width: 300, top: 100 }) as DOMRect;
    const word = must(m.container.querySelector('.fy-term__word'), 'the term');
    word.getBoundingClientRect = () => ({ left: 250, bottom: 130 }) as DOMRect;
    const proto = Element.prototype.getBoundingClientRect;
    const putRectBack = rememberOwn(Element.prototype, 'getBoundingClientRect');
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return this.classList.contains('fy-term__tip') ? ({ width: 240 } as DOMRect) : proto.call(this);
    };
    try {
      // Open, close and open again: the second opening is placed exactly like the first (the tip never measures itself shifted).
      await click(word);
      const first = (tip(m.container) as HTMLElement).style.cssText;
      await click(word);
      expect(tip(m.container)).toBeNull();
      await click(word);
      expect((tip(m.container) as HTMLElement).style.cssText).toBe(first);
    } finally {
      putRectBack();
    }
    const placed = tip(m.container) as HTMLElement;
    // 240 wide in a 300 box whose words start at 240 from its left: moved left so it ends at the box's edge.
    expect(placed.style.left).toBe('60px');
    expect(placed.style.top).toBe('34px');
    expect(placed.style.transform).toBe('');
    // It is drawn in the prose box (a block of prose cannot sit inside the sentence), as the design system's popover.
    expect(placed.parentElement).toBe(box);
    expect(placed.classList.contains('kt-popover')).toBe(true);
    await m.unmount();
  });

  it('places a tip again whenever its own size or its box changes, so it is never left where the document no longer fits (r7 #5)', async () => {
    const watching: Array<{ readonly run: () => void; readonly watched: Element[]; disconnected: boolean }> = [];
    const host = globalThis as { ResizeObserver?: unknown };
    const original = host.ResizeObserver;
    host.ResizeObserver = class {
      readonly entry: { run: () => void; watched: Element[]; disconnected: boolean };
      constructor(run: () => void) {
        this.entry = { run, watched: [], disconnected: false };
        watching.push(this.entry);
      }
      observe(element: Element): void {
        this.entry.watched.push(element);
      }
      disconnect(): void {
        this.entry.disconnected = true;
      }
    };
    const proto = Element.prototype.getBoundingClientRect;
    const putRectBack = rememberOwn(Element.prototype, 'getBoundingClientRect');
    let tipWidth = 240;
    const m = await draw('Warm the cache first.');
    try {
      const box = must(m.container.querySelector('.fy-hm'), 'the prose box') as HTMLElement;
      box.getBoundingClientRect = () => ({ left: 10, right: 310, width: 300, top: 100 }) as DOMRect;
      const word = must(m.container.querySelector('.fy-term__word'), 'the term');
      word.getBoundingClientRect = () => ({ left: 250, bottom: 130 }) as DOMRect;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        return this.classList.contains('fy-term__tip') ? ({ width: tipWidth } as DOMRect) : proto.call(this);
      };
      await click(word);
      const placed = tip(m.container) as HTMLElement;
      expect(placed.style.left).toBe('60px');
      // The tip and its box are both watched, and the watch is the tip's own.
      const mine = watching.filter(entry => entry.watched.includes(placed));
      expect(mine).toHaveLength(1);
      expect(mine[0]?.watched).toContain(box);
      // The definition arrives and the tip is another size: it is placed again, at once, from what it is now.
      tipWidth = 200;
      await interact(async () => mine[0]?.run());
      expect(placed.style.left).toBe('100px');
      // The same measurements place it where it already is (nothing is set again).
      await interact(async () => mine[0]?.run());
      expect(placed.style.left).toBe('100px');
      // Closing ends the watch.
      await click(word);
      expect(mine[0]?.disconnected).toBe(true);
    } finally {
      putRectBack();
      host.ResizeObserver = original;
    }
    await m.unmount();
  });

  it('opens and places a tip where the browser has no resize observer', async () => {
    const host = globalThis as { ResizeObserver?: unknown };
    const original = host.ResizeObserver;
    delete host.ResizeObserver;
    try {
      const m = await draw('Warm the cache first.');
      await click(must(m.container.querySelector('.fy-term__word'), 'the term'));
      expect(tip(m.container)).not.toBeNull();
      await m.unmount();
    } finally {
      host.ResizeObserver = original;
    }
  });

  it('places a tip: left of the words when it fits, never past the box on either side', () => {
    const frame = { left: 10, top: 0, width: 300 } as DOMRect;
    expect(placeTip({ left: 50, bottom: 20 } as DOMRect, frame, 100)).toEqual({ left: 40, top: 24 });
    expect(placeTip({ left: 300, bottom: 20 } as DOMRect, frame, 100).left).toBe(200);
    expect(placeTip({ left: 0, bottom: 20 } as DOMRect, frame, 100).left).toBe(0);
    expect(placeTip({ left: 50, bottom: 20 } as DOMRect, frame, 500).left).toBe(0);
  });

  it('draws the meaning as Work text: Markdown and a task reference, and no mark of the glossary inside it', async () => {
    const m = await draw('Warm the cache first.', [
      { term: 'cache', meaning: 'See **saved output** in &F12 and the cache.' },
    ]);
    await click(must(m.container.querySelector('.fy-term__word'), 'the term'));
    const open = must(tip(m.container), 'the tip');
    expect(open.querySelector('strong + .fy-work-prose strong, .fy-work-prose strong')?.textContent).toBe(
      'saved output',
    );
    expect(open.textContent).not.toContain('**');
    expect(open.querySelector('a[data-fy-reference]')?.textContent).toContain('F12');
    // A term inside a tip is plain: only the sentence's own use is marked.
    expect(open.querySelector('.fy-term')).toBeNull();
    expect(words(m.container)).toEqual(['cache']);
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

  it('puts a reader who was on a term on the prose box, not another term, when the text under it is rewritten; the terms are updated in place (r5 #4)', async () => {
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
    // A rewrite is drawn from its own plain text, then its document (round 8): the word is a NEW node, the one the reader was on is gone,
    // and the text it was focused under is gone too, so the reader is on the prose box.
    expect(after).not.toBe(word);
    expect(word.isConnected).toBe(false);
    expect(document.activeElement).toBe(proseBox(m.container));
    // Any change of the text closes an open tip.
    expect(tip(m.container)).toBeNull();
    // A term is still one tap away, and Escape leaves the reader on its word again.
    after.focus();
    await click(after);
    expect(tip(m.container)).not.toBeNull();
    await key(document.activeElement as Element, 'Escape');
    expect(tip(m.container)).toBeNull();
    expect(document.activeElement).toBe(after);
    await m.unmount();
  });

  it('leaves the reader on the same term while the text is the same: only a rewrite moves focus', async () => {
    const m = await draw('Use the cache today.');
    const word = must(m.container.querySelector('.fy-term__word'), 'the term') as HTMLElement;
    word.focus();
    await redraw(
      m,
      'Use the cache today.',
      () => true,
      TERMS.map(entry => ({ ...entry })),
    );
    expect(document.activeElement).toBe(word);
    await m.unmount();
  });

  it('moves a reader off a term when the words around it are rewritten, rather than keep them on a node that may now be another term', async () => {
    const m = await draw('Use the cache today.');
    const word = must(m.container.querySelector('.fy-term__word'), 'the term') as HTMLElement;
    word.focus();
    await redraw(
      m,
      'Please use the cache tomorrow.',
      root => (root.textContent ?? '').includes('tomorrow') && root.querySelector('.fy-term__word') !== null,
    );
    // The rewrite is read afresh (round 8): the word is a new node, and the reader is not left on the old one.
    expect(must(m.container.querySelector('.fy-term__word'), 'the term after')).not.toBe(word);
    expect(document.activeElement).toBe(proseBox(m.container));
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

  const BOTH = [
    { term: 'cache', meaning: 'saved work' },
    { term: 'disk', meaning: 'slow storage' },
  ];
  const tipOf = (root: ParentNode): string | null | undefined => tip(root)?.getAttribute('data-card-term-tip');

  it('closes an open tip when the term under it is rewritten: it never opens another term in its place', async () => {
    const m = await draw('Open the cache before work.', BOTH);
    await click(must(m.container.querySelector('.fy-term__word'), 'cache'));
    expect(tipOf(m.container)).toBe('cache');
    await redraw(m, 'Open the disk before work.', root => (root.textContent ?? '').includes('disk'), BOTH);
    expect(words(m.container)).toEqual(['disk']);
    expect(tip(m.container)).toBeNull();
    await m.unmount();
  });

  it('closes an open tip when words with a term are put ahead of it: it does not move to the other term', async () => {
    const m = await draw('Open the disk before work.', BOTH);
    await click(must(m.container.querySelector('.fy-term__word'), 'disk'));
    expect(tipOf(m.container)).toBe('disk');
    await redraw(
      m,
      'Warm the cache, then open the disk before work.',
      root => (root.textContent ?? '').includes('Warm'),
      BOTH,
    );
    expect(words(m.container)).toEqual(['cache', 'disk']);
    expect(tip(m.container)).toBeNull();
    // And it stays closed when the text comes back to what it was.
    await redraw(m, 'Open the disk before work.', root => !(root.textContent ?? '').includes('Warm'), BOTH);
    expect(tip(m.container)).toBeNull();
    await m.unmount();
  });

  it('never sends keyboard focus to a different term: a rewrite that puts another term ahead leaves focus on the prose box (r5 #4)', async () => {
    const m = await draw('Open the disk before work.', BOTH);
    const disk = must(m.container.querySelector('.fy-term__word'), 'disk') as HTMLElement;
    disk.focus();
    await click(disk);
    expect(tipOf(m.container)).toBe('disk');
    await redraw(
      m,
      'Warm the cache, then open the disk before work.',
      root => (root.textContent ?? '').includes('Warm'),
      BOTH,
    );
    // Durian drew the first term of the new text into the old node: that is now `cache`, and it must not hold focus.
    expect(words(m.container)).toEqual(['cache', 'disk']);
    expect(document.activeElement?.classList.contains('fy-term__word')).toBe(false);
    expect(document.activeElement).toBe(proseBox(m.container));
    expect(tip(m.container)).toBeNull();
    await m.unmount();
  });

  it('puts a reader on the prose box, not the page body, when the focused term is gone from the rewrite (r6 #3: cache → computer)', async () => {
    const m = await draw('Warm the cache first.');
    const word = must(m.container.querySelector('.fy-term__word'), 'cache') as HTMLElement;
    word.focus();
    await click(word);
    expect(tip(m.container)).not.toBeNull();
    expect(document.activeElement).toBe(word);
    await redraw(m, 'Warm the computer first.', root => (root.textContent ?? '').includes('computer'));
    expect(words(m.container)).toEqual([]);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(proseBox(m.container));
    expect(tip(m.container)).toBeNull();
    await m.unmount();
  });

  it('puts a reader on the prose box when the proved link they were on, inside the open tip, goes with the rewrite (r6 #3: &F12 in the tip)', async () => {
    const m = await draw('Warm the cache first.', [{ term: 'cache', meaning: 'See &F12.' }]);
    await click(must(m.container.querySelector('.fy-term__word'), 'cache'));
    const link = must(await settledLink(m.container), 'the proved link in the tip') as HTMLElement;
    link.focus();
    expect(document.activeElement).toBe(link);
    await redraw(m, 'Warm the disk first.', root => (root.textContent ?? '').includes('disk'), [
      { term: 'cache', meaning: 'See &F12.' },
    ]);
    expect(tip(m.container)).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(proseBox(m.container));
    await m.unmount();
  });

  it('leaves a reader alone who had already left the prose: a rewrite never takes focus from the page body or another control', async () => {
    const m = await draw('Warm the cache first.');
    const word = must(m.container.querySelector('.fy-term__word'), 'cache') as HTMLElement;
    word.focus();
    word.blur();
    await redraw(m, 'Warm the computer first.', root => (root.textContent ?? '').includes('computer'));
    expect(document.activeElement).toBe(document.body);
    const outside = document.createElement('button');
    document.body.append(outside);
    const again = await draw('Warm the cache first.');
    must(again.container.querySelector('.fy-term__word'), 'cache again').dispatchEvent(
      new FocusEvent('focusin', { bubbles: true }),
    );
    outside.focus();
    await redraw(again, 'Warm the computer first.', root => (root.textContent ?? '').includes('computer'));
    expect(document.activeElement).toBe(outside);
    outside.remove();
    await again.unmount();
    await m.unmount();
  });

  it('closes an open tip when the glossary changes under it', async () => {
    const m = await draw('Warm the cache and the disk.', BOTH);
    await click(must(m.container.querySelector('[data-fy-term="cache"] button'), 'cache'));
    await redraw(m, 'Warm the cache and the disk.', () => true, [
      { term: 'database', meaning: 'stored records' },
      ...BOTH,
    ]);
    expect(tip(m.container)).toBeNull();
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
