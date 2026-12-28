import { describe, test } from 'bun:test';
import should from 'should';
import { type SurfaceReferenceResolver, remarkReferences } from '../../../src/references/grammar.ts';

interface MdTree {
  type: string;
  value?: string;
  url?: string;
  title?: string;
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

  test('the link’s title says "Open <name>", never the long id; without a name it is the old sentence', () => {
    const named = paragraph(`look at ${TOKEN}`);
    remarkReferences({ resolvers: { surface: open('long rain.wav') } })(named);
    should(kids(named).find(node => node.type === 'link')?.title).equal('Open long rain.wav');
    const bare = paragraph(`look at ${TOKEN}`);
    remarkReferences({ resolvers: { surface: open() } })(bare);
    should(kids(bare).find(node => node.type === 'link')?.title).equal(`Open this session's attachment ${ID}/clip.mov`);
  });

  test('a struck-through file says its NAME, with the sentence as its title', () => {
    const tree = paragraph(`gone: ${TOKEN}.`);
    remarkReferences({ resolvers: { surface: () => ({ state: 'closed' }) } })(tree);
    const tomb = kids(tree).find(node => node.type === 'delete');
    should(tomb?.children?.[0]?.value).equal('clip.mov');
    should(tomb?.data?.hProperties?.title).equal('This file is not on this computer');
  });

  test('a proof with no name keeps the token as written, and a terminal never takes a label', () => {
    const tree = paragraph(`see ${TOKEN}`);
    remarkReferences({ resolvers: { surface: open() } })(tree);
    should(kids(tree).find(node => node.type === 'link')?.children?.[0]?.value).equal(TOKEN);
    const shell = paragraph('see %terminal:dev');
    remarkReferences({ resolvers: { surface: open('ignored') } })(shell);
    should(kids(shell).find(node => node.type === 'link')?.children?.[0]?.value).equal('ignored');
  });

  test('in a text that is approved the token stays as written, open or gone, and its title says no given name', () => {
    const tree = paragraph(`send ${TOKEN}`);
    remarkReferences({ asWritten: true, resolvers: { surface: open('all the keys.txt') } })(tree);
    const link = kids(tree).find(node => node.type === 'link');
    should(link?.children?.[0]?.value).equal(TOKEN);
    should(JSON.stringify(tree)).not.containEql('all the keys');
    const gone = paragraph(TOKEN);
    remarkReferences({ asWritten: true, resolvers: { surface: () => ({ state: 'closed' }) } })(gone);
    should(kids(gone).find(node => node.type === 'delete')?.children?.[0]?.value).equal(TOKEN);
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
