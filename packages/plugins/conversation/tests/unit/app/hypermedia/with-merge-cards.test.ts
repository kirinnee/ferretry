/** Where a merge card may stand: a ferret's own paragraph, and none of the places it puts other people's words. */
import { describe, expect, it } from 'bun:test';
import { type Document, parse } from 'durian-hypermedia';
import { configureDurian } from '../../../../app/hypermedia/durian.ts';
import { MERGE_CARD_BLOCK, withMergeCards } from '../../../../app/hypermedia/with-merge-cards.ts';
import { withReferences } from '../../../../app/hypermedia/with-references.ts';

configureDurian();

const TOKEN = '%merge:octo/demo#7';
const read = (md: string): Document => withMergeCards(withReferences(parse(md, { frontMatter: false })));
const cards = (doc: Document): unknown[] => {
  const found: unknown[] = [];
  JSON.stringify(doc.blocks, (_key, value: unknown) => {
    const block = value as { type?: unknown; name?: unknown; data?: unknown } | null;
    if (block?.type === 'host' && block.name === MERGE_CARD_BLOCK) found.push(block.data);
    return value;
  });
  return found;
};

describe('withMergeCards', () => {
  it('alone in a paragraph it is a card, between the words around it', () => {
    const doc = read(`Done and reviewed.\n\n${TOKEN}\n\nTell me when.`);
    expect(doc.blocks.map(block => (block.type === 'host' ? block.name : block.type))).toEqual([
      'markdown',
      MERGE_CARD_BLOCK,
      'markdown',
    ]);
    expect(cards(doc)).toEqual([{ repo: 'octo/demo', number: 7, text: TOKEN }]);
  });

  it('two lines of tokens are two cards', () => {
    expect(cards(read(`${TOKEN}\n%merge:octo/demo#8`))).toHaveLength(2);
  });

  it.each([
    ['in a sentence', `Please merge ${TOKEN} now.`],
    ['at the end of a line of words', `It is ready:\n${TOKEN}`],
    ['in a quote', `> ${TOKEN}`],
    ['in a line that goes on a quote', `> The issue says:\n${TOKEN}`],
    ['in a callout', `> **Note:**\n>\n> ${TOKEN}`],
    ['in a list', `- ${TOKEN}`],
    ['in a table', `| a |\n| - |\n| ${TOKEN} |`],
    ['in a heading', `# ${TOKEN}`],
    ['in a code span', `\`${TOKEN}\``],
    ['in a fence', `\`\`\`\n${TOKEN}\n\`\`\``],
    ['in indented code', `    ${TOKEN}`],
    ['in a tab', `:::tabs\n## One\n\n${TOKEN}\n:::`],
    ['in a part only a person sees', `:::human\n${TOKEN}\n:::`],
    ['in bold', `**${TOKEN}**`],
    ['with its sign escaped', `\\${TOKEN}`],
    ['in raw HTML', `<div>\n\n${TOKEN}</div>`],
    ['a pull request that is not a merge token', '%pull:octo/demo#7'],
  ])('%s it is no card', (_name, md) => {
    expect(cards(read(md))).toEqual([]);
  });

  it('no fence a ferret writes is one', () => {
    expect(cards(read(`\`\`\`${MERGE_CARD_BLOCK}\n${TOKEN}\n\`\`\``))).toEqual([]);
  });

  it('a document without one is the same document, and the input is not changed', () => {
    const plain = withReferences(parse('Hello :zelda', { frontMatter: false }));
    expect(withMergeCards(plain)).toBe(plain);
    const doc = withReferences(parse(TOKEN, { frontMatter: false }));
    const before = JSON.stringify(doc.blocks);
    withMergeCards(doc);
    expect(JSON.stringify(doc.blocks)).toBe(before);
  });
});
