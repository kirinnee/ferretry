import { describe, test } from 'bun:test';
import should from 'should';
import {
  findReferences,
  formatReference,
  parseReferenceHref,
  parseReferenceToken,
  referenceHref,
  referenceIdentity,
  referenceTitle,
  remarkReferences,
  resolveReference,
  revalidateReference,
} from '../../../src/references/grammar.ts';

interface MdTree {
  type: string;
  value?: string;
  url?: string;
  children?: MdTree[];
}

const paragraph = (value: string): MdTree => ({
  type: 'root',
  children: [{ type: 'paragraph', children: [{ type: 'text', value }] }],
});
const kids = (tree: MdTree): MdTree[] => tree.children?.[0]?.children ?? [];

describe('~L loop references', () => {
  test('~L12 parses to a loop reference', () => {
    should(parseReferenceToken('~L12')).eql({ kind: 'loop', id: 'L12' });
    should(formatReference({ kind: 'loop', id: 'L12' })).equal('~L12');
  });

  test('only a canonical id is a loop reference', () => {
    for (const bad of ['~L0', '~l12', '~12', '~L012', '~L12a', '~L', '~', '~L1234567890'])
      should(parseReferenceToken(bad)).equal(null);
  });

  test('it is found in prose at a boundary, and not inside a word or a path', () => {
    should(findReferences('see ~L12, then ~L3.').map(match => match.raw)).eql(['~L12', '~L3']);
    should(findReferences('a~L12')).eql([]);
    should(findReferences('cd ~/L12')).eql([]);
    should(findReferences('(~L12)').map(match => match.raw)).eql(['~L12']);
  });

  test('unproved, it renders inert: the text is left exactly as written', () => {
    const tree = paragraph('Loop ~L12 is on.');
    remarkReferences({ resolvers: {} })(tree);
    should(kids(tree)).eql([{ type: 'text', value: 'Loop ~L12 is on.' }]);
    should(resolveReference({ kind: 'loop', id: 'L12' }, {})).equal(null);
    // A resolver that throws or answers no is the same: prose.
    should(resolveReference({ kind: 'loop', id: 'L12' }, { loop: () => false })).equal(null);
    should(
      resolveReference(
        { kind: 'loop', id: 'L12' },
        {
          loop: () => {
            throw new Error('down');
          },
        },
      ),
    ).equal(null);
  });

  test('proved by a loop resolver, it becomes a link that round-trips through its envelope', () => {
    const resolvers = { loop: (id: string) => id === 'L12' };
    const tree = paragraph('Loop ~L12 is on.');
    remarkReferences({ resolvers })(tree);
    const link = kids(tree).find(node => node.type === 'link');
    should(link?.url?.startsWith('#fy-reference?')).equal(true);
    const resolved = resolveReference({ kind: 'loop', id: 'L12' }, resolvers);
    should(resolved).eql({ kind: 'loop', id: 'L12' });
    if (!resolved) return;
    should(parseReferenceHref(referenceHref(resolved))).eql(resolved);
    should(referenceIdentity(resolved)).equal('loop:L12');
    should(referenceTitle(resolved)).equal('Open loop ~L12');
    should(revalidateReference(resolved, resolvers)).eql(resolved);
    should(revalidateReference(resolved, { loop: () => false })).equal(null);
  });

  test('an envelope that is embellished or malformed is refused', () => {
    should(parseReferenceHref('#fy-reference?kind=loop&id=L12&x=1')).equal(null);
    should(parseReferenceHref('#fy-reference?kind=loop&id=l12')).equal(null);
    should(parseReferenceHref('#fy-reference?kind=loop')).equal(null);
  });
});
