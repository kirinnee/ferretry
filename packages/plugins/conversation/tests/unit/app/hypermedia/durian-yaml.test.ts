/**
 * r12 H1 → H8 fix — THE ONLY YAML READ IN A MESSAGE IS A LIST OF REFERENCES. Durian's parser reaches its YAML parser for a front matter
 * block (this app reads none), a chart fence's data (every chart fence is held as code) and a references list that the text cites; no
 * other part of a message does. So the host setting reads that one shape and refuses the rest, and the bounded YAML reader (`@ferretry/std/yaml`, ~29 KB gzip) is not in the message path at all.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { parse, setYamlParser, VERSION } from 'durian-markdown';
import { readReferenceList } from '../../../../contract/cited-references.ts';
import { configureDurian } from '../../../../app/hypermedia/durian.ts';
import { readMessage } from '../../../../app/hypermedia/parse-message.ts';
import { durianBuild } from '../../../../app/vite-durian.ts';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');

/** One message with every part Ferretry draws, and the two it holds as code. */
const EVERY_PART = [
  '# A message',
  fence('terminal', '$ echo hi', 'hi'),
  fence('filetree', 'app/', '  main.ts  (new)'),
  fence('editor', 'file: a.ts', '---', 'const a = 1;'),
  fence('tierlist', 'S: [a, b]', 'A: [c]'),
  fence('alignment', 'x: [low, high]', 'y: [cheap, dear]', 'items:', '  - name: one', '    at: [0.2, 0.7]'),
  fence('mermaid', 'flowchart LR', '  A --> B'),
  fence('animation', 'array a: 5 2 8 1', '@step They swap.', 'swap a.0 a.1'),
  [':::tabs', '#### Node', 'npm i', '#### Python', 'pip install', ':::'].join('\n'),
  [':::accordion', '#### One', 'first', ':::'].join('\n'),
  fence(
    'chart',
    'kind: line',
    'x: { label: step, values: [1, 2, 3] }',
    'series:',
    '  - name: calls',
    '    data: [1, 2, 3]',
  ),
  fence('codewalk', 'file: a.ts'),
  // Not cited, so not a list: code.
  fence('references', '- id: smith2020', '  title: A paper'),
].join('\n\n');

beforeAll(() => {
  configureDurian();
});
afterAll(() => setYamlParser(null));

/** Every YAML text Durian asks for while the app reads `text`. (`readMessage` sets its own parser first, so the spy goes in at the parse.) */
function yamlReadFor(text: string): readonly string[] {
  const read: string[] = [];
  const spied = ((held: string, options?: Parameters<typeof parse>[1]) => {
    setYamlParser(asked => {
      read.push(asked.trim());
      return readReferenceList(asked);
    });
    return parse(held, options);
  }) as typeof parse;
  expect(readMessage(text, 'yaml-', false, spied)).not.toBeNull();
  configureDurian();
  return [...new Set(read)];
}

describe('configureDurian', () => {
  it('is the pinned release (no later API under us)', () => {
    expect(VERSION).toBe(durianBuild.pin.tag.slice(1));
  });

  it('no part of a message reaches a YAML parser', () => {
    expect(yamlReadFor(EVERY_PART)).toEqual([]);
  });

  it('but a list of references that the text cites, and only that text of it', () => {
    expect(yamlReadFor(`${EVERY_PART}\n\nAs shown [@smith2020].`)).toEqual(["- id: 'smith2020'\n  title: 'A paper'"]);
  });

  it('refuses when something else does reach it: a forced front matter is a problem, never data', () => {
    const doc = parse('---\ntitle: A title\n---\n\n# Body\n');
    expect(doc.frontMatter).not.toEqual({ title: 'A title' });
    expect(doc.problems.length).toBeGreaterThan(0);
  });

  it('refuses a chart Durian were asked to read: it is not drawn from the data', () => {
    const doc = parse(fence('chart', 'kind: line', 'series:', '  - name: calls', '    data: [1, 2, 3]'));
    expect(doc.blocks[0]).not.toMatchObject({ type: 'chart', chart: { kind: 'line' } });
  });
});
