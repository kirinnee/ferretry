/** Where a live box (a merge card, a task) may stand: a ferret's own paragraph, and none of the places it puts other people's words. */
import { describe, expect, it } from 'bun:test';
import { type Document, parse } from 'durian-markdown';
import { configureDurian } from '../../../../app/hypermedia/durian.ts';
import { MERGE_CARD_BLOCK, TASK_BOX_BLOCK, withLiveBoxes } from '../../../../app/hypermedia/with-live-boxes.ts';
import { withReferences } from '../../../../app/hypermedia/with-references.ts';

configureDurian();

const TOKEN = '%merge:octo/demo#7';
const read = (md: string): Document => withLiveBoxes(withReferences(parse(md, { frontMatter: false })));
const cards = (doc: Document, name = MERGE_CARD_BLOCK): unknown[] => {
  const found: unknown[] = [];
  JSON.stringify(doc.blocks, (_key, value: unknown) => {
    const block = value as { type?: unknown; name?: unknown; data?: unknown } | null;
    if (block?.type === 'host' && block.name === name) found.push(block.data);
    return value;
  });
  return found;
};

describe('a merge card', () => {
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
    expect(withLiveBoxes(plain)).toBe(plain);
    const doc = withReferences(parse(TOKEN, { frontMatter: false }));
    const before = JSON.stringify(doc.blocks);
    withLiveBoxes(doc);
    expect(JSON.stringify(doc.blocks)).toBe(before);
  });
});

describe('a live task', () => {
  const tasks = (md: string): unknown[] => cards(read(md), TASK_BOX_BLOCK);
  it('alone in a paragraph it is the task, or the tasks under one, between the words around it', () => {
    const doc = read('Two are left.\n\n[[task:F12]]\n\n[[board:f7 "What is left"]]\n\nTell me.');
    expect(doc.blocks.map(block => (block.type === 'host' ? block.name : block.type))).toEqual([
      'markdown',
      TASK_BOX_BLOCK,
      TASK_BOX_BLOCK,
      'markdown',
    ]);
    expect(cards(doc, TASK_BOX_BLOCK)).toEqual([
      { shows: { kind: 'card', id: 'F12' }, text: '[[task:F12]]' },
      { shows: { kind: 'children', parent: 'F7' }, text: '[[board:f7 "What is left"]]' },
    ]);
  });

  it.each([
    ['in a sentence', 'See [[task:F12]] first.'],
    ['in a quote', '> [[task:F12]]'],
    ['in a list', '- [[task:F12]]'],
    ['in a code span', '`[[task:F12]]`'],
    ['in a fence', '```\n[[task:F12]]\n```'],
    ['as a fence', '```task\n&F12\n```'],
    ['under the name of the block itself', `\`\`\`${TASK_BOX_BLOCK}\n&F12\n\`\`\``],
    ['in a tab', ':::tabs\n## One\n\n[[task:F12]]\n:::'],
    ['two on one line', '[[task:F12]] [[task:F13]]'],
    ['that names no task', '[[task:tomorrow]]'],
    ['of another kind', '[[note:F12]]'],
  ])('%s it is no box', (_name, md) => {
    expect(tasks(md)).toEqual([]);
  });
});
