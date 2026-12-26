/**
 * NO READER EVER SEES THE WORD WE GIVE A FENCE FOR DURIAN (`contract/durian-fences.ts`). Durian's line scan finds a fence where Markdown
 * finds an indented block, a code span, or the inside of an HTML element, so the renamed word can end up in any string of a document.
 * Read here: every fence word in every place a fence line can stand and round every kind of body, every document of this repository, and
 * Durian's own fixtures.
 */
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PLAIN_FENCE_WORDS } from '../../../../contract/durian-fences.ts';
import { readMessage } from '../../../../app/hypermedia/parse-message.ts';

const HIDDEN = 'fy-as-code';
const FENCE = '`'.repeat(3);
const WORDS = [...PLAIN_FENCE_WORDS, 'svg', 'interactive', 'json explore', 'references'];

/** Where a fence line can stand; `word` is its info string. */
const PLACES: Readonly<Record<string, (word: string) => string>> = {
  plain: word => `Before.\n\n${FENCE}${word}\n- a\n+ b\n${FENCE}\n\nAfter.`,
  'indented by four': word => `Before.\n\n    ${FENCE}${word}\n    - a\n    ${FENCE}\n\nAfter.`,
  'indented under a line of text': word => `Before:\n    ${FENCE}${word}\n    - a\n    ${FENCE}\nAfter.`,
  'inside details with no blank line': word =>
    `<details>\n<summary>More</summary>\n${FENCE}${word}\n- a\n${FENCE}\n</details>`,
  'inside an HTML block': word => `<div>\n  ${FENCE}${word}\n  - a\n  ${FENCE}\n</div>`,
  'in a list': word =>
    `- item\n\n  ${FENCE}${word}\n  - a\n  ${FENCE}\n- next\n      ${FENCE}${word}\n      a\n      ${FENCE}`,
  'in a quote': word => `> ${FENCE}${word}\n> - a\n> ${FENCE}\n>\n>     ${FENCE}${word}`,
  'with tildes': word => `~~~${word}\n- a\n~~~`,
  'never closed': word => `Before.\n\n${FENCE}${word}\n- a\n`,
  'closed by another indent': word => `1. one\n   ${FENCE}${word}\n- a\n${FENCE}\n\nAfter.`,
  'in a human segment': word => `:::human\n${FENCE}${word}\n- a\n${FENCE}\n:::`,
  'in text for another agent': word => `${FENCE}terminal\n$ ls\n${FENCE}\n:::llm\n${FENCE}${word}\n- a\n${FENCE}\n:::`,
  'in a tab': word => `:::tabs\n@tab One\n${FENCE}${word}\n- a\n${FENCE}\n:::`,
  'in an unknown container': word => `:::note\n${FENCE}${word}\n- a\n${FENCE}\n:::`,
};

/** What stands in such a fence in an old message: a change, a request, a picture, a diagram, data. */
const BODIES = [
  '- a\n+ b',
  'GET /x HTTP/1.1\nHost: y',
  '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>',
  'flowchart LR\n  A --> B',
  '{"a": [1, 2]}',
  'x: 1\ny: [2, 3]',
  '- id: a\n  title: b',
];

const drawn = (text: string, arriving = false): string =>
  JSON.stringify(readMessage(text, 'p-', arriving, undefined, true)?.doc ?? null);

describe('the word a fence is given for Durian', () => {
  for (const [place, write] of Object.entries(PLACES))
    it(`is in no string of a document: ${place}`, () => {
      for (const word of WORDS) {
        const read = drawn(write(word));
        expect(read).not.toBe('null');
        expect({ word, shown: read.includes(HIDDEN) }).toEqual({ word, shown: false });
        expect({ word, written: read.includes(word.split(' ')[0] as string) }).toEqual({ word, written: true });
      }
    });

  it('stays as it is in a message that holds the same word itself', () => {
    expect(drawn(`The word ${HIDDEN}-diff.\n\n${FENCE}diff\n- a\n${FENCE}`)).toContain(`The word ${HIDDEN}-diff.`);
  });

  it('is in no document of this repository and in no fixture of Durian, as they are drawn', () => {
    const root = join(import.meta.dir, '../../../../../../..');
    const durian = dirname(
      createRequire(join(import.meta.dir, '../../../../package.json')).resolve('durian-markdown/package.json'),
    );
    const texts = [
      ...['*.md', '{docs,packages,.claude}/**/*.md']
        .flatMap(pattern => [...new Bun.Glob(pattern).scanSync({ cwd: root, dot: true })])
        .filter(path => !path.includes('node_modules'))
        .map(path => join(root, path)),
      ...['format', 'hostile'].flatMap(kind =>
        readdirSync(join(durian, 'fixtures', kind)).map(name => join(durian, 'fixtures', kind, name)),
      ),
    ].map(path => ({ path, text: readFileSync(path, 'utf8') }));
    expect(texts.length).toBeGreaterThan(200);
    for (const word of [...WORDS, 'mermaid', 'mermaid title=x', 'ts title="a.ts"', 'text', ''])
      BODIES.forEach((body, at) => {
        texts.push({ path: `${word} ${at}`, text: `Before.\n\n${FENCE}${word}\n${body}\n${FENCE}\n\nAfter.` });
      });
    const ours = texts.filter(({ text }) => !text.includes(HIDDEN));
    expect(ours.filter(({ text }) => drawn(text).includes(HIDDEN)).map(({ path }) => path)).toEqual([]);
    // And while such a text is still being written: cut inside the first word of a fence, after it, and inside the fence.
    const cuts = (text: string): number[] =>
      [...text.matchAll(/^[ >]*(?:`{3,}|~{3,})[a-z]+/gmu)].slice(0, 4).flatMap(({ index, 0: line }) => {
        const end = index + line.length;
        return [end - 1, end, end + 1, end + 25];
      });
    const partial = ours.flatMap(({ path, text }) => cuts(text).map(cut => ({ path, cut, text: text.slice(0, cut) })));
    expect(partial.length).toBeGreaterThan(200);
    expect(
      partial.filter(each => drawn(each.text, true).includes(HIDDEN)).map(({ path, cut }) => `${path}:${cut}`),
    ).toEqual([]);
  });

  it('draws no part of a fence that is still being written: its text is code', () => {
    for (const word of ['terminal', 'alignment', 'filetree', 'editor', 'tierlist', 'mermaid', 'references']) {
      const read = readMessage(`Before.\n\n${FENCE}${word}\n$ one\n`, 'p-', true)?.doc;
      expect({ word, kinds: read?.blocks.map(block => block.type) }).toEqual({ word, kinds: ['markdown'] });
    }
  });
});
