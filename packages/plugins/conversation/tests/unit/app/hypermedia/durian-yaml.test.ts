/**
 * WHAT READS YAML IN A MESSAGE: a chart's data, by the repository's bounded reader, and a list of references the text cites, by the reader that
 * decides whether it is one. No other part of a message reaches a YAML parser, and a front matter block never does (this app reads none).
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { parse, setYamlParser, VERSION } from 'durian-markdown';
import { readReferenceList } from '../../../../contract/cited-references.ts';
import { configureDurian } from '../../../../app/hypermedia/durian.ts';
import { readMessage } from '../../../../app/hypermedia/parse-message.ts';
import { durianBuild } from '../../../../app/vite-durian.ts';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');

const CHART = 'kind: line\nx: { label: step, values: [1, 2, 3] }\nseries:\n  - name: calls\n    data: [1, 2, 3]';

/** One message with every part Ferretry draws but the chart, and what it holds as code. */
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

  it('no part of a message but a chart reaches a YAML parser, with its own text and nothing else', () => {
    expect(yamlReadFor(EVERY_PART)).toEqual([]);
    expect(yamlReadFor(`${EVERY_PART}\n\n${fence('chart', CHART)}`)).toEqual([CHART]);
  });

  it('but a list of references that the text cites, and only that text of it', () => {
    expect(yamlReadFor(`${EVERY_PART}\n\nAs shown [@smith2020].`)).toEqual(["- id: 'smith2020'\n  title: 'A paper'"]);
  });

  it('reads a chart, and refuses what only looks like a list of references', () => {
    const [chart] = parse(fence('chart', CHART)).blocks;
    expect(chart).toMatchObject({ type: 'chart', chart: { kind: 'line' }, initial: { x: [1, 2, 3] } });
    // A list is read by the references reader alone, whatever part asks: nothing nested in it, no anchor, no tag.
    const [nested] = parse(fence('chart', '- kind: line', '  series: [1]')).blocks;
    expect(nested).not.toMatchObject({ initial: { x: [], series: [{}] } });
  });

  it('refuses text that is not YAML, and an alias that grows', () => {
    const bomb = [
      'a: &a [1, 1, 1, 1, 1, 1, 1, 1, 1]',
      ...'bcdefghi'
        .split('')
        .map((name, at) => `${name}: &${name} [${Array(9).fill(`*${'abcdefgh'[at]}`).join(', ')}]`),
    ];
    for (const body of [['kind: [line'], ['kind: line', ...bomb]])
      expect(readMessage(fence('chart', ...body), 'yaml-')?.doc.blocks.map(block => block.type)).toEqual(['markdown']);
  });
});
