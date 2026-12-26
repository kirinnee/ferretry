import { describe, test } from 'bun:test';
import should from 'should';
import { type SurfaceReferenceResolver, remarkReferences } from '../../../src/references/grammar.ts';

interface MdTree {
  type: string;
  value?: string;
  url?: string;
  children?: MdTree[];
  data?: { hProperties?: Record<string, string> };
}

const ID = `att_${'ab'.repeat(32)}`;
const TOKEN = `%attachment:${ID}/clip.mov`;
const paragraph = (value: string): MdTree => ({
  type: 'root',
  children: [{ type: 'paragraph', children: [{ type: 'text', value }] }],
});
const kids = (tree: MdTree): MdTree[] => tree.children?.[0]?.children ?? [];
const open =
  (label?: string): SurfaceReferenceResolver =>
  lookup => ({
    state: 'open',
    daemonId: 'd1',
    sessionId: 'F1',
    surface: lookup.surface,
    key: lookup.key,
    ...(label === undefined ? {} : { label }),
  });

describe('%attachment: chips carry the file’s own name', () => {
  test('a proved file draws as a link whose text is the file’s NAME, not the token with its long id', () => {
    const tree = paragraph(`look at ${TOKEN} please`);
    remarkReferences({ resolvers: { surface: open('My clip (1).mov') } })(tree);
    const link = kids(tree).find(node => node.type === 'link');
    should(link?.children?.[0]?.value).equal('My clip (1).mov');
    should(link?.url?.startsWith('#fy-reference?')).equal(true);
  });

  test('a proof with no name keeps the token as written, and a terminal never takes a label', () => {
    const tree = paragraph(`see ${TOKEN}`);
    remarkReferences({ resolvers: { surface: open() } })(tree);
    should(kids(tree).find(node => node.type === 'link')?.children?.[0]?.value).equal(TOKEN);
    const shell = paragraph('see %terminal:dev');
    remarkReferences({ resolvers: { surface: open('ignored') } })(shell);
    should(kids(shell).find(node => node.type === 'link')?.children?.[0]?.value).equal('ignored');
  });

  test('a name with control characters is cleaned and one that is blank is no name', () => {
    const cleaned = paragraph(TOKEN);
    remarkReferences({ resolvers: { surface: open('a\u0000b\nc') } })(cleaned);
    should(kids(cleaned).find(node => node.type === 'link')?.children?.[0]?.value).equal('a b c');
    const blank = paragraph(TOKEN);
    remarkReferences({ resolvers: { surface: open('  \n ') } })(blank);
    should(kids(blank).find(node => node.type === 'link')?.children?.[0]?.value).equal(TOKEN);
  });

  test('a file that is not on this computer is a struck-through chip with its own sentence', () => {
    const tree = paragraph(`gone ${TOKEN}`);
    remarkReferences({ resolvers: { surface: () => ({ state: 'closed' }) } })(tree);
    const struck = kids(tree).find(node => node.type === 'delete');
    should(struck?.data?.hProperties?.title).equal('This file is not on this computer');
  });
});
