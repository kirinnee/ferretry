/** `withTerms`: a task's glossary over Durian's parsed tree, as its own host inline. */
import { describe, expect, it } from 'bun:test';
import { parse } from 'durian-hypermedia';
import { configureDurian } from '../../../../app/hypermedia/durian.ts';
import { glossaryInline } from '../../../../app/hypermedia/glossary-term.tsx';
import { usableTerms, withTerms } from '../../../../app/hypermedia/with-terms.ts';

configureDurian();

const inline = glossaryInline([{ term: 'cache', meaning: 'saved work' }]);
if (inline === null) throw new Error('the glossary has a term');

type Node = { t: string; v?: string; text?: string; name?: string; c?: Node[] };
const inlinesOf = (md: string): Node[] => {
  const doc = withTerms(parse(md, { frontMatter: false }), inline, 'e1');
  const block = doc.blocks[0] as unknown as { md: { c: Node[] }[] };
  return block.md[0]?.c ?? [];
};

describe('withTerms', () => {
  it('splits a text node at each use and names the glossary’s inline for the component', () => {
    const out = inlinesOf('Warm the cache, then the cache.');
    expect(out.map(node => node.t)).toEqual(['text', 'ref', 'text', 'ref', 'text']);
    expect(out.filter(node => node.t === 'ref').every(node => node.name === inline.name)).toBe(true);
    expect(out.map(node => node.text ?? node.v).join('')).toBe('Warm the cache, then the cache.');
  });

  it('reads a run of text that an escape split as one text, and leaves a text with no term as it was', () => {
    expect(inlinesOf('the ca\\*che\\* and the cache').filter(node => node.t === 'ref').length).toBe(1);
    const plain = inlinesOf('nothing here');
    expect(plain.map(node => node.t)).toEqual(['text']);
  });

  it('does not change the document it was given', () => {
    const doc = parse('Warm the cache.', { frontMatter: false });
    const before = JSON.stringify(doc.blocks);
    withTerms(doc, inline, 'e1');
    expect(JSON.stringify(doc.blocks)).toBe(before);
  });

  it('keeps the first of two terms that differ only by case, and the longest first', () => {
    expect(
      usableTerms([
        { term: 'a', meaning: '1' },
        { term: 'A', meaning: '2' },
        { term: ' longer ', meaning: '3' },
        { term: '', meaning: '4' },
      ]),
    ).toEqual([
      { term: 'longer', meaning: '3' },
      { term: 'a', meaning: '1' },
    ]);
  });
});

describe('withTerms inside containers', () => {
  const paragraph = { type: 'markdown', md: [{ t: 'p', c: [{ t: 'text', v: 'a cache here' }] }] };
  const kinds = (doc: ReturnType<typeof withTerms>): string =>
    JSON.stringify(doc.blocks)
      .match(/"t":"ref"/gu)
      ?.length.toString() ?? '0';

  it('reads the prose in tabs, accordions and human segments, and leaves a part alone', () => {
    const doc = {
      source: '',
      blocks: [
        { type: 'tabs', items: [{ body: [paragraph] }] },
        { type: 'accordion', items: [{ body: [paragraph] }] },
        { type: 'human', body: [paragraph] },
        { type: 'terminal', lines: [{ t: 'out', v: 'cache' }] },
      ],
    } as unknown as Parameters<typeof withTerms>[0];
    expect(kinds(withTerms(doc, inline, 'e1'))).toBe('3');
  });
});
