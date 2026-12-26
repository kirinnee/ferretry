/**
 * NO READER EVER SEES THE WORD WE GIVE A FENCE FOR DURIAN (`contract/durian-fences.ts`). Durian's line scan finds a fence where Markdown
 * finds an indented block, a code span, or the inside of an HTML element, so the renamed word can end up in any string of a document.
 * Read here: every fence word in every place a fence line can stand and round every kind of body, every document of this repository, and
 * Durian's own fixtures.
 */
import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

const ROOT = join(import.meta.dir, '../../../../../../..');
const DURIAN = dirname(
  createRequire(join(import.meta.dir, '../../../../package.json')).resolve('durian-markdown/package.json'),
);
const samples = (folder: string): readonly string[] =>
  existsSync(folder)
    ? readdirSync(folder)
        .filter(name => name.endsWith('.dh.md'))
        .map(name => join(folder, name))
    : [];

interface Old {
  readonly path: string;
  readonly text: string;
}
/** Every document of this repository and every fixture of Durian's format. */
const DOCUMENTS: readonly Old[] = [
  ...['*.md', '{docs,packages,.claude}/**/*.md']
    .flatMap(pattern => [...new Bun.Glob(pattern).scanSync({ cwd: ROOT, dot: true })])
    .filter(path => !path.includes('node_modules'))
    .map(path => join(ROOT, path)),
  ...['format', 'hostile'].flatMap(kind => samples(join(DURIAN, 'fixtures', kind))),
].map(path => ({ path, text: readFileSync(path, 'utf8') }));
const OLD: readonly Old[] = [
  ...DOCUMENTS,
  ...[...WORDS, 'mermaid', 'mermaid title=x', 'ts title="a.ts"', 'text', ''].flatMap(word =>
    BODIES.map((body, at) => ({
      path: `${word} ${at}`,
      text: `Before.\n\n${FENCE}${word}\n${body}\n${FENCE}\n\nAfter.`,
    })),
  ),
].filter(({ text }) => !text.includes(HIDDEN));
/** The same while such a text is still being written: cut inside the first word of a fence, after it, and inside the fence. */
const PARTIAL = OLD.flatMap(({ path, text }) =>
  [...text.matchAll(/^[ >]*(?:`{3,}|~{3,})[a-z]+/gmu)].slice(0, 4).flatMap(({ index, 0: line }) => {
    const end = index + line.length;
    return [end - 1, end, end + 1, end + 25].map(cut => ({ path, cut, text: text.slice(0, cut) }));
  }),
);
/** How many tests they are dealt into. */
const DEAL = 6;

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

  it('has the 181 fixtures of the pinned version (a bump that adds or drops one is a review)', () => {
    const parts = readdirSync(join(DURIAN, 'src/parts')).flatMap(name =>
      samples(join(DURIAN, 'src/parts', name, 'fixtures')),
    );
    expect({
      format: samples(join(DURIAN, 'fixtures/format')).length,
      hostile: samples(join(DURIAN, 'fixtures/hostile')).length,
      parts: parts.length,
    }).toEqual({ format: 92, hostile: 21, parts: 68 });
  });

  it('has enough old texts to say something', () => {
    expect(DOCUMENTS.length).toBeGreaterThan(200);
    expect(PARTIAL.length).toBeGreaterThan(200);
  });

  // Dealt into tests: one test that read them all took longer than a unit test may on a busy computer.
  for (let part = 0; part < DEAL; part += 1) {
    const dealt = <T>(all: readonly T[]): readonly T[] => all.filter((_, at) => at % DEAL === part);
    it(`is in no document of this repository, no fixture of Durian and no fence, as they are drawn (${part + 1} of ${DEAL})`, () => {
      expect(
        dealt(OLD)
          .filter(({ text }) => drawn(text).includes(HIDDEN))
          .map(({ path }) => path),
      ).toEqual([]);
    });
    it(`is in none of them while it is still being written (${part + 1} of ${DEAL})`, () => {
      expect(
        dealt(PARTIAL)
          .filter(each => drawn(each.text, true).includes(HIDDEN))
          .map(({ path, cut }) => `${path}:${cut}`),
      ).toEqual([]);
    });
  }

  it('draws no part of a fence that is still being written: its text is code', () => {
    for (const word of ['terminal', 'alignment', 'filetree', 'editor', 'tierlist', 'mermaid', 'references']) {
      const read = readMessage(`Before.\n\n${FENCE}${word}\n$ one\n`, 'p-', true)?.doc;
      expect({ word, kinds: read?.blocks.map(block => block.type) }).toEqual({ word, kinds: ['markdown'] });
    }
  });
});
